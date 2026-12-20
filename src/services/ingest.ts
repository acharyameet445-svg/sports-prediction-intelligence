// Data ingestion: football-data.co.uk CSV adapter (via the open datasets/football-datasets mirror).
// Idempotent, with provenance, licence reference and freshness tracking.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { db, nowIso } from "../db/index.ts";
import { config } from "../config.ts";
import { sha256Hex } from "../util.ts";
import { resolveTeamName } from "./entities.ts";
import { SEASON_CODES, DATASET_URL } from "../../scripts/fetch-data.ts";

export const PROVIDER_NAME = "football-datasets (football-data.co.uk mirror)";
export const LICENCE_REF = "PDDL-1.0";
export const COMPETITION = "Premier League";
export const SPORT = "football";

export interface ProviderAdapter {
  readonly name: string;
  healthCheck(): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  loadSeasonFiles(): { code: string; file: string; content: string }[];
}

export const footballCsvAdapter: ProviderAdapter = {
  name: PROVIDER_NAME,
  async healthCheck() {
    const start = Date.now();
    try {
      const res = await fetch(`${DATASET_URL}/season-2526.csv`, { method: "HEAD" });
      return { ok: res.ok, latencyMs: Date.now() - start, error: res.ok ? undefined : `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - start, error: (err as Error).message };
    }
  },
  loadSeasonFiles() {
    if (!existsSync(config.rawFootballDir)) return [];
    const files = readdirSync(config.rawFootballDir).filter((f) => /^E0_\d{4}\.csv$/.test(f)).sort();
    return files.map((file) => ({
      code: file.replace(/^E0_/, "").replace(/\.csv$/, ""),
      file,
      content: readFileSync(join(config.rawFootballDir, file), "utf8"),
    }));
  },
};

export function seasonLabel(code: string): string {
  // "1920" -> "2019/20"
  const startYY = Number(code.slice(0, 2));
  const endYY = code.slice(2);
  const start = startYY >= 90 ? 1900 + startYY : 2000 + startYY;
  return `${start}/${endYY}`;
}

export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

export function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const headers = parseCsvLine(lines[0]).map((h) => h.replace(/^\uFEFF/, ""));
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]);
    const row: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) row[headers[j]] = cells[j] ?? "";
    rows.push(row);
  }
  return { headers, rows };
}

function parseDateToIso(d: string): string | null {
  if (!d) return null;
  let m = d.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (m) {
    const [, dd, mm, yyyy] = m;
    return new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), 15, 0, 0)).toISOString();
  }
  m = d.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const [, yyyy, mm, dd] = m;
    return new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), 15, 0, 0)).toISOString();
  }
  m = d.match(/^(\d{2})\/(\d{2})\/(\d{2})$/);
  if (m) {
    const [, dd, mm, yy] = m;
    const year = Number(yy) >= 90 ? 1900 + Number(yy) : 2000 + Number(yy);
    return new Date(Date.UTC(year, Number(mm) - 1, Number(dd), 15, 0, 0)).toISOString();
  }
  return null;
}

function toInt(v: string | undefined): number | null {
  if (v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}

export interface IngestSummary {
  files: number;
  rowsRead: number;
  eventsInserted: number;
  eventsSkipped: number;
  eventsRejected: number;
  teamsCreated: number;
  dataVersion: string;
  competitionId: number;
  seasons: { season: string; matches: number; from: string; to: string }[];
}

export function ensureEntityTables(): void {
  const now = nowIso();
  db.run(
    `INSERT INTO licence_register (source, url, permitted_uses, restrictions, attribution, expiry)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(source) DO UPDATE SET url=excluded.url, permitted_uses=excluded.permitted_uses, restrictions=excluded.restrictions, attribution=excluded.attribution`,
    [
      PROVIDER_NAME,
      "https://github.com/datasets/football-datasets",
      "Open data, public domain dedication (PDDL-1.0): use, modify and redistribute for any purpose, including commercial use.",
      "Source site football-data.co.uk requires permission for commercial use of its own files; this project uses the PDDL-licensed mirror. Verify terms before commercial launch.",
      "Football data sourced from football-data.co.uk via github.com/datasets/football-datasets (PDDL-1.0).",
      null,
    ],
  );
  db.run(
    `INSERT INTO providers (name, status, last_success_at, latency_ms, last_error, updated_at)
     VALUES (?, 'unknown', NULL, NULL, NULL, ?)
     ON CONFLICT(name) DO NOTHING`,
    [PROVIDER_NAME, now],
  );
}

export function ingestFootballData(): IngestSummary {
  ensureEntityTables();
  const started = nowIso();
  const files = footballCsvAdapter.loadSeasonFiles();
  const summary: IngestSummary = {
    files: files.length,
    rowsRead: 0,
    eventsInserted: 0,
    eventsSkipped: 0,
    eventsRejected: 0,
    teamsCreated: 0,
    dataVersion: "",
    competitionId: 0,
    seasons: [],
  };
  if (files.length === 0) {
    throw new Error("No raw data files found. Run `bun run fetch-data` first.");
  }

  db.run(
    `INSERT INTO competitions (sport, name, country, tier, format, active) VALUES (?, ?, ?, ?, ?, 1)
     ON CONFLICT(sport, name) DO NOTHING`,
    [SPORT, COMPETITION, "England", 1, "league"],
  );
  const comp = db.query("SELECT id FROM competitions WHERE sport = ? AND name = ?").get(SPORT, COMPETITION) as { id: number };
  summary.competitionId = comp.id;

  const teamIdCache = new Map<string, number>();
  const getTeamId = (rawName: string): number => {
    const name = resolveTeamName(rawName);
    const cached = teamIdCache.get(name);
    if (cached) return cached;
    const existing = db.query("SELECT id FROM teams WHERE sport = ? AND name = ?").get(SPORT, name) as { id: number } | null;
    if (existing) {
      teamIdCache.set(name, existing.id);
      return existing.id;
    }
    const res = db.run("INSERT INTO teams (sport, name, country) VALUES (?, ?, ?)", [SPORT, name, "England"]);
    summary.teamsCreated += 1;
    const id = Number(res.lastInsertRowid);
    teamIdCache.set(name, id);
    return id;
  };

  const hash = sha256Hex(files.map((f) => `${f.code}:${f.content.length}:${f.content.slice(0, 2000)}`).join("|"));
  summary.dataVersion = `football-open-${hash.slice(0, 12)}`;

  const seasonMap = new Map<string, { matches: number; from: string; to: string }>();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO events
      (sport, competition_id, season, home_team_id, away_team_id, kickoff_utc, status,
       home_goals, away_goals, home_shots, away_shots, home_sot, away_sot,
       source, source_url, source_timestamp, ingested_at, licence_ref, actual_result_verified_at)
     VALUES (?, ?, ?, ?, ?, ?, 'finished', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  );

  db.transaction(() => {
    for (const f of files) {
      const season = seasonLabel(f.code);
      const { rows } = parseCsv(f.content);
      const sourceUrl = `${DATASET_URL}/season-${f.code}.csv`;
      for (const r of rows) {
        summary.rowsRead += 1;
        const date = parseDateToIso(r.Date ?? r.date_utc ?? "");
        const homeName = r.HomeTeam ?? r.home_team ?? "";
        const awayName = r.AwayTeam ?? r.away_team ?? "";
        const hg = toInt(r.FTHG ?? r.fulltime_home);
        const ag = toInt(r.FTAG ?? r.fulltime_away);
        if (!date || !homeName || !awayName || hg === null || ag === null || hg < 0 || ag < 0 || hg > 20 || ag > 20) {
          summary.eventsRejected += 1;
          continue;
        }
        const homeId = getTeamId(homeName);
        const awayId = getTeamId(awayName);
        const res = insert.run(
          SPORT,
          comp.id,
          season,
          homeId,
          awayId,
          date,
          hg,
          ag,
          toInt(r.HS),
          toInt(r.AS),
          toInt(r.HST),
          toInt(r.AST),
          PROVIDER_NAME,
          sourceUrl,
          date,
          started,
          LICENCE_REF,
        );
        if (res.changes > 0) {
          summary.eventsInserted += 1;
          const s = seasonMap.get(season) ?? { matches: 0, from: date, to: date };
          s.matches += 1;
          if (date < s.from) s.from = date;
          if (date > s.to) s.to = date;
          seasonMap.set(season, s);
        } else {
          summary.eventsSkipped += 1;
        }
      }
    }
  })();

  summary.seasons = [...seasonMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([season, v]) => ({ season, ...v }));
  db.run(
    `UPDATE providers SET status = 'ok', last_success_at = ?, last_error = NULL, updated_at = ? WHERE name = ?`,
    [nowIso(), nowIso(), PROVIDER_NAME],
  );
  return summary;
}

export function providerStatus() {
  return db.query("SELECT * FROM providers ORDER BY id").all();
}

export function licenceRegister() {
  return db.query("SELECT * FROM licence_register ORDER BY id").all();
}
