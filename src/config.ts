// Central configuration. All values can be overridden with environment variables.
import { join } from "node:path";

const root = join(import.meta.dir, "..");

export const config = {
  root,
  dataDir: join(root, "data"),
  rawFootballDir: join(root, "data", "raw", "football"),
  publicDir: join(root, "public"),
  port: Number(process.env.PORT) || 3000,
  host: process.env.HOST || "127.0.0.1",
  dbPath: process.env.DB_PATH || join(root, "data", "app.db"),
  sessionTtlHours: Number(process.env.SESSION_TTL_HOURS) || 24,
  uploadMaxBytes: Number(process.env.UPLOAD_MAX_BYTES) || 5 * 1024 * 1024,
  adminEmail: process.env.ADMIN_EMAIL || "admin@example.com",
  adminPassword: process.env.ADMIN_PASSWORD || "ChangeMe!12345",
  seedDemoUser: process.env.SEED_DEMO_USER === "1",
  codeVersion: "0.1.0",
};

// Disclaimers used across the UI, API and reports.
export const DISCLAIMER =
  "Statistical analysis only. Probabilities are estimates, not guarantees. This is not betting advice and not a prediction of certain outcomes.";
