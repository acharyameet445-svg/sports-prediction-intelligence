// Model registry access and the admin approval workflow (two-person rule, audit trail).
import { db, nowIso, audit } from "../db/index.ts";
import { parseJson } from "../util.ts";
import type { ModelArtifact } from "./training.ts";

export interface ModelRunRow {
  id: number;
  sport: string;
  task: string;
  algorithm: string;
  is_baseline: number;
  version_label: string;
  feature_version: string;
  data_version: string;
  seed: number;
  params_json: string;
  metrics_json: string;
  calibration_json: string;
  folds_json: string | null;
  importance_json: string | null;
  artifact_json: string;
  status: string;
  is_primary: number;
  triggered_by: number | null;
  created_at: string;
}

export function listModelRuns(sport = "football", task = "1x2"): ModelRunRow[] {
  return db
    .query("SELECT * FROM model_runs WHERE sport = ? AND task = ? ORDER BY id DESC")
    .all(sport, task) as ModelRunRow[];
}

export function getModelRun(id: number): ModelRunRow | null {
  return (db.query("SELECT * FROM model_runs WHERE id = ?").get(id) as ModelRunRow | null) ?? null;
}

export function getModelArtifact(row: ModelRunRow): ModelArtifact {
  return parseJson<ModelArtifact>(row.artifact_json, { type: "poisson-strength", halfLifeDays: 270 });
}

export interface ActiveModels {
  primary: ModelRunRow | null;
  baseline: ModelRunRow | null;
  fallbackUsed: string | null;
}

export function getActiveModels(sport = "football", task = "1x2"): ActiveModels {
  const primary =
    (db
      .query("SELECT * FROM model_runs WHERE sport = ? AND task = ? AND status = 'approved' AND is_primary = 1 ORDER BY id DESC LIMIT 1")
      .get(sport, task) as ModelRunRow | null) ?? null;
  const baseline =
    (db
      .query("SELECT * FROM model_runs WHERE sport = ? AND task = ? AND status = 'approved' AND is_baseline = 1 ORDER BY id DESC LIMIT 1")
      .get(sport, task) as ModelRunRow | null) ?? null;
  let fallbackUsed: string | null = null;
  if (!primary && baseline) {
    fallbackUsed = "Approved primary model unavailable: fell back to the approved baseline (Poisson team-strength).";
  }
  return { primary, baseline, fallbackUsed };
}

export interface ApproveInput {
  approverId: number;
  modelId: number;
  decision: "approved" | "rejected";
  note?: string;
  ip?: string | null;
}

export function reviewModel(input: ApproveInput): { ok: true; status: string } {
  const row = getModelRun(input.modelId);
  if (!row) throw new Error("Model run not found");
  const note = input.note ?? "";
  // Two-person rule: if another admin exists, the trainer may not approve their own model.
  if (input.decision === "approved" && row.triggered_by === input.approverId) {
    const others = db
      .query("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND deleted_at IS NULL AND id != ?")
      .get(input.approverId) as { n: number };
    if (others.n > 0) {
      throw new Error("Two-person rule: another admin must approve a model trained by you.");
    }
    audit(input.approverId, "model.approve.self_override", `model:${row.id}`, { note: "single-admin exception" }, input.ip ?? null);
  }
  db.transaction(() => {
    db.run("UPDATE model_runs SET status = ? WHERE id = ?", [input.decision, row.id]);
    if (input.decision === "approved") {
      if (row.is_baseline === 1) {
        // Baseline becomes primary only if no candidate model is primary.
        const hasPrimary = db
          .query("SELECT COUNT(*) AS n FROM model_runs WHERE sport = ? AND task = ? AND status = 'approved' AND is_primary = 1 AND is_baseline = 0")
          .get(row.sport, row.task) as { n: number };
        if (hasPrimary.n === 0) db.run("UPDATE model_runs SET is_primary = 1 WHERE id = ?", [row.id]);
      } else {
        db.run("UPDATE model_runs SET is_primary = 0 WHERE sport = ? AND task = ?", [row.sport, row.task]);
        db.run("UPDATE model_runs SET is_primary = 1 WHERE id = ?", [row.id]);
      }
    } else if (row.is_primary === 1) {
      // Rejected primary: fall back to approved baseline as primary.
      db.run("UPDATE model_runs SET is_primary = 0 WHERE id = ?", [row.id]);
      const baseline = db
        .query("SELECT id FROM model_runs WHERE sport = ? AND task = ? AND status = 'approved' AND is_baseline = 1 ORDER BY id DESC LIMIT 1")
        .get(row.sport, row.task) as { id: number } | null;
      if (baseline) db.run("UPDATE model_runs SET is_primary = 1 WHERE id = ?", [baseline.id]);
    }
    db.run("INSERT INTO model_approvals (model_id, approver_id, decision, note, created_at) VALUES (?, ?, ?, ?, ?)", [
      row.id,
      input.approverId,
      input.decision,
      note,
      nowIso(),
    ]);
  })();
  audit(input.approverId, `model.${input.decision}`, `model:${row.id}`, { note }, input.ip ?? null);
  return { ok: true, status: input.decision };
}

export function listApprovals(modelId: number) {
  return db
    .query(
      `SELECT a.id, a.model_id, a.approver_id, u.email AS approver_email, a.decision, a.note, a.created_at
       FROM model_approvals a LEFT JOIN users u ON u.id = a.approver_id WHERE a.model_id = ? ORDER BY a.id DESC`,
    )
    .all(modelId);
}
