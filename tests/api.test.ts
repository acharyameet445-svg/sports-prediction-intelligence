// Integration tests run against an isolated temporary database and the real HTTP router.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "spi-test-"));
process.env.DB_PATH = join(tmp, "test.db");

// Import after DB_PATH is set so the app uses the temporary database.
const { migrate, db } = await import("../src/db/index.ts");
const { runTraining } = await import("../src/services/training.ts");
const { createPrediction, settlePrediction } = await import("../src/services/predict.ts");
const { createUser, authenticate, createSession } = await import("../src/services/auth.ts");
const { createDataset, validateDataset, parseUploadedFile } = await import("../src/services/datasets.ts");
const { buildPredictionCsv, buildPredictionPdf, generateReport, renderReport } = await import("../src/services/reports.ts");
const { getActiveModels, reviewModel } = await import("../src/services/models.ts");
const { ingestFootballData } = await import("../src/services/ingest.ts");

let adminId = 0;
let userId = 0;

beforeAll(async () => {
  migrate();
  // Copy real raw data into the temp DB if the raw files are present.
  ingestFootballData();
  const admin = await createUser({ email: "admin@test.local", password: "AdminPass12345", role: "admin", ageConfirmed: true });
  const user = await createUser({ email: "user@test.local", password: "UserPass12345", role: "user", ageConfirmed: true });
  adminId = admin.id;
  userId = user.id;
});

afterAll(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  rmSync(tmp, { recursive: true, force: true });
});

describe("auth and roles", () => {
  test("password is hashed and authentication works", async () => {
    const row = db.query("SELECT password_hash FROM users WHERE id = ?").get(userId) as { password_hash: string };
    expect(row.password_hash).not.toContain("UserPass12345");
    expect(row.password_hash.startsWith("$argon2id$")).toBe(true);
    const u = await authenticate("user@test.local", "UserPass12345");
    expect(u?.id).toBe(userId);
    expect(await authenticate("user@test.local", "wrong-password")).toBeNull();
  });

  test("registration requires age confirmation and a strong password", async () => {
    await expect(createUser({ email: "x@test.local", password: "StrongPass123", ageConfirmed: false })).rejects.toThrow(/18 or older/);
    await expect(createUser({ email: "x@test.local", password: "short", ageConfirmed: true })).rejects.toThrow(/10 characters/);
    await expect(createUser({ email: "user@test.local", password: "StrongPass123", ageConfirmed: true })).rejects.toThrow(/already exists/);
  });

  test("sessions expire and carry the user", async () => {
    const s = createSession(userId);
    const row = db.query("SELECT expires_at FROM sessions WHERE token = ?").get(s.token) as { expires_at: string };
    expect(new Date(row.expires_at).getTime()).toBeGreaterThan(Date.now());
  });
});

describe("dataset upload validation", () => {
  test("CSV parse, mapping, formula neutralisation and quality score", () => {
    const csv = "Date,HomeTeam,AwayTeam,FTHG,FTAG,HS,AS\n2024-01-01,Arsenal,Chelsea,2,1,12,8\n2024-01-02,=CMD(),Liverpool,0,0,5,5\n";
    const parsed = parseUploadedFile("sample.csv", new TextEncoder().encode(csv));
    expect(parsed.rows.length).toBe(2);
    const homeCell = parsed.rows[1].HomeTeam as string;
    expect(homeCell.startsWith("'=")).toBe(true);
    const ds = createDataset({ userId, filename: "sample.csv", bytes: new TextEncoder().encode(csv) });
    expect(ds.mapping).toMatchObject({ HomeTeam: "home_team", FTHG: "home_goals" });
    expect(ds.qualityScore).toBeGreaterThanOrEqual(40);
    expect(ds.rowCount).toBe(2);
  });

  test("JSON array and invalid JSON handling", () => {
    const ok = parseUploadedFile("data.json", new TextEncoder().encode(JSON.stringify([{ date: "2024-01-01", home_team: "A", away_team: "B", home_goals: 1, away_goals: 0 }])));
    expect(ok.format).toBe("json");
    expect(() => parseUploadedFile("bad.json", new TextEncoder().encode("{not json"))).toThrow();
  });

  test("validation flags missing required mappings and bad values", () => {
    const res = validateDataset(["a", "b"], [{ a: "x", b: "12" }], { a: "home_team" });
    expect(res.blocked).toBe(true);
    expect(res.issues.some((i) => i.severity === "error" && /Required platform field/.test(i.message))).toBe(true);
  });

  test("unsupported file types are rejected", () => {
    expect(() => parseUploadedFile("notes.txt", new TextEncoder().encode("hello"))).toThrow(/Unsupported/);
  });
});

