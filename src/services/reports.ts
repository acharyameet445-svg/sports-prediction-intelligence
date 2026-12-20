// Report generation (PDF, CSV) from stored immutable prediction records.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { db, nowIso, audit } from "../db/index.ts";
import { DISCLAIMER, config } from "../config.ts";
import { getPrediction, listPredictions, type PredictionView } from "./predict.ts";
import { getModelRun } from "./models.ts";
import { parseJson, safeFilename } from "../util.ts";

export function footprintSummary() {
  const events = (db.query("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n;
  const models = (db.query("SELECT COUNT(*) AS n FROM model_runs").get() as { n: number }).n;
  const predictions = (db.query("SELECT COUNT(*) AS n FROM predictions").get() as { n: number }).n;
  return { events, models, predictions };
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  // Formula-injection protection for spreadsheet apps
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function csvRow(cells: unknown[]): string {
  return cells.map(csvCell).join(",");
}

function pct(p: number): string {
  return `${(p * 100).toFixed(2)}%`;
}

function modelSummary(pred: PredictionView) {
  const m = getModelRun(pred.modelId);
  const metrics = m ? parseJson<Record<string, any>>(m.metrics_json, {}) : {};
  const cal = m ? parseJson<Record<string, any>>(m.calibration_json, {}) : {};
  return { m, metrics, cal };
}

export function buildPredictionCsv(pred: PredictionView): string {
  const out = pred.output;
  const { m, metrics, cal } = modelSummary(pred);
  const lines: string[] = [];
  lines.push(csvRow(["Prediction Report"]));
  lines.push(csvRow(["Generated at (UTC)", nowIso()]));
  lines.push(csvRow(["Prediction ID", pred.id]));
  lines.push(csvRow(["Disclaimer", DISCLAIMER]));
  lines.push("");
  lines.push(csvRow(["Event"]));
  lines.push(csvRow(["Competition", pred.competition]));
  lines.push(csvRow(["Season", pred.season ?? ""]));
  lines.push(csvRow(["Home team", pred.homeTeam]));
  lines.push(csvRow(["Away team", pred.awayTeam]));
  lines.push(csvRow(["Kickoff (UTC)", pred.kickoffUtc]));
  lines.push(csvRow(["Mode", out.mode === "event" ? "Fixture from serving pool" : "Custom fixture"]));
  lines.push(csvRow(["Retrospective (result known at creation)", out.retrospective ? "yes" : "no"]));
  lines.push("");
  lines.push(csvRow(["Outcome probabilities"]));
  lines.push(csvRow(["Outcome", "Model probability", "Baseline (Poisson) probability"]));
  out.labels.forEach((label: string, i: number) => {
    lines.push(csvRow([label, pct(out.probs[i]), pct(out.baselineProbs[i])]));
  });
  lines.push("");
  lines.push(csvRow(["Goals component (Poisson, fitted before kickoff)"]));
  lines.push(csvRow(["Expected home goals", out.goals.lambdaHome]));
  lines.push(csvRow(["Expected away goals", out.goals.lambdaAway]));
  lines.push(csvRow(["Expected total goals", out.goals.expectedTotal]));
  lines.push(csvRow(["Over 2.5 goals probability", out.goals.over25]));
  lines.push(csvRow(["Both teams to score probability", out.goals.btts]));
  out.goals.topScores.forEach((s: { home: number; away: number; probability: number }) => {
    lines.push(csvRow([`Scoreline ${s.home}-${s.away}`, s.probability]));
  });
  lines.push("");
  lines.push(csvRow(["Model and validation"]));
  lines.push(csvRow(["Model", out.model.label]));
  lines.push(csvRow(["Algorithm", out.model.algorithm]));
  lines.push(csvRow(["Model version", out.model.version]));
  lines.push(csvRow(["Feature version", out.model.featureVersion]));
  lines.push(csvRow(["Calibrated", out.model.isBaseline ? "not applicable (baseline distribution)" : `yes (temperature ${cal.temperature ?? "n/a"})`]));
  lines.push(csvRow(["Fallback used", pred.fallbackUsed ?? "none"]));
  lines.push(csvRow(["Validation method", "Walk-forward validation + held-out test seasons 2021/22-2025/26"]));
  const test = metrics.test ?? {};
  const base = metrics.baseline ?? {};
  const imp = metrics.improvement ?? {};
  lines.push(csvRow(["Metric", "Model (held-out test)", "Baseline", "Improvement (baseline - model)", "95% CI low", "95% CI high"]));
  if (!m?.is_baseline) {
    lines.push(csvRow(["RPS", test.rps, base.rps, imp.rps?.diff, imp.rps?.lo, imp.rps?.hi]));
    lines.push(csvRow(["Log loss", test.logLoss, base.logLoss, imp.logLoss?.diff, imp.logLoss?.lo, imp.logLoss?.hi]));
    lines.push(csvRow(["Brier score", test.brier, base.brier, imp.brier?.diff, imp.brier?.lo, imp.brier?.hi]));
    lines.push(csvRow(["Expected calibration error", test.ece, base.ece, "", "", ""]));
    lines.push(csvRow(["Sample size", test.n ?? metrics.n ?? "", test.n ?? metrics.n ?? "", "", "", ""]));
  } else {
    lines.push(csvRow(["RPS", base.rps ?? test.rps, "", "", "", ""]));
    lines.push(csvRow(["Log loss", base.logLoss ?? test.logLoss, "", "", "", ""]));
    lines.push(csvRow(["Brier score", base.brier ?? test.brier, "", "", "", ""]));
    lines.push(csvRow(["Expected calibration error", base.ece ?? test.ece, "", "", "", ""]));
    lines.push(csvRow(["Sample size", (base.n ?? test.n) ?? "", "", "", "", ""]));
  }
  lines.push("");
  lines.push(csvRow(["Key factors (model inputs, not real-world causes)"]));
  lines.push(csvRow(["Feature", "Value", "Reference (training average)", "Effect on most likely outcome", "Direction"]));
  for (const f of pred.factors?.factors ?? []) {
    lines.push(csvRow([f.label, f.value, f.reference ?? "", f.effect ?? "", f.direction ?? ""]));
  }
  lines.push("");
  lines.push(csvRow(["Uncertainty"]));
  lines.push(csvRow(["Method", pred.uncertainty?.method ?? ""]));
  lines.push(csvRow(["Note", pred.uncertainty?.note ?? ""]));
  if (pred.uncertainty?.intervals) {
    for (const [k, v] of Object.entries(pred.uncertainty.intervals as Record<string, number[]>)) {
      lines.push(csvRow([`${k} member range`, `${pct(v[0])} - ${pct(v[1])}`]));
    }
  }
  lines.push("");
  lines.push(csvRow(["Data provenance and freshness"]));
  lines.push(csvRow(["Provider", pred.dataFreshness?.provider ?? ""]));
  lines.push(csvRow(["Licence", pred.dataFreshness?.licence ?? ""]));
  lines.push(csvRow(["Data version", pred.dataFreshness?.dataVersion ?? ""]));
  lines.push(csvRow(["Latest result used before kickoff", pred.dataFreshness?.latestResultUsedBeforeKickoff ?? ""]));
  lines.push(csvRow(["Model trained at", pred.dataFreshness?.modelTrainedAt ?? ""]));
  lines.push(csvRow(["Sample sizes at kickoff", `home ${pred.output.samples?.homeMatches ?? ""} matches, away ${pred.output.samples?.awayMatches ?? ""} matches`]));
  lines.push("");
  lines.push(csvRow(["Actual result and evaluation"]));
  if (pred.evaluation) {
    lines.push(csvRow(["Actual score", `${pred.evaluation.actual.home_goals}-${pred.evaluation.actual.away_goals} (${pred.evaluation.outcome})`]));
    lines.push(csvRow(["Model log loss / Brier / RPS", `${pred.evaluation.logLoss} / ${pred.evaluation.brier} / ${pred.evaluation.rps}`]));
    lines.push(csvRow(["Baseline log loss / Brier / RPS", `${pred.evaluation.baselineLogLoss} / ${pred.evaluation.baselineBrier} / ${pred.evaluation.baselineRps}`]));
    lines.push(csvRow(["Result source", pred.evaluation.source]));
    lines.push(csvRow(["Evaluated at", pred.evaluation.evaluatedAt]));
  } else {
    lines.push(csvRow(["Status", "Not settled (actual result not available yet)"]));
  }
  lines.push("");
  lines.push(csvRow(["Limitations"]));
  for (const l of [
    "No lineup, injury, suspension or weather data is used in the MVP.",
    "Probabilities are estimates from statistical models and can be wrong.",
    "Explanations describe how the model used its inputs, not real-world causes.",
    "Data attribution: football data sourced from football-data.co.uk via github.com/datasets/football-datasets (PDDL-1.0).",
  ]) {
    lines.push(csvRow([l]));
  }
  lines.push("");
  lines.push(csvRow(["Disclaimer", DISCLAIMER]));
  return lines.join("\r\n") + "\r\n";
}

function ascii(s: string): string {
  return s
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x20-\x7E\n]/g, "?");
}

class PdfBuilder {
  doc!: PDFDocument;
  font!: PDFFont;
  bold!: PDFFont;
  page!: PDFPage;
  y = 0;
  readonly margin = 48;
  readonly width = 595.28;
  readonly height = 841.89;

  async init() {
    this.doc = await PDFDocument.create();
    this.font = await this.doc.embedFont(StandardFonts.Helvetica);
    this.bold = await this.doc.embedFont(StandardFonts.HelveticaBold);
    this.newPage();
  }
  newPage() {
    this.page = this.doc.addPage([this.width, this.height]);
    this.y = this.height - this.margin;
  }
  ensure(space: number) {
    if (this.y - space < this.margin + 24) this.newPage();
  }
  heading(text: string, size = 13) {
    this.ensure(size + 14);
    this.y -= size + 6;
    this.page.drawText(ascii(text), { x: this.margin, y: this.y, size, font: this.bold, color: rgb(0.1, 0.15, 0.3) });
    this.y -= 4;
    this.page.drawLine({
      start: { x: this.margin, y: this.y },
      end: { x: this.width - this.margin, y: this.y },
      thickness: 0.7,
      color: rgb(0.75, 0.78, 0.85),
    });
  }
  wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
    const words = ascii(text).split(/\s+/);
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      const test = cur ? `${cur} ${w}` : w;
      if (font.widthOfTextAtSize(test, size) > maxWidth && cur) {
        lines.push(cur);
        cur = w;
      } else cur = test;
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [""];
  }
  text(text: string, opts: { size?: number; bold?: boolean; color?: [number, number, number]; indent?: number } = {}) {
    const size = opts.size ?? 9.5;
    const font = opts.bold ? this.bold : this.font;
    const indent = opts.indent ?? 0;
    const lines = this.wrap(text, font, size, this.width - this.margin * 2 - indent);
    for (const line of lines) {
      this.ensure(size + 4);
      this.y -= size + 3;
      this.page.drawText(line, {
        x: this.margin + indent,
        y: this.y,
        size,
        font,
        color: opts.color ? rgb(opts.color[0], opts.color[1], opts.color[2]) : rgb(0.12, 0.12, 0.14),
      });
    }
  }
  kv(label: string, value: string) {
    this.text(`${label}: ${value}`, { size: 9.5 });
  }
  footer() {
    const pages = this.doc.getPages();
    pages.forEach((p, i) => {
      p.drawText(ascii(`Sports Prediction Intelligence - statistical analysis only - not betting advice   Page ${i + 1}/${pages.length}`), {
        x: this.margin,
        y: 26,
        size: 7.5,
        font: this.font,
        color: rgb(0.45, 0.45, 0.5),
      });
    });
  }
}

