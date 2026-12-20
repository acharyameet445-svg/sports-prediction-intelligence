// Probability calibration by temperature scaling (single parameter on logits).
// Fitted on validation data that is separate from training and test data.
import { ece, logLoss } from "./metrics.ts";
import { softmax } from "./logistic.ts";

export interface CalibrationResult {
  temperature: number;
  before: { logLoss: number; ece: number };
  after: { logLoss: number; ece: number };
  n: number;
}

export function fitTemperature(logits: number[][], y: number[]): CalibrationResult {
  const n = logits.length;
  const beforePreds = logits.map((l) => softmax(l));
  const before = {
    logLoss: beforePreds.reduce((s, p, i) => s + logLoss(p, y[i]), 0) / Math.max(1, n),
    ece: ece(beforePreds, y),
  };
  let bestT = 1;
  let bestLL = Infinity;
  for (let t = 0.5; t <= 3.0001; t += 0.01) {
    let ll = 0;
    for (let i = 0; i < n; i++) ll += logLoss(softmax(logits[i].map((z) => z / t)), y[i]);
    ll /= Math.max(1, n);
    if (ll < bestLL) {
      bestLL = ll;
      bestT = t;
    }
  }
  const afterPreds = logits.map((l) => softmax(l.map((z) => z / bestT)));
  const after = {
    logLoss: afterPreds.reduce((s, p, i) => s + logLoss(p, y[i]), 0) / Math.max(1, n),
    ece: ece(afterPreds, y),
  };
  return { temperature: Math.round(bestT * 100) / 100, before, after, n };
}

export function applyTemperature(logits: number[], temperature: number): number[] {
  return softmax(logits.map((z) => z / temperature));
}
