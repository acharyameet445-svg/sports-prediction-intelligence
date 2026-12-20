// Multinomial logistic regression (softmax) with L2 regularisation, trained with Adam.
import { makeRng } from "../util.ts";

export interface LogRegArtifact {
  mean: number[];
  std: number[];
  weights: number[][]; // [class][feature]
  bias: number[];
  K: number;
}

export function softmax(logits: number[]): number[] {
  const m = Math.max(...logits);
  const exps = logits.map((z) => Math.exp(z - m));
  const s = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / s);
}

export function logSoftmax(logits: number[]): number[] {
  const m = Math.max(...logits);
  let s = 0;
  for (const z of logits) s += Math.exp(z - m);
  return logits.map((z) => z - m - Math.log(s));
}

export function trainLogistic(
  X: number[][],
  y: number[],
  opts: { K?: number; epochs?: number; lr?: number; l2?: number; seed?: number } = {},
): LogRegArtifact {
  const n = X.length;
  const d = X[0]?.length ?? 0;
  const K = opts.K ?? 3;
  const epochs = opts.epochs ?? 400;
  const lr = opts.lr ?? 0.05;
  const l2 = opts.l2 ?? 0.001;
  const rng = makeRng(opts.seed ?? 1);

  // Standardise features
  const mean = new Array<number>(d).fill(0);
  const std = new Array<number>(d).fill(0);
  for (let i = 0; i < n; i++) for (let j = 0; j < d; j++) mean[j] += X[i][j];
  for (let j = 0; j < d; j++) mean[j] /= Math.max(1, n);
  for (let i = 0; i < n; i++) for (let j = 0; j < d; j++) std[j] += (X[i][j] - mean[j]) ** 2;
  for (let j = 0; j < d; j++) std[j] = Math.sqrt(std[j] / Math.max(1, n)) || 1;
  const Z = X.map((row) => row.map((v, j) => (v - mean[j]) / std[j]));

  const weights: number[][] = Array.from({ length: K }, () => new Array<number>(d).fill(0));
  const bias = new Array<number>(K).fill(0);
  const mW = Array.from({ length: K }, () => new Array<number>(d).fill(0));
  const vW = Array.from({ length: K }, () => new Array<number>(d).fill(0));
  const mB = new Array<number>(K).fill(0);
  const vB = new Array<number>(K).fill(0);
  const b1 = 0.9;
  const b2 = 0.999;
  const eps = 1e-8;
  const order = Array.from({ length: n }, (_, i) => i);

  for (let epoch = 1; epoch <= epochs; epoch++) {
    // Mini-batch SGD (batch 256) for speed
    for (let s = order.length - 1; s > 0; s--) {
      const j = Math.floor(rng() * (s + 1));
      [order[s], order[j]] = [order[j], order[s]];
    }
    const batch = 256;
    for (let start = 0; start < n; start += batch) {
      const end = Math.min(n, start + batch);
      const gW = Array.from({ length: K }, () => new Array<number>(d).fill(0));
      const gB = new Array<number>(K).fill(0);
      const m = end - start;
      for (let oi = start; oi < end; oi++) {
        const i = order[oi];
        const z = Z[i];
        const logits = new Array<number>(K).fill(0);
        for (let k = 0; k < K; k++) {
          let s0 = bias[k];
          const wk = weights[k];
          for (let j = 0; j < d; j++) s0 += wk[j] * z[j];
          logits[k] = s0;
        }
        const p = softmax(logits);
        for (let k = 0; k < K; k++) {
          const diff = p[k] - (y[i] === k ? 1 : 0);
          gB[k] += diff;
          const gw = gW[k];
          for (let j = 0; j < d; j++) gw[j] += diff * z[j];
        }
      }
      const bc1 = 1 - b1 ** epoch;
      const bc2 = 1 - b2 ** epoch;
      for (let k = 0; k < K; k++) {
        for (let j = 0; j < d; j++) {
          const g = gW[k][j] / m + l2 * weights[k][j];
          mW[k][j] = b1 * mW[k][j] + (1 - b1) * g;
          vW[k][j] = b2 * vW[k][j] + (1 - b2) * g * g;
          weights[k][j] -= (lr * (mW[k][j] / bc1)) / (Math.sqrt(vW[k][j] / bc2) + eps);
        }
        const g = gB[k] / m;
        mB[k] = b1 * mB[k] + (1 - b1) * g;
        vB[k] = b2 * vB[k] + (1 - b2) * g * g;
        bias[k] -= (lr * (mB[k] / bc1)) / (Math.sqrt(vB[k] / bc2) + eps);
      }
    }
  }
  return { mean, std, weights, bias, K };
}

export function logRegLogits(art: LogRegArtifact, x: number[]): number[] {
  const out = new Array<number>(art.K).fill(0);
  for (let k = 0; k < art.K; k++) {
    let s = art.bias[k];
    const wk = art.weights[k];
    for (let j = 0; j < x.length; j++) s += wk[j] * ((x[j] - art.mean[j]) / art.std[j]);
    out[k] = s;
  }
  return out;
}

export function logRegProba(art: LogRegArtifact, x: number[]): number[] {
  return softmax(logRegLogits(art, x));
}