export async function buildPredictionPdf(pred: PredictionView): Promise<Uint8Array> {
  const out = pred.output;
  const { m, metrics, cal } = modelSummary(pred);
  const b = new PdfBuilder();
  await b.init();

  b.text("Prediction Report", { size: 20, bold: true, color: [0.08, 0.12, 0.3] });
  b.kv("Generated at (UTC)", nowIso());
  b.kv("Prediction ID", String(pred.id));
  b.kv("Requested by", pred.userEmail ?? "");
  b.text(DISCLAIMER, { size: 8.5, color: [0.5, 0.15, 0.1], indent: 0 });

  b.heading("1. Event");
  b.kv("Fixture", `${pred.homeTeam} vs ${pred.awayTeam}`);
  b.kv("Competition", `${pred.competition}${pred.season ? ` (${pred.season})` : ""}`);
  b.kv("Kickoff (UTC)", pred.kickoffUtc);
  b.kv("Mode", out.mode === "event" ? "Fixture from serving pool" : "Custom fixture");
  b.kv("Result known when generated", out.retrospective ? "yes (retrospective out-of-sample prediction)" : "no (prospective)");

  b.heading("2. Predicted outcome distribution");
  out.labels.forEach((label: string, i: number) => {
    b.text(`${label}: ${pct(out.probs[i])}   (baseline Poisson: ${pct(out.baselineProbs[i])})`, { indent: 8 });
  });
  b.text(`Most likely outcome: ${out.mostLikely}`, { bold: true, indent: 8 });
  if (out.lowData) b.text(out.lowDataNote ?? "Low-data warning", { color: [0.6, 0.35, 0.05], indent: 8 });

  b.heading("3. Goals component (Poisson team-strength, fitted before kickoff)");
  b.kv("Expected home goals", String(out.goals.lambdaHome));
  b.kv("Expected away goals", String(out.goals.lambdaAway));
  b.kv("Expected total goals", String(out.goals.expectedTotal));
  b.kv("Over 2.5 goals probability", pct(out.goals.over25));
  b.kv("Both teams to score probability", pct(out.goals.btts));
  b.text(
    `Most likely scorelines: ${out.goals.topScores.map((s: any) => `${s.home}-${s.away} (${pct(s.probability)})`).join(", ")}`,
  );

  b.heading("4. Model and validation versus baseline");
  b.kv("Model", out.model.label);
  b.kv("Version", out.model.version);
  b.kv("Algorithm / feature version", `${out.model.algorithm} / ${out.model.featureVersion}`);
  b.kv("Calibrated", out.model.isBaseline ? "Baseline distribution (no classifier calibration)" : `Yes, temperature scaling (T=${cal.temperature ?? "n/a"})`);
  b.kv("Fallback used", pred.fallbackUsed ?? "none");
  b.text("Validation: walk-forward validation with a held-out test period (2021/22-2025/26). Metrics come from stored model records.");
  const test = metrics.test ?? {};
  const base = metrics.baseline ?? {};
  const imp = metrics.improvement ?? {};
  if (!m?.is_baseline) {
    b.text("Metric                  Model      Baseline   Improvement [95% CI]", { bold: true, indent: 8 });
    b.text(
      `RPS                     ${Number(test.rps).toFixed(4)}     ${Number(base.rps).toFixed(4)}     ${Number(imp.rps?.diff).toFixed(4)} [${Number(imp.rps?.lo).toFixed(4)}, ${Number(imp.rps?.hi).toFixed(4)}]`,
      { indent: 8 },
    );
    b.text(
      `Log loss                ${Number(test.logLoss).toFixed(4)}     ${Number(base.logLoss).toFixed(4)}     ${Number(imp.logLoss?.diff).toFixed(4)} [${Number(imp.logLoss?.lo).toFixed(4)}, ${Number(imp.logLoss?.hi).toFixed(4)}]`,
      { indent: 8 },
    );
    b.text(
      `Brier score             ${Number(test.brier).toFixed(4)}     ${Number(base.brier).toFixed(4)}     ${Number(imp.brier?.diff).toFixed(4)} [${Number(imp.brier?.lo).toFixed(4)}, ${Number(imp.brier?.hi).toFixed(4)}]`,
      { indent: 8 },
    );
    b.kv("Expected calibration error (model / baseline)", `${Number(test.ece).toFixed(4)} / ${Number(base.ece).toFixed(4)}`);
    b.kv("Held-out test sample size", `${test.n ?? metrics.n} matches (results are a probability-quality measure, not a guarantee)`);
  } else {
    b.text(`RPS ${Number(base.rps).toFixed(4)} | Log loss ${Number(base.logLoss).toFixed(4)} | Brier ${Number(base.brier).toFixed(4)} | ECE ${Number(base.ece).toFixed(4)}`, { indent: 8 });
    b.kv("Held-out test sample size", `${base.n ?? test.n} matches`);
  }

  b.heading("5. Key factors");
  b.text(pred.factors?.caveat ?? "", { size: 8.5, color: [0.35, 0.35, 0.4] });
  for (const f of pred.factors?.factors ?? []) {
    const eff = f.effect !== undefined ? ` | effect on most likely outcome: ${(f.effect >= 0 ? "+" : "") + (f.effect * 100).toFixed(2)} pp (${f.direction})` : "";
    const ref = f.reference !== undefined ? ` (training average ${f.reference})` : "";
    b.text(`- ${f.label}: ${f.value}${ref}${eff}`, { indent: 6 });
  }

  b.heading("6. Uncertainty");
  b.kv("Method", String(pred.uncertainty?.method ?? "n/a"));
  if (pred.uncertainty?.note) b.text(String(pred.uncertainty.note), { indent: 8 });
  if (pred.uncertainty?.intervals) {
    for (const [k, v] of Object.entries(pred.uncertainty.intervals as Record<string, number[]>)) {
      b.text(`${k}: member range ${pct(v[0])} to ${pct(v[1])}`, { indent: 8 });
    }
  }

  b.heading("7. Data provenance and freshness");
  b.kv("Provider", String(pred.dataFreshness?.provider ?? ""));
  b.kv("Licence", String(pred.dataFreshness?.licence ?? ""));
  b.kv("Data version", String(pred.dataFreshness?.dataVersion ?? ""));
  b.kv("Latest result used before kickoff", String(pred.dataFreshness?.latestResultUsedBeforeKickoff ?? ""));
  b.kv("Model trained at", String(pred.dataFreshness?.modelTrainedAt ?? ""));
  b.kv("Sample sizes at kickoff", `home ${out.samples?.homeMatches ?? "?"} matches, away ${out.samples?.awayMatches ?? "?"} matches`);

  b.heading("8. Actual result and evaluation");
  if (pred.evaluation) {
    b.kv("Actual score", `${pred.evaluation.actual.home_goals}-${pred.evaluation.actual.away_goals} (${pred.evaluation.outcome})`);
    b.kv("Model log loss / Brier / RPS", `${pred.evaluation.logLoss} / ${pred.evaluation.brier} / ${pred.evaluation.rps}`);
    b.kv("Baseline log loss / Brier / RPS", `${pred.evaluation.baselineLogLoss} / ${pred.evaluation.baselineBrier} / ${pred.evaluation.baselineRps}`);
    b.kv("Result source / evaluated at", `${pred.evaluation.source} / ${pred.evaluation.evaluatedAt}`);
  } else {
    b.text("Not settled. The actual result was not available when this report was generated.");
  }

  b.heading("9. Limitations");
  for (const l of [
    "No lineup, injury, suspension or weather data is used in the MVP.",
    "A probability is not a guarantee. A 55% favourite can lose and that is not a model error.",
    "Explanations describe how the model used its inputs, not real-world causes.",
    "Held-out metrics are historical; future performance can differ (model drift).",
    "Data attribution: football data sourced from football-data.co.uk via github.com/datasets/football-datasets (PDDL-1.0).",
  ]) {
    b.text(`- ${l}`, { size: 8.5, indent: 6 });
  }
  b.heading("Disclaimer");
  b.text(DISCLAIMER, { size: 8.5 });

  b.footer();
  return b.doc.save();
}

