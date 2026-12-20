// User dataset uploads: CSV, Excel (xlsx) and JSON.
// Validation, quality scoring, column mapping, preview and versioning.
// Uploaded data is private to its owner and is never mixed into shared training data.
import * as XLSX from "xlsx";
import { db, nowIso, audit } from "../db/index.ts";
import { config } from "../config.ts";
import { parseCsv } from "./ingest.ts";
import { sha256Hex } from "../util.ts";

export class DatasetError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const PLATFORM_SCHEMA: Record<string, { type: string; description: string }> = {
  date: { type: "date", description: "Match date (ISO yyyy-mm-dd or dd/mm/yyyy)" },
  home_team: { type: "text", description: "Home team name" },
  away_team: { type: "text", description: "Away team name" },
  home_goals: { type: "integer", description: "Full-time home goals" },
  away_goals: { type: "integer", description: "Full-time away goals" },
  home_shots: { type: "integer (optional)", description: "Home shots" },
  away_shots: { type: "integer (optional)", description: "Away shots" },
  home_sot: { type: "integer (optional)", description: "Home shots on target" },
  away_sot: { type: "integer (optional)", description: "Away shots on target" },
};

const SCHEMA_ALIASES: Record<string, string> = {
  date: "date",
  match_date: "date",
  hometeam: "home_team",
  home: "home_team",
  home_team: "home_team",
  awayteam: "away_team",
  away: "away_team",
  away_team: "away_team",
  fthg: "home_goals",
  home_goals: "home_goals",
  homegoals: "home_goals",
  ftag: "away_goals",
  away_goals: "away_goals",
  awaygoals: "away_goals",
  hs: "home_shots",
  home_shots: "home_shots",
  as: "away_shots",
  away_shots: "away_shots",
  hst: "home_sot",
  home_sot: "home_sot",
  ast: "away_sot",
  away_sot: "away_sot",
};

export type Cell = string | number | boolean | null;

export interface QualityIssue {
  severity: "error" | "warning" | "info";
  column?: string;
  message: string;
}

export interface UploadResult {
  id: number;
  name: string;
  format: string;
  filename: string;
  rowCount: number;
  columnCount: number;
  columns: string[];
  mapping: Record<string, string>;
  qualityScore: number;
  issues: QualityIssue[];
  preview: Record<string, Cell>[];
  summary: { numericColumns: { column: string; min: number; max: number; mean: number; missing: number }[]; textColumns: { column: string; distinct: number; missing: number }[] };
  isSample: boolean;
  label: string;
}

function normHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[\s\-]+/g, "_").replace(/[^a-z0-9_]/g, "");
}

function autoMap(headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const h of headers) {
    const n = normHeader(h);
    const target = SCHEMA_ALIASES[n] ?? SCHEMA_ALIASES[n.replace(/_/g, "")];
    if (target && !Object.values(mapping).includes(target)) mapping[h] = target;
  }
  return mapping;
}

// Neutralise spreadsheet formula injection in any cell that starts with a formula character.
function sanitizeCell(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v;
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return s.length > 500 ? s.slice(0, 500) : s;
}

