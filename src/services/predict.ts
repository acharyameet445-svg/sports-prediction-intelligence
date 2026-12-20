// Prediction orchestration: routing, data assembly, model selection with explicit fallback,
// calibration/uncertainty, explanations, provenance and immutable storage.
import { db, nowIso } from "../db/index.ts";
import { DISCLAIMER } from "../config.ts";
import { footballEngine, FEATURE_LABELS, FootballState, type FootballMatch } from "../engines/football/engine.ts";
import { fitPoisson, scoreDistribution } from "../ml/poisson.ts";
import { DEFAULT_ELO_CONFIG, EloTable } from "../ml/elo.ts";
import {
  outcomeIndex,
  outcomeLabel,
  logLoss,
  brierScore,
  rps,
  type Probs,
} from "../ml/metrics.ts";
import { round, std } from "../util.ts";
import {
  baselinePredict,
  candidateProbabilities,
  loadFootballMatches,
  POISSON_HALF_LIFE_DAYS,
  servingCutoffIso,
  type CandidateArtifact,
} from "./training.ts";
import { getActiveModels, getModelArtifact, type ModelRunRow } from "./models.ts";
import { audit } from "../db/index.ts";

export class PredictionError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface FixtureInput {
  eventId?: number;
  homeTeam?: string;
  awayTeam?: string;
  kickoffUtc?: string;
  actualHomeGoals?: number | null;
  actualAwayGoals?: number | null;
}

interface EventRow {
  id: number;
  season: string;
  kickoff_utc: string;
  home: string;
  away: string;
  home_goals: number | null;
  away_goals: number | null;
  status: string;
  competition: string;
}

function findTeamByName(name: string): string | null {
  const row = db
    .query("SELECT name FROM teams WHERE sport = 'football' AND lower(name) = lower(?)")
    .get(name.trim()) as { name: string } | null;
  return row?.name ?? null;
}

function getEvent(eventId: number): EventRow | null {
  return (
    (db
      .query(
        `SELECT e.id, e.season, e.kickoff_utc, ht.name AS home, at.name AS away,
                e.home_goals, e.away_goals, e.status, c.name AS competition
         FROM events e
         JOIN teams ht ON ht.id = e.home_team_id
         JOIN teams at ON at.id = e.away_team_id
         JOIN competitions c ON c.id = e.competition_id
         WHERE e.id = ? AND e.sport = 'football'`,
      )
      .get(eventId) as EventRow | null) ?? null
  );
}

export interface ExplanationFactor {
  feature: string;
  label: string;
  value: number | string;
  reference?: number;
  effect?: number;
  direction?: "increases" | "decreases" | "neutral";
  note?: string;
}

// Local explanation by occlusion: replace one feature with the training mean and measure
// the change in the probability of the predicted (top) outcome.
function localFactors(art: CandidateArtifact, x: number[], labels: string[]): { factors: ExplanationFactor[]; caveat: string } {
  const base = candidateProbabilities(art, x).probs;
  let top = 0;
  for (let k = 1; k < base.length; k++) if (base[k] > base[top]) top = k;
  const factors: ExplanationFactor[] = [];
  for (let j = 0; j < x.length; j++) {
    const alt = x.slice();
    alt[j] = art.featureMean[j];
    const pAlt = candidateProbabilities(art, alt).probs;
    const effect = base[top] - pAlt[top];
    factors.push({
      feature: art.featureNames[j],
      label: FEATURE_LABELS[art.featureNames[j]] ?? art.featureNames[j],
      value: round(x[j], 3),
      reference: round(art.featureMean[j], 3),
      effect: round(effect, 4),
      direction: effect > 0.001 ? "increases" : effect < -0.001 ? "decreases" : "neutral",
      note: `Change in ${labels[top]} probability if this input were at the training average.`,
    });
  }
  factors.sort((a, b) => Math.abs(b.effect ?? 0) - Math.abs(a.effect ?? 0));
  return {
    factors: factors.slice(0, 6),
    caveat:
      "Explanations describe how the model used its inputs (occlusion against the training average). They are not real-world causes.",
  };
}