export interface GenerateReportInput {
  userId: number;
  predictionId: number;
  format: "pdf" | "csv";
  ip?: string | null;
}

export function generateReport(input: GenerateReportInput) {
  const pred = getPrediction(Number(input.predictionId));
  if (!pred) throw new Error("Prediction not found");
  const filename = safeFilename(`prediction-${pred.id}-${pred.homeTeam}-vs-${pred.awayTeam}.${input.format}`);
  const size = input.format === "csv" ? buildPredictionCsv(pred).length : 0; // PDF size is filled on download when needed
  const res = db.run(
    "INSERT INTO reports (owner_id, prediction_id, kind, format, filename, size_bytes, created_at) VALUES (?, ?, 'prediction', ?, ?, ?, ?)",
    [input.userId, pred.id, input.format, filename, size, nowIso()],
  );
  const id = Number(res.lastInsertRowid);
  audit(input.userId, "report.generate", `report:${id}`, { predictionId: pred.id, format: input.format }, input.ip ?? null);
  return { id, filename, format: input.format, predictionId: pred.id, createdAt: nowIso() };
}

export async function renderReport(reportId: number): Promise<{ filename: string; contentType: string; bytes: Uint8Array }> {
  const row = db.query("SELECT * FROM reports WHERE id = ?").get(reportId) as
    | { id: number; prediction_id: number; format: string; filename: string }
    | null;
  if (!row) throw new Error("Report not found");
  const pred = getPrediction(row.prediction_id);
  if (!pred) throw new Error("Prediction not found");
  if (row.format === "csv") {
    return { filename: row.filename, contentType: "text/csv; charset=utf-8", bytes: new TextEncoder().encode(buildPredictionCsv(pred)) };
  }
  const bytes = await buildPredictionPdf(pred);
  db.run("UPDATE reports SET size_bytes = ? WHERE id = ?", [bytes.length, reportId]);
  return { filename: row.filename, contentType: "application/pdf", bytes };
}