export function parseUploadedFile(filename: string, bytes: Uint8Array): { headers: string[]; rows: Record<string, Cell>[]; format: string } {
  const lower = filename.toLowerCase();
  let headers: string[] = [];
  let rows: Record<string, Cell>[] = [];
  let format = "";

  if (lower.endsWith(".csv")) {
    format = "csv";
    let text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    if (text.includes("\uFFFD")) {
      // Try windows-1252 if UTF-8 decoding produced replacement characters
      try {
        text = new TextDecoder("windows-1252").decode(bytes);
      } catch {
        /* keep utf-8 */
      }
    }
    const parsed = parseCsv(text);
    headers = parsed.headers;
    rows = parsed.rows.map((r) => {
      const o: Record<string, Cell> = {};
      for (const h of headers) o[h] = sanitizeCell(r[h]);
      return o;
    });
  } else if (lower.endsWith(".json")) {
    format = "json";
    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new DatasetError(422, "The JSON file is not valid JSON.");
    }
    const arr = Array.isArray(data) ? data : Array.isArray((data as any)?.rows) ? (data as any).rows : Array.isArray((data as any)?.data) ? (data as any).data : null;
    if (!arr || !arr.every((r: unknown) => r && typeof r === "object" && !Array.isArray(r))) {
      throw new DatasetError(422, "JSON must be an array of objects, or an object with a `rows` array of objects.");
    }
    if (arr.length === 0) throw new DatasetError(422, "The JSON array is empty.");
    const keys = new Set<string>();
    for (const r of arr.slice(0, 500)) for (const k of Object.keys(r)) keys.add(k);
    headers = [...keys];
    rows = arr.map((r: Record<string, unknown>) => {
      const o: Record<string, Cell> = {};
      for (const h of headers) o[h] = sanitizeCell(r[h]);
      return o;
    });
  } else if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
    format = lower.endsWith(".xlsx") ? "xlsx" : "xls";
    let wb: XLSX.WorkBook;
    try {
      wb = XLSX.read(bytes, { type: "array", cellFormula: false, cellHTML: false, cellStyles: false, sheetRows: 5001 });
    } catch {
      throw new DatasetError(422, "The spreadsheet could not be read. Upload a valid .xlsx file.");
    }
    const sheetName = wb.SheetNames[0];
    if (!sheetName) throw new DatasetError(422, "The spreadsheet has no sheets.");
    const sheet = wb.Sheets[sheetName];
    const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null, raw: true });
    if (raw.length === 0) throw new DatasetError(422, "The first sheet is empty.");
    const keys = new Set<string>();
    for (const r of raw.slice(0, 500)) for (const k of Object.keys(r)) keys.add(k);
    headers = [...keys];
    rows = raw.map((r) => {
      const o: Record<string, Cell> = {};
      for (const h of headers) o[h] = sanitizeCell(r[h]);
      return o;
    });
  } else {
    throw new DatasetError(422, "Unsupported file type. Allowed: .csv, .xlsx, .xls, .json");
  }

  if (headers.length === 0) throw new DatasetError(422, "No columns found in the file.");
  if (headers.length > 80) throw new DatasetError(422, "Too many columns (maximum 80).");
  if (rows.length === 0) throw new DatasetError(422, "The file has no data rows.");
  if (rows.length > 5000) throw new DatasetError(422, "Too many rows (maximum 5000 for uploads).");
  return { headers, rows, format };
}

function isValidDate(v: Cell): boolean {
  if (typeof v !== "string" || !v.trim()) return false;
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s) || /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s)) return !Number.isNaN(Date.parse(s.replace(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/, "$2/$1/$3")));
  return false;
}

const OUTCOME_ALIASES: Record<string, string> = {
  h: "home_win", home: "home_win", home_win: "home_win", "home win": "home_win", "2": "home_win",
  d: "draw", draw: "draw", "1": "draw",
  a: "away_win", away: "away_win", away_win: "away_win", "away win": "away_win", "3": "away_win",
};

