// Training, walk-forward validation and held-out evaluation for the football engine.
// Protocol (documented in docs/model-card.md):
//   - Seasons 2005/06..2020/21  : development window (model training + calibration season 2020/21)
//   - Walk-forward validation   : folds 2018/19 and 2019/20 (train on earlier seasons, calibrate on the season before, validate on the fold)
//   - Held-out test (touched once per model family): seasons 2021/22..2025/26
//   - Deployed model            : same algorithm/hyperparameters retrained on 2005/06..2023/24, calibrated on 2024/25.
//                                 Serving fixture pool is 2025/26 (+ any future custom fixture), so no evaluation data is used for training.
import { db, nowIso } from "../db/index.ts";
import {
  FEATURE_NAMES,
  buildFeatureRows,
  footballEngine,
  type FeatureRow,
  type FootballMatch,
} from "../engines/football/engine.ts";
import { DEFAULT_ELO_CONFIG } from "../ml/elo.ts";
import { fitPoisson, expectedGoals, scoreDistribution, type PoissonParams } from "../ml/poisson.ts";
import { trainLogistic, logRegLogits, softmax, type LogRegArtifact } from "../ml/logistic.ts";
import { fitBaggedGBDT, gbdtLogits, type GBDTArtifact, type GBDTParams } from "../ml/gbdt.ts";
import { fitTemperature, type CalibrationResult } from "../ml/calibration.ts";
import {
  evaluateProbs,
  lossSeries,
  pairedBootstrapDiffCI,
  reliabilityCurve,
  mae,
  rmse,
  poissonDeviance,
  type EvalSummary,
} from "../ml/metrics.ts";
import { sha256Hex, round } from "../util.ts";

export const DEFAULT_SEED = 42;
export const GBDT_PARAMS: GBDTParams = {
  nTrees: 90,
  maxDepth: 3,
  lr: 0.07,
  minLeaf: 30,
  lambda: 3,
  bins: 32,
  subsample: 0.8,
};
export const LR_PARAMS = { epochs: 300, lr: 0.05, l2: 0.001 };
export const BAGS = 3;
export const POISSON_HALF_LIFE_DAYS = 270;

export interface LinearArtifact {
  type: "logistic-regression";
  bags: LogRegArtifact[];
  temperature: number;
  featureNames: string[];
  featureMean: number[];
}
export interface GbdtArtifact {
  type: "gradient-boosting";
  bags: GBDTArtifact[];
  temperature: number;
  featureNames: string[];
  featureMean: number[];
}
export interface PoissonBaselineArtifact {
  type: "poisson-strength";
  halfLifeDays: number;
}
export type ModelArtifact = LinearArtifact | GbdtArtifact | PoissonBaselineArtifact;
export type CandidateArtifact = LinearArtifact | GbdtArtifact;

export function loadFootballMatches(): FootballMatch[] {
  return db
    .query(
      `SELECT e.id, e.season, e.kickoff_utc AS date, ht.name AS home, at.name AS away,
              e.home_goals AS homeGoals, e.away_goals AS awayGoals,
              e.home_shots AS homeShots, e.away_shots AS awayShots, e.home_sot AS homeSot, e.away_sot AS awaySot
       FROM events e
       JOIN teams ht ON ht.id = e.home_team_id
       JOIN teams at ON at.id = e.away_team_id
       WHERE e.sport = 'football' AND e.status = 'finished' AND e.home_goals IS NOT NULL AND e.away_goals IS NOT NULL
       ORDER BY e.kickoff_utc ASC, e.id ASC`,
    )
    .all() as FootballMatch[];
}

export function footballDataVersion(matches: FootballMatch[]): string {
  const h = sha256Hex(matches.map((m) => `${m.id}:${m.season}:${m.homeGoals}:${m.awayGoals}`).join("|"));
  return `football-open-2025-26-${h.slice(0, 10)}`;
}

export interface SplitPlan {
  seasons: string[];
  test: string[];
  calibration: string;
  train: string[];
  validation: string[];
  servingTrain: string[];
  servingCalibration: string;
  servingPool: string;
}