export function listReports(userId: number) {
  return db
    .query(
      `SELECT r.id, r.prediction_id, r.kind, r.format, r.filename, r.size_bytes, r.created_at,
              p.home_team, p.away_team, p.kickoff_utc
       FROM reports r LEFT JOIN predictions p ON p.id = r.prediction_id
       WHERE r.owner_id = ? ORDER BY r.id DESC LIMIT 100`,
    )
    .all(userId);
}

// CSV export of the user's prediction history with evaluation scores.
export function exportHistoryCsv(userId?: number): string {
  const data = listPredictions({ userId, limit: 200, offset: 0 });
  const lines: string[] = [];
  lines.push(csvRow(["id", "created_at", "home_team", "away_team", "kickoff_utc", "model_version", "p_home", "p_draw", "p_away", "most_likely", "outcome", "actual_score", "rps", "log_loss", "brier", "baseline_rps", "baseline_log_loss"]));
  for (const it of data.items) {
    lines.push(
      csvRow([
        it.id,
        it.createdAt,
        it.homeTeam,
        it.awayTeam,
        it.kickoffUtc,
        it.modelVersion,
        it.probs?.[0],
        it.probs?.[1],
        it.probs?.[2],
        it.mostLikely,
        it.outcome ?? "",
        it.actual ? `${it.actual.home_goals}-${it.actual.away_goals}` : "",
        it.rps ?? "",
        it.logLoss ?? "",
        it.brier ?? "",
        it.baselineRps ?? "",
        "",
      ]),
    );
  }
  return lines.join("\r\n") + "\r\n";
}

export { config };