export function validateDataset(headers: string[], rows: Record<string, Cell>[], mapping: Record<string, string>) {
  const issues: QualityIssue[] = [];
  const rowCount = rows.length;
  const reverse: Record<string, string> = {};
  for (const [col, target] of Object.entries(mapping)) reverse[target] = col;

  // Duplicate columns after mapping
  const targets = Object.values(mapping);
  const dupTargets = targets.filter((t, i) => targets.indexOf(t) !== i);
  for (const t of new Set(dupTargets)) issues.push({ severity: "error", message: `Two columns map to the same platform field: ${t}` });

  for (const field of ["date", "home_team", "away_team", "home_goals", "away_goals"]) {
    if (!reverse[field]) issues.push({ severity: "error", message: `Required platform field not mapped: ${field}` });
  }

  let errorCells = 0;
  let missingCells = 0;
  const totalCells = Math.max(1, rowCount * headers.length);
  const missingByCol: Record<string, number> = {};
  const badIntByCol: Record<string, number> = {};
  const badDateByCol: Record<string, number> = {};
  const seen = new Map<string, number>();
  let duplicateRows = 0;
  let impossibleGoals = 0;

  const intFields = ["home_goals", "away_goals", "home_shots", "away_shots", "home_sot", "away_sot"];
  for (const r of rows) {
    for (const h of headers) {
      if (r[h] === null || r[h] === "") {
        missingCells++;
        missingByCol[h] = (missingByCol[h] ?? 0) + 1;
      }
    }
    if (reverse.date) {
      const v = r[reverse.date];
      if (v !== null && v !== "" && !isValidDate(v)) {
        badDateByCol[reverse.date] = (badDateByCol[reverse.date] ?? 0) + 1;
        errorCells++;
      }
    }
    for (const f of intFields) {
      const col = reverse[f];
      if (!col) continue;
      const v = r[col];
      if (v === null || v === "") continue;
      const n = typeof v === "number" ? v : Number(String(v).trim());
      const isOptional = f.endsWith("shots") || f.endsWith("_sot");
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 100) {
        if (!isOptional) errorCells++;
        badIntByCol[col] = (badIntByCol[col] ?? 0) + 1;
      }
    }
    if (reverse.home_goals && reverse.away_goals) {
      const hg = Number(r[reverse.home_goals]);
      const ag = Number(r[reverse.away_goals]);
      if (Number.isFinite(hg) && Number.isFinite(ag) && (hg > 15 || ag > 15)) impossibleGoals++;
    }
    if (reverse.date && reverse.home_team && reverse.away_team) {
      const key = `${String(r[reverse.date])}|${String(r[reverse.home_team]).toLowerCase()}|${String(r[reverse.away_team]).toLowerCase()}`;
      if (seen.has(key)) duplicateRows++;
      else seen.set(key, 1);
    }
  }

  for (const [col, n] of Object.entries(missingByCol)) {
    const pctMissing = n / rowCount;
    issues.push({ severity: pctMissing > 0.2 ? "warning" : "info", column: col, message: `${n} of ${rowCount} values are missing (${(pctMissing * 100).toFixed(1)}%)` });
  }
  for (const [col, n] of Object.entries(badDateByCol)) {
    issues.push({ severity: "error", column: col, message: `${n} values are not valid dates (use yyyy-mm-dd or dd/mm/yyyy)` });
  }
  for (const [col, n] of Object.entries(badIntByCol)) {
    issues.push({ severity: "warning", column: col, message: `${n} values are not non-negative whole numbers (0-100)` });
  }
  if (duplicateRows > 0) issues.push({ severity: "warning", message: `${duplicateRows} duplicate rows detected (same date and teams)` });
  if (impossibleGoals > 0) issues.push({ severity: "warning", message: `${impossibleGoals} rows have implausible goal totals (above 15 for one team)` });

  // Outcome value check for a conventional FTR column
  const ftrCol = headers.find((h) => ["ftr", "result", "outcome", "match_outcome"].includes(normHeader(h)));
  if (ftrCol) {
    let bad = 0;
    for (const r of rows) {
      const v = String(r[ftrCol] ?? "").trim().toLowerCase();
      if (v && !OUTCOME_ALIASES[v]) bad++;
    }
    if (bad > 0) issues.push({ severity: "warning", column: ftrCol, message: `${bad} rows have an unrecognised result value` });
  }

  // Class balance for the derived outcome
  const balance = { home: 0, draw: 0, away: 0 };
  if (reverse.home_goals && reverse.away_goals) {
    for (const r of rows) {
      const hg = Number(r[reverse.home_goals]);
      const ag = Number(r[reverse.away_goals]);
      if (!Number.isFinite(hg) || !Number.isFinite(ag)) continue;
      if (hg > ag) balance.home++;
      else if (hg === ag) balance.draw++;
      else balance.away++;
    }
    const total = balance.home + balance.draw + balance.away;
    if (total > 0) {
      const minShare = Math.min(balance.home, balance.draw, balance.away) / total;
      if (minShare < 0.05) issues.push({ severity: "info", message: `Class balance is skewed: home ${balance.home}, draw ${balance.draw}, away ${balance.away}. Draws are often rare; that is normal for football.` });
    }
  }

  const hasError = issues.some((i) => i.severity === "error");
  const errorRate = errorCells / Math.max(1, rowCount);
  const missingRate = missingCells / totalCells;
  let score = 100 - errorRate * 120 - missingRate * 60 - duplicateRows * 0.05 - impossibleGoals * 0.2;
  score = Math.max(0, Math.min(100, Math.round(score)));
  if (hasError) score = Math.min(score, 40);
  return { qualityScore: score, issues, blocked: hasError, balance, duplicateRows, missingCells };
}