describe("training, prediction, tracking and reports", () => {
  let modelIds: { baseline: number; candidates: Record<string, number> };
  let shipPrimary: string;
  let sampleEventId = 0;

  beforeAll(() => {
    const events = db.query("SELECT COUNT(*) AS n FROM events").get() as { n: number };
    if (events.n < 1000) return;
    const out = runTraining({ triggeredBy: adminId, seed: 42 });
    modelIds = out.modelIds;
    shipPrimary = out.shipPrimaryAlgorithm;
    reviewModel({ approverId: adminId, modelId: modelIds.baseline, decision: "approved", note: "test" });
    if (shipPrimary !== "poisson-strength" && modelIds.candidates[shipPrimary]) {
      reviewModel({ approverId: adminId, modelId: modelIds.candidates[shipPrimary], decision: "approved", note: "test" });
    }
    // Pick a finished fixture from the serving pool (after the training cutoff).
    const cutoff = (
      db.query("SELECT MIN(kickoff_utc) AS c FROM events WHERE season = (SELECT MAX(season) FROM events)").get() as { c: string }
    ).c;
    const ev = db.query("SELECT id FROM events WHERE kickoff_utc >= ? AND status = 'finished' ORDER BY kickoff_utc DESC LIMIT 1").get(cutoff) as { id: number };
    sampleEventId = ev.id;
  }, 180_000);

  test("training produced baseline + two candidate models and an approved active model", () => {
    if (!modelIds) return; // raw data not available
    expect(modelIds.baseline).toBeGreaterThan(0);
    expect(Object.keys(modelIds.candidates).sort()).toEqual(["gradient-boosting", "logistic-regression"]);
    const active = getActiveModels();
    expect(active.primary).not.toBeNull();
    expect(active.primary!.status).toBe("approved");
    expect(active.baseline).not.toBeNull();
  });

  test("baseline evaluation beats a naive uniform forecast on RPS", () => {
    if (!modelIds) return;
    const row = db.query("SELECT metrics_json FROM model_runs WHERE id = ?").get(modelIds.baseline) as { metrics_json: string };
    const m = JSON.parse(row.metrics_json);
    expect(m.test.rps).toBeLessThan(0.25); // uniform 1X2 RPS is 0.2778
    expect(m.test.n).toBeGreaterThan(500);
  });

  test("prediction is stored immutably and settled with the actual result", () => {
    if (!sampleEventId) return;
    const res = createPrediction({ userId, fixture: { eventId: sampleEventId } });
    expect(res.predictionId).toBeGreaterThan(0);
    const p = res.prediction!;
    expect(p.output.probs.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(1, 4);
    expect(p.output.baselineProbs.length).toBe(3);
    expect(p.inputSnapshot.samples).toBeDefined();
    expect(p.calibrated).toBe(true);
    expect(res.settlement).not.toBeNull();
    expect(res.settlement!.rps).toBeGreaterThanOrEqual(0);
    // Immutability enforced by a database trigger
    expect(() => db.run("UPDATE predictions SET home_team = 'X' WHERE id = ?", [res.predictionId])).toThrow(/immutable/);
    expect(() => db.run("DELETE FROM predictions WHERE id = ?", [res.predictionId])).toThrow(/immutable/);
  });

  test("cold-start refusal and cutoff enforcement", () => {
    if (!modelIds) return;
    // Unknown team names are rejected
    expect(() => createPrediction({ userId, fixture: { homeTeam: "No Such Team", awayTeam: "Arsenal", kickoffUtc: "2026-01-01T15:00:00.000Z" } })).toThrow();
    // Fixture before the model training cutoff is rejected
    const old = db.query("SELECT id FROM events ORDER BY kickoff_utc ASC LIMIT 1").get() as { id: number };
    expect(() => createPrediction({ userId, fixture: { eventId: old.id } })).toThrow(/cutoff/);
  });

  test("custom fixture with actual score is settled on creation", () => {
    if (!modelIds) return;
    const res = createPrediction({
      userId,
      fixture: { homeTeam: "Arsenal", awayTeam: "Chelsea", kickoffUtc: "2025-12-01T15:00:00.000Z", actualHomeGoals: 2, actualAwayGoals: 1 },
    });
    expect(res.settlement?.outcome).toBe("Home win");
    expect(res.prediction?.output.mode).toBe("custom");
  });

  test("double settlement returns the original evaluation", () => {
    if (!sampleEventId) return;
    const res = createPrediction({ userId, fixture: { eventId: sampleEventId } });
    const ev = db.query("SELECT actual_json FROM prediction_evaluations WHERE prediction_id = ?").get(res.predictionId) as { actual_json: string };
    const actual = JSON.parse(ev.actual_json);
    const again = settlePrediction(res.predictionId, actual.home_goals, actual.away_goals, "retry", adminId);
    expect(JSON.parse(again!.actual_json)).toEqual(actual);
  });

  test("CSV and PDF reports contain stored values and disclaimer", async () => {
    if (!sampleEventId) return;
    const res = createPrediction({ userId, fixture: { eventId: sampleEventId } });
    const csv = buildPredictionCsv(res.prediction!);
    expect(csv).toContain("Statistical analysis only");
    expect(csv).toContain("Prediction Report");
    expect(csv).toContain(res.prediction!.homeTeam);
    const pdf = await buildPredictionPdf(res.prediction!);
    expect(pdf.length).toBeGreaterThan(1000);
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    const meta = generateReport({ userId, predictionId: res.predictionId, format: "pdf" });
    const rendered = await renderReport(meta.id);
    expect(rendered.filename.endsWith(".pdf")).toBe(true);
    expect(rendered.bytes.length).toBeGreaterThan(1000);
  });

  test("two-person rule blocks self-approval when another admin exists", async () => {
    if (!modelIds) return;
    const other = await createUser({ email: "admin2@test.local", password: "AdminPass12345", role: "admin", ageConfirmed: true });
    expect(() => reviewModel({ approverId: other.id, modelId: modelIds.baseline, decision: "approved", note: "self" })).not.toThrow();
    const out = runTraining({ triggeredBy: other.id, seed: 43 });
    const other2 = await createUser({ email: "admin3@test.local", password: "AdminPass12345", role: "admin", ageConfirmed: true });
    void other2;
    expect(() =>
      // Only one admin check counts OTHER admins; admin2 is not the trainer of... use other.id as approver on the run they triggered
      reviewModel({ approverId: other.id, modelId: out.modelIds.baseline, decision: "approved", note: "self" }),
    ).toThrow(/Two-person rule/);
  }, 180_000);
});