export interface CreatePredictionInput {
  userId: number;
  fixture: FixtureInput;
  ip?: string | null;
}

export function createPrediction(input: CreatePredictionInput) {
  const fixture = input.fixture;
  const cutoff = servingCutoffIso();
  let event: EventRow | null = null;
  let home: string;
  let away: string;
  let kickoff: string;
  let competition = "Premier League";
  let season: string | null = null;
  let retrospective = false;
  let mode: "event" | "custom" = "custom";

  if (fixture.eventId) {
    event = getEvent(Number(fixture.eventId));
    if (!event) throw new PredictionError(404, "Fixture not found.");
    home = event.home;
    away = event.away;
    kickoff = event.kickoff_utc;
    competition = event.competition;
    season = event.season;
    mode = "event";
    if (kickoff < cutoff) {
      throw new PredictionError(
        422,
        `This fixture is before the model training cutoff (${cutoff.slice(0, 10)}). Choose a fixture from the serving pool season or a future fixture.`,
      );
    }
  } else {
    if (!fixture.homeTeam || !fixture.awayTeam) throw new PredictionError(422, "Home team and away team are required.");
    if (!fixture.kickoffUtc) throw new PredictionError(422, "Kickoff time (UTC) is required.");
    const kickoffDate = new Date(fixture.kickoffUtc);
    if (Number.isNaN(kickoffDate.getTime())) throw new PredictionError(422, "Kickoff time is not a valid date.");
    const h = findTeamByName(fixture.homeTeam);
    const a = findTeamByName(fixture.awayTeam);
    if (!h || !a) throw new PredictionError(422, "Unknown team. Choose teams from the competition team list.");
    if (h === a) throw new PredictionError(422, "Home team and away team must be different.");
    home = h;
    away = a;
    kickoff = kickoffDate.toISOString();
    if (kickoff < cutoff) {
      throw new PredictionError(
        422,
        `Kickoff must be on or after ${cutoff.slice(0, 10)} (the model training cutoff). Otherwise the prediction would use a model trained on later data.`,
      );
    }
  }
  retrospective = new Date(kickoff).getTime() < Date.now();

  const matches = loadFootballMatches();
  const state = FootballState.asOf(matches, kickoff);
  const f = state.features(home, away, kickoff);
  if (f.isUnknownTeam) {
    throw new PredictionError(
      422,
      "Refused: at least one team has no prior match history before this kickoff. The model will not predict without data.",
    );
  }

  const active = getActiveModels("football", "1x2");
  let modelRow: ModelRunRow | null = active.primary;
  let fallbackUsed: string | null = null;
  if (!modelRow && active.baseline) {
    modelRow = active.baseline;
    fallbackUsed = active.fallbackUsed;
  }
  if (!modelRow) {
    throw new PredictionError(503, "No approved model is available. An admin must approve a model first.");
  }
  const artifact = getModelArtifact(modelRow);

  // Goals component (Poisson, fitted only on matches before kickoff).
  const priorMatches = matches.filter((m) => new Date(m.date).getTime() < new Date(kickoff).getTime());
  const priorDate = priorMatches.length ? priorMatches[priorMatches.length - 1].date : kickoff;
  const poisson = fitPoisson(matches, { refDate: kickoff, halfLifeDays: POISSON_HALF_LIFE_DAYS });
  const base = baselinePredict(poisson, home, away);
  const baselineProbs: Probs = base.probs.map((p) => round(p, 6));
  const labels = ["Home win", "Draw", "Away win"];

  let probs: number[];
  let uncertainty: Record<string, unknown>;
  let factors: ExplanationFactor[];
  let explanationCaveat: string;
  let memberProbs: number[][] | null = null;

  if (artifact.type === "poisson-strength") {
    probs = baselineProbs.slice();
    uncertainty = {
      method: "scoreline-distribution",
      note: "Probabilities come from the fitted Poisson scoreline distribution. Parameter uncertainty is not estimated for the baseline.",
      intervals: null,
    };
    factors = [
      { feature: "elo_diff", label: "Elo difference (home advantage included)", value: round(f.home.elo + DEFAULT_ELO_CONFIG.homeAdvantage - f.away.elo, 1) },
      { feature: "home_attack", label: "Home attack strength (Poisson)", value: round(poisson.attack[home] ?? 1, 3) },
      { feature: "away_defence", label: "Away defence strength (Poisson, higher = weaker)", value: round(poisson.defence[away] ?? 1, 3) },
      { feature: "away_attack", label: "Away attack strength (Poisson)", value: round(poisson.attack[away] ?? 1, 3) },
      { feature: "home_defence", label: "Home defence strength (Poisson, higher = weaker)", value: round(poisson.defence[home] ?? 1, 3) },
      { feature: "home_advantage", label: "Home advantage (expected goals: home vs away)", value: `${round(poisson.muHome, 3)} vs ${round(poisson.muAway, 3)}` },
    ];
    explanationCaveat = "Baseline explanation: fitted team strengths and rating difference. These are model inputs, not real-world causes.";
  } else {
    const res = candidateProbabilities(artifact, f.vector);
    probs = res.probs.map((p) => round(p, 6));
    const members: number[][] = res.memberProbs.map((mp) => mp.map((p) => round(p, 6)));
    memberProbs = members;
    const homeMembers = members.map((mp) => mp[0]);
    const ensembleStd = round(std(homeMembers), 4);
    const lo = members[0].map((_, k) => round(Math.min(...members.map((mp) => mp[k])), 4));
    const hi = members[0].map((_, k) => round(Math.max(...members.map((mp) => mp[k])), 4));
    uncertainty = {
      method: "bagged-members",
      members: members.length,
      note: `Range across ${members.length} bagged ensemble members (trained on bootstrap resamples). Shows model disagreement, not a guarantee.`,
      intervals: { Home: [lo[0], hi[0]], Draw: [lo[1], hi[1]], Away: [lo[2], hi[2]] },
      disagreementHomeWinStd: ensembleStd,
    };
    const local = localFactors(artifact, f.vector, labels);
    factors = local.factors;
    explanationCaveat = local.caveat;
  }

  // Normalise probs to sum to 1 after rounding.
  const s = probs.reduce((a, b) => a + b, 0);
  probs = probs.map((p) => round(p / s, 6));

  const topIndex = probs.indexOf(Math.max(...probs));
  const now = nowIso();
  const dataFreshness = {
    latestResultUsedBeforeKickoff: priorDate,
    provider: "football-datasets (football-data.co.uk mirror)",
    licence: "PDDL-1.0",
    dataVersion: modelRow.data_version,
    modelTrainedAt: modelRow.created_at,
    note: "Features use only matches that kicked off before this fixture. No live data is used.",
  };

  const output = {
    task: "1x2",
    labels,
    probs,
    baselineProbs,
    mostLikely: labels[topIndex],
    goals: {
      source: "Poisson team-strength component fitted on matches before kickoff",
      lambdaHome: round(base.lambdaHome, 3),
      lambdaAway: round(base.lambdaAway, 3),
      expectedTotal: round(base.lambdaHome + base.lambdaAway, 3),
      over25: round(base.dist.over25, 4),
      btts: round(base.dist.btts, 4),
      topScores: base.dist.topScores.map((t) => ({ ...t, probability: round(t.probability, 4) })),
      totalGoals: base.dist.totalGoals.map((p) => round(p, 4)),
    },
    model: {
      id: modelRow.id,
      algorithm: modelRow.algorithm,
      label: modelRow.is_baseline ? footballEngine.baseline.label : footballEngine.candidates.find((c) => c.id === modelRow!.algorithm)?.label ?? modelRow.algorithm,
      version: modelRow.version_label,
      isBaseline: modelRow.is_baseline === 1,
      featureVersion: modelRow.feature_version,
    },
    memberProbs,
    lowData: f.isLowData,
    lowDataNote: f.isLowData
      ? `Low-data warning: prior matches at kickoff (home ${f.samples.homeMatches}, away ${f.samples.awayMatches}). Treat probabilities as low-confidence.`
      : null,
    samples: f.samples,
    mode,
    retrospective,
    disclaimer: DISCLAIMER,
    explanationCaveat,
  };

  const inputSnapshot = {
    mode,
    eventId: event?.id ?? null,
    homeTeam: home,
    awayTeam: away,
    kickoffUtc: kickoff,
    featureVector: f.vector.map((v) => round(v, 5)),
    featureNames: footballEngine.featureNames,
    samples: f.samples,
    asOf: `${kickoff} (strictly earlier matches only)`,
    trainingCutoff: cutoff,
    modelArtifactVersion: modelRow.version_label,
    dataVersion: modelRow.data_version,
    fallbackUsed,
  };

  const lockTime = kickoff;
  const insert = db.query(
    `INSERT INTO predictions
      (user_id, event_id, sport, task, competition, season, home_team, away_team, kickoff_utc,
       model_id, model_version, is_baseline, fallback_used, output_json, uncertainty_json, factors_json,
       input_snapshot_json, calibrated, input_source, data_freshness_json, lock_time, created_at)
     VALUES (?, ?, 'football', '1x2', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'platform', ?, ?, ?)`,
  );
  const res = insert.run(
    input.userId,
    event?.id ?? null,
    competition,
    season,
    home,
    away,
    kickoff,
    modelRow.id,
    modelRow.version_label,
    modelRow.is_baseline,
    fallbackUsed,
    JSON.stringify(output),
    JSON.stringify(uncertainty),
    JSON.stringify({ caveat: explanationCaveat, factors }),
    JSON.stringify(inputSnapshot),
    1,
    JSON.stringify(dataFreshness),
    lockTime,
    now,
  );
  const predictionId = Number(res.lastInsertRowid);

  // Settle immediately when the actual result is already known.
  let settlement = null;
  if (event && event.status === "finished" && event.home_goals !== null && event.away_goals !== null) {
    settlement = settlePrediction(predictionId, event.home_goals, event.away_goals, "event result (open dataset)", input.userId);
  } else if (
    fixture.actualHomeGoals !== undefined &&
    fixture.actualHomeGoals !== null &&
    fixture.actualAwayGoals !== undefined &&
    fixture.actualAwayGoals !== null
  ) {
    settlement = settlePrediction(predictionId, Number(fixture.actualHomeGoals), Number(fixture.actualAwayGoals), "user-provided result", input.userId);
  }

  audit(input.userId, "prediction.create", `prediction:${predictionId}`, { eventId: event?.id ?? null, modelId: modelRow.id }, input.ip ?? null);
  return { predictionId, prediction: getPrediction(predictionId)!, settlement };
}

