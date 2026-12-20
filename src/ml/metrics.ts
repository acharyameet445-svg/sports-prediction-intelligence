// Evaluation metrics for probabilistic and count forecasts.
import { mean, quantile } from "../util.ts";

export type Probs = number[];

export function outcomeIndex(homeGoals: number, awayGoals: number): number {
  return homeGoals > awayGoals ? 0 : homeGoals === awayGoals ? 1 : 2;
}

export function outcomeLabel(y: number): string {
  return y === 0 ? "Home win" : y === 1 ? "Draw" : "Away win";
}

export function logLoss(p: Probs, y: number): number {
  return -Math.log(Math.max(1e-15, p[y] ?? 1e-15));
}

export function brierScore(p: Probs, y: number): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) s += (p[i] - (i === y ? 1 : 0)) ** 2;
  return s;
}

// Ranked Probability Score for ordered outcomes (home > draw > away is ordered as 0,1,2).
export function rps(p: Probs, y: number): number {
  const k = p.length;
  if (k < 2) return 0;
  let cp = 0;
  let co = 0;
  let s = 0;
  for (let i = 0; i < k - 1; i++) {
    cp += p[i];
    co += i === y ? 1 : 0;
    s += (cp - co) ** 2;
  }
  return s / (k - 1);
}

// Multiclass expected calibration error: bins the confidence of the top class.
export function ece(preds: Probs[], ys: number[], bins = 10): number {
  if (preds.length === 0) return 0;
  const conf: number[] = [];
  const correct: number[] = [];
  for (let i = 0; i < preds.length; i++) {
    let best = 0;
    for (let c = 1; c < preds[i].length; c++) if (preds[i][c] > preds[i][best]) best = c;
    conf.push(preds[i][best]);
    correct.push(best === ys[i] ? 1 : 0);
  }
  let total = 0;
  for (let b = 0; b < bins; b++) {
    const lo = b / bins;
    const hi = (b + 1) / bins;
    let n = 0;
    let cSum = 0;
    let aSum = 0;
    for (let i = 0; i < conf.length; i++) {
      const inBin = b === bins - 1 ? conf[i] >= lo && conf[i] <= hi : conf[i] >= lo && conf[i] < hi;
      if (inBin) {
        n++;
        cSum += conf[i];
        aSum += correct[i];
      }
    }
    if (n > 0) total += (n / conf.length) * Math.abs(aSum / n - cSum / n);
  }
  return total;
}

// Reliability curve data (10 bins) for charts.
export function reliabilityCurve(preds: Probs[], ys: number[], bins = 10) {
  const out: { bin: string; predicted: number; observed: number; n: number }[] = [];
  const groups: { sumP: number; sumY: number; n: number }[] = Array.from({ length: bins }, () => ({
    sumP: 0,
    sumY: 0,
    n: 0,
  }));
  for (let i = 0; i < preds.length; i++) {
    let best = 0;
    for (let c = 1; c < preds[i].length; c++) if (preds[i][c] > preds[i][best]) best = c;
    const p = preds[i][best];
    const idx = Math.min(bins - 1, Math.floor(p * bins));
    groups[idx].sumP += p;
    groups[idx].sumY += best === ys[i] ? 1 : 0;
    groups[idx].n += 1;
  }
  for (let b = 0; b < bins; b++) {
    const g = groups[b];
    if (g.n === 0) continue;
    out.push({
      bin: `${Math.round((b / bins) * 100)}-${Math.round(((b + 1) / bins) * 100)}%`,
      predicted: g.sumP / g.n,
      observed: g.sumY / g.n,
      n: g.n,
    });
  }
  return out;
}

export interface EvalSummary {
  n: number;
  logLoss: number;
  brier: number;
  rps: number;
  accuracy: number;
  ece: number;
}

export function evaluateProbs(preds: Probs[], ys: number[]): EvalSummary {
  const n = preds.length;
  if (n === 0) return { n: 0, logLoss: 0, brier: 0, rps: 0, accuracy: 0, ece: 0 };
  let ll = 0;
  let br = 0;
  let rp = 0;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    ll += logLoss(preds[i], ys[i]);
    br += brierScore(preds[i], ys[i]);
    rp += rps(preds[i], ys[i]);
    let best = 0;
    for (let c = 1; c < preds[i].length; c++) if (preds[i][c] > preds[i][best]) best = c;
    if (best === ys[i]) acc++;
  }
  return {
    n,
    logLoss: ll / n,
    brier: br / n,
    rps: rp / n,
    accuracy: acc / n,
    ece: ece(preds, ys),
  };
}

// Per-match loss series, used for paired bootstrap comparisons.
export function lossSeries(preds: Probs[], ys: number[], metric: "rps" | "logLoss" | "brier"): number[] {
  return preds.map((p, i) =>
    metric === "rps" ? rps(p, ys[i]) : metric === "brier" ? brierScore(p, ys[i]) : logLoss(p, ys[i]),
  );
}

export function bootstrapMeanCI(values: number[], B = 1000, seed = 12345): [number, number] {
  if (values.length === 0) return [0, 0];
  const rng = (() => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  })();
  const means: number[] = [];
  const n = values.length;
  for (let b = 0; b < B; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += values[Math.floor(rng() * n)];
    means.push(s / n);
  }
  means.sort((x, y) => x - y);
  return [quantile(means, 0.025), quantile(means, 0.975)];
}

// Paired bootstrap: mean(a - b) with 95% CI. Positive = a is larger than b.
export function pairedBootstrapDiffCI(a: number[], b: number[], B = 1000, seed = 4242): { diff: number; lo: number; hi: number } {
  const n = Math.min(a.length, b.length);
  if (n === 0) return { diff: 0, lo: 0, hi: 0 };
  const diffs: number[] = [];
  for (let i = 0; i < n; i++) diffs.push(a[i] - b[i]);
  const [lo, hi] = bootstrapMeanCI(diffs, B, seed);
  return { diff: mean(diffs), lo, hi };
}

export function mae(pred: number[], actual: number[]): number {
  let s = 0;
  for (let i = 0; i < pred.length; i++) s += Math.abs(pred[i] - actual[i]);
  return actual.length ? s / actual.length : 0;
}

export function rmse(pred: number[], actual: number[]): number {
  let s = 0;
  for (let i = 0; i < pred.length; i++) s += (pred[i] - actual[i]) ** 2;
  return actual.length ? Math.sqrt(s / actual.length) : 0;
}

// Poisson deviance for count forecasts (mean per match).
export function poissonDeviance(pred: number[], actual: number[]): number {
  let s = 0;
  for (let i = 0; i < pred.length; i++) {
    const y = actual[i];
    const mu = Math.max(1e-9, pred[i]);
    s += 2 * (y === 0 ? mu : y * Math.log(y / mu) - (y - mu));
  }
  return actual.length ? s / actual.length : 0;
}