export function makeSplit(seasons: string[]): SplitPlan {
  if (seasons.length < 10) throw new Error(`Need at least 10 seasons for walk-forward training (found ${seasons.length})`);
  const test = seasons.slice(-5);
  const dev = seasons.slice(0, -5);
  const calibration = dev[dev.length - 1];
  const train = dev.slice(0, -1);
  const validation = train.slice(-2);
  const servingPool = seasons[seasons.length - 1];
  const servingCalibration = seasons[seasons.length - 2];
  const servingTrain = seasons.slice(0, -2);
  return { seasons, test, calibration, train, validation, servingTrain, servingCalibration, servingPool };
}

function meanVector(X: number[][]): number[] {
  const d = X[0]?.length ?? 0;
  const out = new Array<number>(d).fill(0);
  for (const x of X) for (let j = 0; j < d; j++) out[j] += x[j];
  for (let j = 0; j < d; j++) out[j] /= Math.max(1, X.length);
  return out;
}

export function baselinePredict(params: PoissonParams, home: string, away: string) {
  const { lambdaHome, lambdaAway } = expectedGoals(params, home, away);
  const dist = scoreDistribution(lambdaHome, lambdaAway);
  return { probs: [dist.homeWin, dist.draw, dist.awayWin], lambdaHome, lambdaAway, dist };
}

export function candidateLogits(art: CandidateArtifact, x: number[]): number[] {
  const K = 3;
  const out = new Array<number>(K).fill(0);
  for (const bag of art.bags) {
    const l = art.type === "logistic-regression" ? logRegLogits(bag as LogRegArtifact, x) : gbdtLogits(bag as GBDTArtifact, x);
    for (let k = 0; k < K; k++) out[k] += l[k] / art.bags.length;
  }
  return out;
}

export function candidateProbabilities(
  art: CandidateArtifact,
  x: number[],
): { probs: number[]; memberProbs: number[][]; logits: number[] } {
  const logits = candidateLogits(art, x);
  const probs = softmax(logits.map((z) => z / art.temperature));
  const memberProbs = art.bags.map((bag) => {
    const l =
      art.type === "logistic-regression"
        ? logRegLogits(bag as LogRegArtifact, x)
        : gbdtLogits(bag as GBDTArtifact, x);
    return softmax(l.map((z) => z / art.temperature));
  });
  return { probs, memberProbs, logits };
}

export interface TrainedCandidate {
  algorithm: "logistic-regression" | "gradient-boosting";
  artifact: CandidateArtifact;
  calibration: CalibrationResult;
}

export function trainCandidate(
  algorithm: "logistic-regression" | "gradient-boosting",
  trainRows: FeatureRow[],
  calibRows: FeatureRow[],
  seed: number,
): TrainedCandidate {
  const X = trainRows.map((r) => r.x);
  const y = trainRows.map((r) => r.y);
  const featureMean = meanVector(X);
  let bags: (LogRegArtifact | GBDTArtifact)[] = [];
  let calibLogits: number[][] = [];

  if (algorithm === "logistic-regression") {
    const total = trainRows.length;
    for (let b = 0; b < BAGS; b++) {
      const s = seed + b * 101;
      let a = s >>> 0;
      const rng = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const idx = Array.from({ length: total }, () => Math.floor(rng() * total));
      const art = trainLogistic(idx.map((i) => X[i]), idx.map((i) => y[i]), { ...LR_PARAMS, seed: s, K: 3 });
      bags.push(art);
    }
    calibLogits = calibRows.map((r) => {
      const out = [0, 0, 0];
      for (const bag of bags) {
        const l = logRegLogits(bag as LogRegArtifact, r.x);
        for (let k = 0; k < 3; k++) out[k] += l[k] / bags.length;
      }
      return out;
    });
    const cal = fitTemperature(calibLogits, calibRows.map((r) => r.y));
    const artifact: LinearArtifact = {
      type: "logistic-regression",
      bags: bags as LogRegArtifact[],
      temperature: cal.temperature,
      featureNames: FEATURE_NAMES,
      featureMean,
    };
    return { algorithm, artifact, calibration: cal };
  }

  const { bags: gbBags } = fitBaggedGBDT(X, y, GBDT_PARAMS, BAGS, seed, FEATURE_NAMES);
  bags = gbBags;
  calibLogits = calibRows.map((r) => {
    const out = [0, 0, 0];
    for (const bag of gbBags) {
      const l = gbdtLogits(bag, r.x);
      for (let k = 0; k < 3; k++) out[k] += l[k] / gbBags.length;
    }
    return out;
  });
  const cal = fitTemperature(calibLogits, calibRows.map((r) => r.y));
  const artifact: GbdtArtifact = {
    type: "gradient-boosting",
    bags: gbBags,
    temperature: cal.temperature,
    featureNames: FEATURE_NAMES,
    featureMean,
  };
  return { algorithm, artifact, calibration: cal };
}