export interface EvaluationRow {
  prediction_id: number;
  actual_json: string;
  outcome: string;
  log_loss: number;
  brier: number;
  rps: number;
  baseline_log_loss: number;
  baseline_brier: number;
  baseline_rps: number;
  source: string;
  evaluated_at: string;
}

export function settlePrediction(
  predictionId: number,
  homeGoals: number,
  awayGoals: number,
  source: string,
  actorId: number,
): EvaluationRow | null {
  if (!Number.isInteger(homeGoals) || !Number.isInteger(awayGoals) || homeGoals < 0 || awayGoals < 0 || homeGoals > 30 || awayGoals > 30) {
    throw new PredictionError(422, "Actual scores must be non-negative whole numbers (0-30).");
  }
  const pred = db.query("SELECT * FROM predictions WHERE id = ?").get(predictionId) as { output_json: string; kickoff_utc: string } | null;
  if (!pred) throw new PredictionError(404, "Prediction not found.");
  if (new Date(pred.kickoff_utc).getTime() > Date.now()) {
    throw new PredictionError(422, "The fixture has not started yet. A prediction can be settled only after kickoff.");
  }
  const existing = db.query("SELECT * FROM prediction_evaluations WHERE prediction_id = ?").get(predictionId) as EvaluationRow | null;
  if (existing) return existing;
  const out = JSON.parse(pred.output_json);
  const y = outcomeIndex(homeGoals, awayGoals);
  const probs: Probs = out.probs;
  const baseProbs: Probs = out.baselineProbs;
  const row: EvaluationRow = {
    prediction_id: predictionId,
    actual_json: JSON.stringify({ home_goals: homeGoals, away_goals: awayGoals }),
    outcome: outcomeLabel(y),
    log_loss: round(logLoss(probs, y), 5),
    brier: round(brierScore(probs, y), 5),
    rps: round(rps(probs, y), 5),
    baseline_log_loss: round(logLoss(baseProbs, y), 5),
    baseline_brier: round(brierScore(baseProbs, y), 5),
    baseline_rps: round(rps(baseProbs, y), 5),
    source,
    evaluated_at: nowIso(),
  };
  db.run(
    `INSERT INTO prediction_evaluations
      (prediction_id, actual_json, outcome, log_loss, brier, rps, baseline_log_loss, baseline_brier, baseline_rps, source, evaluated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.prediction_id,
      row.actual_json,
      row.outcome,
      row.log_loss,
      row.brier,
      row.rps,
      row.baseline_log_loss,
      row.baseline_brier,
      row.baseline_rps,
      row.source,
      row.evaluated_at,
    ],
  );
  audit(actorId, "prediction.settle", `prediction:${predictionId}`, { homeGoals, awayGoals, source }, null);
  return row;
}

export function getPrediction(id: number) {
  const row = db
    .query(
      `SELECT p.*, u.email AS user_email, ev.id AS ev_id, ev.status AS event_status
       FROM predictions p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN events ev ON ev.id = p.event_id
       WHERE p.id = ?`,
    )
    .get(id) as Record<string, unknown> | null;
  if (!row) return null;
  const ev = (db.query("SELECT * FROM prediction_evaluations WHERE prediction_id = ?").get(id) as EvaluationRow | null) ?? null;
  return {
    id: row.id as number,
    userId: row.user_id as number,
    userEmail: row.user_email as string,
    eventId: (row.event_id as number | null) ?? null,
    sport: row.sport as string,
    task: row.task as string,
    competition: row.competition as string,
    season: row.season as string | null,
    homeTeam: row.home_team as string,
    awayTeam: row.away_team as string,
    kickoffUtc: row.kickoff_utc as string,
    modelId: row.model_id as number,
    modelVersion: row.model_version as string,
    isBaseline: row.is_baseline === 1,
    fallbackUsed: (row.fallback_used as string | null) ?? null,
    output: JSON.parse(row.output_json as string),
    uncertainty: JSON.parse((row.uncertainty_json as string) ?? "null"),
    factors: JSON.parse((row.factors_json as string) ?? "null"),
    inputSnapshot: JSON.parse(row.input_snapshot_json as string),
    calibrated: row.calibrated === 1,
    inputSource: row.input_source as string,
    dataFreshness: JSON.parse((row.data_freshness_json as string) ?? "null"),
    lockTime: row.lock_time as string,
    createdAt: row.created_at as string,
    evaluation: ev
      ? {
          actual: JSON.parse(ev.actual_json),
          outcome: ev.outcome,
          logLoss: ev.log_loss,
          brier: ev.brier,
          rps: ev.rps,
          baselineLogLoss: ev.baseline_log_loss,
          baselineBrier: ev.baseline_brier,
          baselineRps: ev.baseline_rps,
          source: ev.source,
          evaluatedAt: ev.evaluated_at,
        }
      : null,
  };
}

export type PredictionView = NonNullable<ReturnType<typeof getPrediction>>;

export function listPredictions(filter: { userId?: number; limit?: number; offset?: number }) {
  const limit = Math.min(200, Math.max(1, filter.limit ?? 50));
  const offset = Math.max(0, filter.offset ?? 0);
  const where = filter.userId ? "WHERE p.user_id = ?" : "";
  const params = filter.userId ? [filter.userId, limit, offset] : [limit, offset];
  const rows = db
    .query(
      `SELECT p.id, p.user_id, u.email AS user_email, p.home_team, p.away_team, p.kickoff_utc, p.model_version,
              p.is_baseline, p.season, p.created_at, p.output_json, p.fallback_used,
              ev.rps, ev.brier, ev.log_loss, ev.baseline_rps, ev.baseline_log_loss, ev.outcome, ev.actual_json
       FROM predictions p
       LEFT JOIN users u ON u.id = p.user_id
       LEFT JOIN prediction_evaluations ev ON ev.prediction_id = p.id
       ${where}
       ORDER BY p.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params) as Record<string, unknown>[];
  const countRow = db
    .query(`SELECT COUNT(*) AS n FROM predictions p ${filter.userId ? "WHERE p.user_id = ?" : ""}`)
    .get(...(filter.userId ? [filter.userId] : [])) as { n: number };
  return {
    total: countRow.n,
    items: rows.map((r) => {
      const out = JSON.parse(r.output_json as string);
      return {
        id: r.id as number,
        userId: r.user_id as number,
        userEmail: r.user_email as string,
        homeTeam: r.home_team as string,
        awayTeam: r.away_team as string,
        kickoffUtc: r.kickoff_utc as string,
        season: r.season as string | null,
        modelVersion: r.model_version as string,
        isBaseline: r.is_baseline === 1,
        fallbackUsed: r.fallback_used ?? null,
        createdAt: r.created_at as string,
        probs: out.probs,
        mostLikely: out.mostLikely,
        calibrated: out.model?.isBaseline === false,
        settled: r.outcome !== null && r.outcome !== undefined,
        outcome: (r.outcome as string | null) ?? null,
        rps: (r.rps as number | null) ?? null,
        logLoss: (r.log_loss as number | null) ?? null,
        brier: (r.brier as number | null) ?? null,
        baselineRps: (r.baseline_rps as number | null) ?? null,
        actual: r.actual_json ? JSON.parse(r.actual_json as string) : null,
      };
    }),
  };
}

