import { describe, expect, test } from "bun:test";
import {
  brierScore,
  ece,
  evaluateProbs,
  logLoss,
  outcomeIndex,
  pairedBootstrapDiffCI,
  rps,
} from "../src/ml/metrics.ts";

describe("metrics", () => {
  test("outcomeIndex maps 1X2 correctly", () => {
    expect(outcomeIndex(2, 1)).toBe(0);
    expect(outcomeIndex(1, 1)).toBe(1);
    expect(outcomeIndex(0, 3)).toBe(2);
  });

  test("log loss and brier are lower for better forecasts", () => {
    const good = [0.7, 0.2, 0.1];
    const bad = [0.1, 0.2, 0.7];
    expect(logLoss(good, 0)).toBeLessThan(logLoss(bad, 0));
    expect(brierScore(good, 0)).toBeLessThan(brierScore(bad, 0));
    expect(logLoss([1, 0, 0], 0)).toBeCloseTo(0, 10);
    expect(logLoss([0, 1, 0], 0)).toBeGreaterThan(10);
  });

  test("rps rewards confidence in the ordered outcome", () => {
    // Ordered: home (0) > draw (1) > away (2). A confident home prediction scores better than a confident away one when home wins.
    expect(rps([0.8, 0.15, 0.05], 0)).toBeLessThan(rps([0.05, 0.15, 0.8], 0));
    expect(rps([1, 0, 0], 0)).toBe(0);
    expect(rps([0, 0, 1], 0)).toBe(1);
    // Uniform forecast
    expect(rps([1 / 3, 1 / 3, 1 / 3], 1)).toBeCloseTo(1 / 9, 4);
  });

  test("ece is zero for perfectly calibrated bins", () => {
    const preds = Array.from({ length: 100 }, () => [0.7, 0.2, 0.1]);
    const ys = Array.from({ length: 100 }, (_, i) => (i < 70 ? 0 : 2));
    expect(ece(preds, ys)).toBeCloseTo(0, 5);
  });

  test("evaluateProbs reports sample size and averages", () => {
    const ev = evaluateProbs([[0.5, 0.3, 0.2], [0.2, 0.3, 0.5]], [0, 2]);
    expect(ev.n).toBe(2);
    expect(ev.accuracy).toBe(1);
    expect(ev.rps).toBeGreaterThan(0);
  });

  test("paired bootstrap detects a clear improvement", () => {
    const noise = (i: number) => [0, 0.0004, -0.0003, 0.0002][i % 4];
    const baseline = Array.from({ length: 300 }, (_, i) => 0.2 + (i % 5) * 0.001 + noise(i));
    const model = Array.from({ length: 300 }, (_, i) => 0.15 + (i % 5) * 0.001 - noise(i));
    const r = pairedBootstrapDiffCI(baseline, model);
    expect(r.diff).toBeGreaterThan(0.04);
    expect(r.lo).toBeGreaterThan(0);
    expect(r.hi).toBeGreaterThan(r.lo);
  });
});
