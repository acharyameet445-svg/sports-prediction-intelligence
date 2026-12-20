// SQLite connection and versioned migrations.
import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { config } from "../config.ts";

mkdirSync(dirname(config.dbPath), { recursive: true });

export const db = new Database(config.dbPath, { create: true });
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA busy_timeout = 5000;");

export function migrate(): string[] {
  const dir = join(import.meta.dir, "migrations");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);");
  const applied = new Set(
    (db.query("SELECT name FROM schema_migrations").all() as { name: string }[]).map((r) => r.name),
  );
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".up.sql"))
    .sort();
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(dir, file), "utf8");
    db.transaction(() => {
      db.exec(sql);
      db.run("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)", [file, new Date().toISOString()]);
    })();
    ran.push(file);
  }
  return ran;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function audit(
  userId: number | null,
  action: string,
  resource: string | null,
  details: unknown,
  ip: string | null = null,
): void {
  db.run("INSERT INTO audit_logs (user_id, action, resource, details, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
    userId,
    action,
    resource,
    details === undefined ? null : typeof details === "string" ? details : JSON.stringify(details),
    ip,
    nowIso(),
  ]);
}