export function predictionSummaryStats(userId?: number) {
  const where = userId ? "WHERE p.user_id = ?" : "";
  const params = userId ? [userId] : [];
  const row = db
    .query(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN ev.prediction_id IS NOT NULL THEN 1 ELSE 0 END) AS settled,
              AVG(ev.rps) AS avg_rps, AVG(ev.brier) AS avg_brier, AVG(ev.log_loss) AS avg_log_loss,
              AVG(ev.baseline_rps) AS avg_baseline_rps, AVG(ev.baseline_log_loss) AS avg_baseline_log_loss,
              SUM(CASE WHEN ev.prediction_id IS NOT NULL AND ev.rps < ev.baseline_rps THEN 1 ELSE 0 END) AS beat_baseline
       FROM predictions p LEFT JOIN prediction_evaluations ev ON ev.prediction_id = p.id ${where}`,
    )
    .get(...params) as Record<string, number | null>;
  return {
    total: row.total ?? 0,
    settled: row.settled ?? 0,
    avgRps: row.avg_rps,
    avgBrier: row.avg_brier,
    avgLogLoss: row.avg_log_loss,
    avgBaselineRps: row.avg_baseline_rps,
    avgBaselineLogLoss: row.avg_baseline_log_loss,
    beatBaselineCount: row.beat_baseline ?? 0,
  };
}

export function scoringDistributionSummary() {
  const rows = db
    .query("SELECT output_json FROM predictions ORDER BY id DESC LIMIT 500")
    .all() as { output_json: string }[];
  const counts = [0, 0, 0];
  for (const r of rows) {
    const out = JSON.parse(r.output_json);
    const top = out.labels.indexOf(out.mostLikely);
    if (top >= 0) counts[top] += 1;
  }
  return { home: counts[0], draw: counts[1], away: counts[2], sample: rows.length };
}

export { EloTable, scoreDistribution };