function summarize(headers: string[], rows: Record<string, Cell>[]) {
  const numericColumns: UploadResult["summary"]["numericColumns"] = [];
  const textColumns: UploadResult["summary"]["textColumns"] = [];
  for (const h of headers) {
    let numeric = 0;
    let missing = 0;
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    const distinct = new Set<string>();
    for (const r of rows) {
      const v = r[h];
      if (v === null || v === "") {
        missing++;
        continue;
      }
      distinct.add(String(v));
      const n = typeof v === "number" ? v : Number(String(v).trim());
      if (Number.isFinite(n) && String(v).trim() !== "") {
        numeric++;
        min = Math.min(min, n);
        max = Math.max(max, n);
        sum += n;
      }
    }
    if (numeric >= rows.length * 0.8 && rows.length > 0) {
      numericColumns.push({ column: h, min, max, mean: Math.round((sum / numeric) * 1000) / 1000, missing });
    } else {
      textColumns.push({ column: h, distinct: distinct.size, missing });
    }
  }
  return { numericColumns, textColumns };
}

export function createDataset(input: { userId: number; filename: string; bytes: Uint8Array; name?: string; ip?: string | null }): UploadResult {
  if (input.bytes.length === 0) throw new DatasetError(422, "The uploaded file is empty.");
  if (input.bytes.length > config.uploadMaxBytes) {
    throw new DatasetError(413, `File is too large. Maximum size is ${(config.uploadMaxBytes / (1024 * 1024)).toFixed(1)} MB.`);
  }
  const { headers, rows, format } = parseUploadedFile(input.filename, input.bytes);
  const mapping = autoMap(headers);
  const validation = validateDataset(headers, rows, mapping);
  const summary = summarize(headers, rows);
  const name = (input.name ?? input.filename.replace(/\.[^.]+$/, "")).slice(0, 80);
  const preview = rows.slice(0, 20);
  const hash = sha256Hex(input.bytes).slice(0, 10);
  const res = db.run(
    `INSERT INTO datasets (owner_id, name, format, filename, row_count, column_count, columns_json, mapping_json, quality_score, issues_json, rows_json, version, is_sample, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)`,
    [
      input.userId,
      name,
      format,
      input.filename.slice(0, 120),
      rows.length,
      headers.length,
      JSON.stringify(headers),
      JSON.stringify(mapping),
      validation.qualityScore,
      JSON.stringify(validation.issues),
      JSON.stringify({ headers, rows }),
      nowIso(),
    ],
  );
  const id = Number(res.lastInsertRowid);
  audit(input.userId, "dataset.upload", `dataset:${id}`, { filename: input.filename, rows: rows.length, quality: validation.qualityScore, sha256: hash }, input.ip ?? null);
  return {
    id,
    name,
    format,
    filename: input.filename,
    rowCount: rows.length,
    columnCount: headers.length,
    columns: headers,
    mapping,
    qualityScore: validation.qualityScore,
    issues: validation.issues,
    preview,
    summary,
    isSample: false,
    label: "user-provided data - private to your account; never mixed into shared training data",
  };
}

