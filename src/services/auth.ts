// Accounts, password hashing (argon2id via Bun), sessions and role checks.
import { db, nowIso, audit } from "../db/index.ts";
import { config } from "../config.ts";
import { addHoursIso, randomToken } from "../util.ts";

export type Role = "user" | "analyst" | "data_steward" | "ml_engineer" | "admin" | "auditor";

export const ROLES: Role[] = ["user", "analyst", "data_steward", "ml_engineer", "admin", "auditor"];

export interface User {
  id: number;
  email: string;
  role: Role;
  timezone: string;
  locale: string;
  age_confirmed_at: string;
  created_at: string;
}

export class AuthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateEmail(email: string): boolean {
  return EMAIL_RE.test(email);
}

export function validatePassword(password: string): string | null {
  if (typeof password !== "string" || password.length < 10) return "Password must be at least 10 characters long.";
  if (password.length > 200) return "Password is too long.";
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) return "Password must contain letters and numbers.";
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 });
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await Bun.password.verify(password, hash);
  } catch {
    return false;
  }
}

function toUser(row: Record<string, unknown>): User {
  return {
    id: row.id as number,
    email: row.email as string,
    role: row.role as Role,
    timezone: (row.timezone as string) ?? "UTC",
    locale: (row.locale as string) ?? "en",
    age_confirmed_at: row.age_confirmed_at as string,
    created_at: row.created_at as string,
  };
}

export function findUserByEmail(email: string): (User & { password_hash: string }) | null {
  const row = db.query("SELECT * FROM users WHERE lower(email) = lower(?) AND deleted_at IS NULL").get(email) as Record<string, unknown> | null;
  if (!row) return null;
  return { ...toUser(row), password_hash: row.password_hash as string };
}

export function getUserById(id: number): User | null {
  const row = db.query("SELECT * FROM users WHERE id = ? AND deleted_at IS NULL").get(id) as Record<string, unknown> | null;
  return row ? toUser(row) : null;
}

export async function createUser(input: {
  email: string;
  password: string;
  role?: Role;
  ageConfirmed: boolean;
  timezone?: string;
}) {
  const email = input.email.trim().toLowerCase();
  if (!validateEmail(email)) throw new AuthError(422, "Enter a valid email address.");
  if (!input.ageConfirmed) throw new AuthError(422, "You must confirm that you are 18 or older to create an account.");
  const pwErr = validatePassword(input.password);
  if (pwErr) throw new AuthError(422, pwErr);
  const existing = db.query("SELECT id FROM users WHERE lower(email) = lower(?)").get(email);
  if (existing) throw new AuthError(409, "An account with this email already exists.");
  const hash = await hashPassword(input.password);
  const now = nowIso();
  const res = db.run(
    "INSERT INTO users (email, password_hash, role, age_confirmed_at, locale, timezone, created_at) VALUES (?, ?, ?, ?, 'en', ?, ?)",
    [email, hash, input.role ?? "user", now, input.timezone ?? "UTC", now],
  );
  const user = getUserById(Number(res.lastInsertRowid))!;
  audit(user.id, "user.register", `user:${user.id}`, { role: user.role });
  return user;
}

export async function authenticate(email: string, password: string): Promise<User | null> {
  const user = findUserByEmail(email.trim());
  if (!user) {
    // Constant-ish work to reduce user enumeration timing differences.
    await Bun.password.verify("invalid-password-placeholder", "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$0000000000000000000000000000000000000000000");
    return null;
  }
  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) return null;
  const { password_hash: _ph, ...safe } = user;
  return safe;
}

export function createSession(userId: number): { token: string; expiresAt: string } {
  const token = randomToken(32);
  const now = nowIso();
  const expiresAt = addHoursIso(now, config.sessionTtlHours);
  db.run("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)", [token, userId, now, expiresAt]);
  return { token, expiresAt };
}

export function getUserBySession(token: string | undefined | null): User | null {
  if (!token) return null;
  const row = db
    .query(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ? AND u.deleted_at IS NULL`,
    )
    .get(token, nowIso()) as Record<string, unknown> | null;
  return row ? toUser(row) : null;
}

export function deleteSession(token: string): void {
  db.run("DELETE FROM sessions WHERE token = ?", [token]);
}

export function purgeExpiredSessions(): void {
  db.run("DELETE FROM sessions WHERE expires_at <= ?", [nowIso()]);
}

export function canReviewModels(user: User | null): boolean {
  return !!user && user.role === "admin";
}

export function canTriggerTraining(user: User | null): boolean {
  return !!user && (user.role === "admin" || user.role === "ml_engineer");
}

export function canViewAllPredictions(user: User | null): boolean {
  return !!user && ["admin", "auditor"].includes(user.role);
}