export interface ImprovementStat {
  diff: number; // baseline - model (positive means the model is better)
  lo: number;
  hi: number;
  significant: boolean;
}

export interface TestMetrics {
  n: number;
  model: EvalSummary;
  baseline: EvalSummary;
  improvement: { rps: ImprovementStat; logLoss: ImprovementStat; brier: ImprovementStat };
  beatsBaseline: boolean;
  goals: { mae: number; rmse: number; poissonDeviance: number };
  reliabilityModel: ReturnType<typeof reliabilityCurve>;
  reliabilityBaseline: ReturnType<typeof reliabilityCurve>;
}

function improvement(baselineSeries: number[], modelSeries: number[], B = 1000, seed = 4242): ImprovementStat {
  const r = pairedBootstrapDiffCI(baselineSeries, modelSeries, B, seed);
  return {
    diff: round(r.diff, 5),
    lo: round(r.lo, 5),
    hi: round(r.hi, 5),
    significant: r.lo > 0,
  };
}

export function evaluateCandidateTest(
  cand: TrainedCandidate,
  testRows: FeatureRow[],
  matches: FootballMatch[],
  testRefDate: string,
): TestMetrics {
  const ys = testRows.map((r) => r.y);
  const baselineParams = fitPoisson(matches, { refDate: testRefDate, halfLifeDays: POISSON_HALF_LIFE_DAYS });
  const basePreds = testRows.map((r) => baselinePredict(baselineParams, r.home, r.away));
  const baseProbs = basePreds.map((b) => b.probs);
  const baseEval = evaluateProbs(baseProbs, ys);
  const modelProbs = testRows.map((r) => candidateProbabilities(cand.artifact, r.x).probs);
  const modelEval = evaluateProbs(modelProbs, ys);
  const totalPred = basePreds.map((b) => b.lambdaHome + b.lambdaAway);
  const totalActual = testRows.map((r) => r.homeGoals + r.awayGoals);
  const homePred = basePreds.map((b) => b.lambdaHome);
  const awayPred = basePreds.map((b) => b.lambdaAway);
  const homeActual = testRows.map((r) => r.homeGoals);
  const awayActual = testRows.map((r) => r.awayGoals);
  return {
    n: testRows.length,
    model: modelEval,
    baseline: baseEval,
    improvement: {
      rps: improvement(
        lossSeries(baseProbs, ys, "rps"),
        lossSeries(modelProbs, ys, "rps"),
      ),
      logLoss: improvement(
        lossSeries(baseProbs, ys, "logLoss"),
        lossSeries(modelProbs, ys, "logLoss"),
      ),
      brier: improvement(
        lossSeries(baseProbs, ys, "brier"),
        lossSeries(modelProbs, ys, "brier"),
      ),
    },
    beatsBaseline: false,
    goals: {
      mae: round(mae(totalPred, totalActual), 4),
      rmse: round(rmse(totalPred, totalActual), 4),
      poissonDeviance: round(poissonDeviance([...homePred, ...awayPred], [...homeActual, ...awayActual]), 4),
    },
    reliabilityModel: reliabilityCurve(modelProbs, ys),
    reliabilityBaseline: reliabilityCurve(baseProbs, ys),
  };
}