export function getDataset(userId: number, id: number, includeRows = true) {
  const row = db.query("SELECT * FROM datasets WHERE id = ? AND deleted_at IS NULL").get(id) as Record<string, any> | null;
  if (!row) throw new DatasetError(404, "Dataset not found.");
  if (row.owner_id !== userId) throw new DatasetError(403, "You do not have access to this dataset.");
  const data = JSON.parse((row.rows_json as string) ?? '{"headers":[],"rows":[]}');
  const columns: string[] = JSON.parse(row.columns_json ?? "[]");
  const mapping: Record<string, string> = JSON.parse(row.mapping_json ?? "{}");
  const validation = validateDataset(data.headers, data.rows, mapping);
  return {
    id: row.id,
    name: row.name,
    format: row.format,
    filename: row.filename,
    rowCount: row.row_count,
    columnCount: row.column_count,
    columns,
    mapping,
    qualityScore: validation.qualityScore,
    issues: validation.issues,
    preview: includeRows ? data.rows.slice(0, 20) : [],
    summary: summarize(data.headers, data.rows),
    isSample: row.is_sample === 1,
    version: row.version,
    createdAt: row.created_at,
    label: "user-provided data - private to your account; never mixed into shared training data",
  };
}

export function listDatasets(userId: number) {
  const rows = db
    .query(
      `SELECT id, name, format, filename, row_count, column_count, quality_score, version, created_at
       FROM datasets WHERE owner_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 100`,
    )
    .all(userId) as Record<string, any>[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    format: r.format,
    filename: r.filename,
    rowCount: r.row_count,
    columnCount: r.column_count,
    qualityScore: r.quality_score,
    version: r.version,
    createdAt: r.created_at,
  }));
}

export function updateMapping(userId: number, id: number, mapping: Record<string, string>) {
  const row = db.query("SELECT * FROM datasets WHERE id = ? AND deleted_at IS NULL").get(id) as Record<string, any> | null;
  if (!row) throw new DatasetError(404, "Dataset not found.");
  if (row.owner_id !== userId) throw new DatasetError(403, "You do not have access to this dataset.");
  const data = JSON.parse(row.rows_json);
  const clean: Record<string, string> = {};
  for (const [col, target] of Object.entries(mapping)) {
    if (data.headers.includes(col) && (Object.keys(PLATFORM_SCHEMA).includes(target) || target === "")) clean[col] = target;
  }
  const validation = validateDataset(data.headers, data.rows, clean);
  db.run("UPDATE datasets SET mapping_json = ?, quality_score = ?, issues_json = ?, version = version + 1 WHERE id = ?", [
    JSON.stringify(clean),
    validation.qualityScore,
    JSON.stringify(validation.issues),
    id,
  ]);
  audit(userId, "dataset.mapping_update", `dataset:${id}`, { mapping: clean });
  return getDataset(userId, id, true);
}

export function deleteDataset(userId: number, id: number) {
  const row = db.query("SELECT * FROM datasets WHERE id = ? AND deleted_at IS NULL").get(id) as Record<string, any> | null;
  if (!row) throw new DatasetError(404, "Dataset not found.");
  if (row.owner_id !== userId) throw new DatasetError(403, "You do not have access to this dataset.");
  db.run("UPDATE datasets SET deleted_at = ?, rows_json = NULL WHERE id = ?", [nowIso(), id]);
  audit(userId, "dataset.delete", `dataset:${id}`, null);
  return { ok: true };
}