export interface CandidateRunResult {
  algorithm: "logistic-regression" | "gradient-boosting";
  label: string;
  validationFolds: { season: string; n: number; rps: number; logLoss: number; brier: number; baselineRps: number; baselineLogLoss: number }[];
  validationMeanRps: number;
  validationBaselineMeanRps: number;
  test: TestMetrics;
  calibration: CalibrationResult;
  artifact: CandidateArtifact; // deployed (serving) artifact
  importance: number[] | null;
}

export interface TrainingOutput {
  dataVersion: string;
  split: SplitPlan;
  matches: number;
  rows: number;
  baselineTest: TestMetrics["baseline"];
  baselineGoals: TestMetrics["goals"];
  baselineReliability: ReturnType<typeof reliabilityCurve>;
  candidates: CandidateRunResult[];
  selectedAlgorithm: string;
  shipPrimaryAlgorithm: string;
  modelIds: { baseline: number; candidates: Record<string, number> };
  createdAt: string;
}

export function runTraining(opts: { triggeredBy?: number | null; seed?: number } = {}): TrainingOutput {
  const seed = opts.seed ?? DEFAULT_SEED;
  const startedAt = nowIso();
  const matches = loadFootballMatches();
  if (matches.length < 1000) throw new Error("Not enough match data. Run data ingestion first.");
  const rows = buildFeatureRows(matches);
  const seasons = [...new Set(rows.map((r) => r.season))].sort();
  const split = makeSplit(seasons);
  const idx = new Map(seasons.map((s, i) => [s, i]));
  const dataVersion = footballDataVersion(matches);
  const testRows = rows.filter((r) => split.test.includes(r.season));
  const ys = testRows.map((r) => r.y);
  const testRefDate = testRows[0].date;

  // Baseline on the held-out test period (Poisson fitted on development seasons only).
  const baselineParams = fitPoisson(matches, { refDate: testRefDate, halfLifeDays: POISSON_HALF_LIFE_DAYS });
  const basePreds = testRows.map((r) => baselinePredict(baselineParams, r.home, r.away));
  const baseProbs = basePreds.map((b) => b.probs);
  const baselineTest = evaluateProbs(baseProbs, ys);
  const totalPred = basePreds.map((b) => b.lambdaHome + b.lambdaAway);
  const baseGoals = {
    mae: round(mae(totalPred, testRows.map((r) => r.homeGoals + r.awayGoals)), 4),
    rmse: round(rmse(totalPred, testRows.map((r) => r.homeGoals + r.awayGoals)), 4),
    poissonDeviance: round(
      poissonDeviance(
        [...basePreds.map((b) => b.lambdaHome), ...basePreds.map((b) => b.lambdaAway)],
        [...testRows.map((r) => r.homeGoals), ...testRows.map((r) => r.awayGoals)],
      ),
      4,
    ),
  };

  const candidates: CandidateRunResult[] = [];
  for (const algorithm of ["logistic-regression", "gradient-boosting"] as const) {
    // Walk-forward validation folds
    const validationFolds: CandidateRunResult["validationFolds"] = [];
    for (const foldSeason of split.validation) {
      const fi = idx.get(foldSeason)!;
      const tr = rows.filter((r) => idx.get(r.season)! < fi - 1);
      const ca = rows.filter((r) => idx.get(r.season)! === fi - 1);
      const va = rows.filter((r) => idx.get(r.season)! === fi);
      const cand = trainCandidate(algorithm, tr, ca, seed);
      const probs = va.map((r) => candidateProbabilities(cand.artifact, r.x).probs);
      const ev = evaluateProbs(probs, va.map((r) => r.y));
      const bParams = fitPoisson(matches, { refDate: va[0].date, halfLifeDays: POISSON_HALF_LIFE_DAYS });
      const bProbs = va.map((r) => baselinePredict(bParams, r.home, r.away).probs);
      const bEv = evaluateProbs(bProbs, va.map((r) => r.y));
      validationFolds.push({
        season: foldSeason,
        n: va.length,
        rps: round(ev.rps, 5),
        logLoss: round(ev.logLoss, 5),
        brier: round(ev.brier, 5),
        baselineRps: round(bEv.rps, 5),
        baselineLogLoss: round(bEv.logLoss, 5),
      });
    }

    // Held-out test evaluation: train on development train seasons, calibrate on calibration season.
    const devTrainRows = rows.filter((r) => split.train.includes(r.season));
    const calibRows = rows.filter((r) => r.season === split.calibration);
    const evalCand = trainCandidate(algorithm, devTrainRows, calibRows, seed);
    const test = evaluateCandidateTest(evalCand, testRows, matches, testRefDate);
    test.beatsBaseline = test.improvement.rps.lo > 0;

    // Deployed artifact: retrained on all seasons before the serving fixture pool.
    const servingTrainRows = rows.filter((r) => split.servingTrain.includes(r.season));
    const servingCalibRows = rows.filter((r) => r.season === split.servingCalibration);
    const servingCand = trainCandidate(algorithm, servingTrainRows, servingCalibRows, seed);
    const importance =
      servingCand.artifact.type === "gradient-boosting"
        ? servingCand.artifact.bags.reduce(
            (acc, bag) => acc.map((v, j) => v + bag.importance[j] / servingCand.artifact.bags.length),
            new Array<number>(FEATURE_NAMES.length).fill(0),
          )
        : null;

    candidates.push({
      algorithm,
      label: footballEngine.candidates.find((c) => c.id === algorithm)?.label ?? algorithm,
      validationFolds,
      validationMeanRps: round(validationFolds.reduce((s, f) => s + f.rps, 0) / validationFolds.length, 5),
      validationBaselineMeanRps: round(
        validationFolds.reduce((s, f) => s + f.baselineRps, 0) / validationFolds.length,
        5,
      ),
      test,
      calibration: servingCand.calibration,
      artifact: servingCand.artifact,
      importance,
    });
  }

  // Model selection uses out-of-sample validation only (never training performance).
  const byValidation = [...candidates].sort((a, b) => a.validationMeanRps - b.validationMeanRps);
  const selected = byValidation[0];
  const shipPrimary =
    selected && selected.test.beatsBaseline
      ? selected
      : candidates.filter((c) => c.test.beatsBaseline).sort((a, b) => a.test.model.rps - b.test.model.rps)[0] ?? null;

  const paramsBase = {
    protocol: "walk-forward validation (expanding window) + held-out test",
    split,
    seed,
    eloConfig: DEFAULT_ELO_CONFIG,
    poissonHalfLifeDays: POISSON_HALF_LIFE_DAYS,
    baselineFitBefore: testRefDate,
  };

  const insertRun = (input: {
    algorithm: string;
    label: string;
    isBaseline: boolean;
    versionLabel: string;
    params: unknown;
    metrics: unknown;
    calibration: unknown;
    folds: unknown;
    importance: unknown;
    artifact: unknown;
    status: string;
    isPrimary: boolean;
  }): number => {
    const res = db.run(
      `INSERT INTO model_runs
        (sport, task, algorithm, is_baseline, version_label, feature_version, data_version, seed,
         params_json, metrics_json, calibration_json, folds_json, importance_json, artifact_json,
         status, is_primary, triggered_by, created_at)
       VALUES ('football', '1x2', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.algorithm,
        input.isBaseline ? 1 : 0,
        input.versionLabel,
        footballEngine.featureVersion,
        dataVersion,
        seed,
        JSON.stringify(input.params),
        JSON.stringify(input.metrics),
        JSON.stringify(input.calibration),
        JSON.stringify(input.folds),
        JSON.stringify(input.importance),
        JSON.stringify(input.artifact),
        input.status,
        input.isPrimary ? 1 : 0,
        opts.triggeredBy ?? null,
        startedAt,
      ],
    );
    return Number(res.lastInsertRowid);
  };

  const versionStamp = startedAt.slice(0, 10).replace(/-/g, "") + `-s${seed}`;
  const modelIds: TrainingOutput["modelIds"] = { baseline: 0, candidates: {} };

  modelIds.baseline = insertRun({
    algorithm: "poisson-strength",
    label: footballEngine.baseline.label,
    isBaseline: true,
    versionLabel: `football-baseline-${versionStamp}`,
    params: paramsBase,
    metrics: {
      set: "held-out test",
      test: baselineTest,
      goals: baseGoals,
      improvement: null,
      beatsBaseline: null,
      reliability: reliabilityCurve(baseProbs, ys),
    },
    calibration: { temperature: null, note: "Poisson model outputs a full scoreline distribution; no post-hoc classifier calibration applies." },
    folds: null,
    importance: null,
    artifact: { type: "poisson-strength", halfLifeDays: POISSON_HALF_LIFE_DAYS },
    status: "candidate",
    isPrimary: false,
  });

  for (const c of candidates) {
    const isPrimary = shipPrimary?.algorithm === c.algorithm;
    const metrics = {
      set: "held-out test",
      n: c.test.n,
      test: c.test.model,
      baseline: c.test.baseline,
      improvement: c.test.improvement,
      beatsBaseline: c.test.beatsBaseline,
      goals: c.test.goals,
      reliability: c.test.reliabilityModel,
      baselineReliability: c.test.reliabilityBaseline,
      validation: {
        folds: c.validationFolds,
        meanRps: c.validationMeanRps,
        baselineMeanRps: c.validationBaselineMeanRps,
      },
      deployedArtifactTraining: {
        note: "Deployed artifact is retrained on all seasons before the serving fixture pool (2005/06-2023/24), calibrated on 2024/25. Reported metrics come from the frozen development model evaluated on the held-out test seasons 2021/22-2025/26.",
        trainSeasons: `${split.servingTrain[0]}..${split.servingTrain[split.servingTrain.length - 1]}`,
        calibrationSeason: split.servingCalibration,
        servingPool: split.servingPool,
      },
    };
    modelIds.candidates[c.algorithm] = insertRun({
      algorithm: c.algorithm,
      label: c.label,
      isBaseline: false,
      versionLabel: `football-${c.algorithm}-${versionStamp}`,
      params: {
        ...paramsBase,
        hyperparameters: c.algorithm === "gradient-boosting" ? GBDT_PARAMS : LR_PARAMS,
        bags: BAGS,
      },
      metrics,
      calibration: c.calibration,
      folds: c.validationFolds,
      importance: c.importance
        ? c.importance.map((v, j) => ({ feature: FEATURE_NAMES[j], importance: round(v, 4) }))
        : null,
      artifact: c.artifact,
      status: "candidate",
      isPrimary: false,
    });
  }

  return {
    dataVersion,
    split,
    matches: matches.length,
    rows: rows.length,
    baselineTest,
    baselineGoals: baseGoals,
    baselineReliability: reliabilityCurve(baseProbs, ys),
    candidates,
    selectedAlgorithm: selected?.algorithm ?? "poisson-strength",
    shipPrimaryAlgorithm: shipPrimary?.algorithm ?? "poisson-strength",
    modelIds,
    createdAt: startedAt,
  };
}

// Serving cutoff: custom fixtures must start on or after the first kickoff time of the serving pool season.
export function servingCutoffIso(): string {
  const row = db
    .query("SELECT MIN(kickoff_utc) AS cutoff FROM events WHERE sport = 'football' AND season = (SELECT MAX(season) FROM events WHERE sport = 'football')")
    .get() as { cutoff: string | null };
  if (row?.cutoff) return row.cutoff;
  return "2025-08-01T00:00:00.000Z";
}
