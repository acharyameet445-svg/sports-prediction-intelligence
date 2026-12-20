import { describe, expect, test } from "bun:test";
import { DEFAULT_ELO_CONFIG, EloTable } from "../src/ml/elo.ts";
import { fitPoisson, scoreDistribution, expectedGoals, poissonPmf } from "../src/ml/poisson.ts";
import { buildFeatureRows, FootballState, FEATURE_NAMES } from "../src/engines/football/state.ts";
import { fitTemperature, applyTemperature } from "../src/ml/calibration.ts";
import { softmax } from "../src/ml/logistic.ts";

describe("Elo", () => {
  test("winner gains and loser loses the same amount", () => {
    const elo = new EloTable({ ...DEFAULT_ELO_CONFIG, movWeight: 0 });
    elo.update("A", "B", 2, 0);
    const change = elo.rating("A") - 1500;
    expect(change).toBeGreaterThan(0);
    expect(elo.rating("B") - 1500).toBeCloseTo(-change, 10);
    expect(elo.games("A")).toBe(1);
  });

  test("season regression pulls ratings toward the mean", () => {
    const elo = new EloTable(DEFAULT_ELO_CONFIG);
    const e = elo.entry("A");
    e.rating = 1800;
    elo.regressAll();
    expect(e.rating).toBeCloseTo(1500 + 300 * 0.75, 10);
  });

  test("home advantage raises the expected home score", () => {
    const elo = new EloTable(DEFAULT_ELO_CONFIG);
    expect(elo.expectedHome("A", "B")).toBeGreaterThan(0.5);
  });
});

describe("Poisson team-strength model", () => {
  const matches = [
    { date: "2020-01-01T15:00:00.000Z", home: "Strong", away: "Weak", homeGoals: 4, awayGoals: 0 },
    { date: "2020-01-02T15:00:00.000Z", home: "Weak", away: "Strong", homeGoals: 0, awayGoals: 3 },
    { date: "2020-01-03T15:00:00.000Z", home: "Mid", away: "Weak", homeGoals: 2, awayGoals: 1 },
    { date: "2020-01-04T15:00:00.000Z", home: "Strong", away: "Mid", homeGoals: 2, awayGoals: 1 },
  ];

  test("stronger attack and weaker defence are learned", () => {
    const p = fitPoisson(matches, { refDate: "2020-02-01T00:00:00.000Z", iterations: 80, shrinkK: 0.5 });
    expect(p.attack.Strong).toBeGreaterThan(p.attack.Weak);
    expect(p.defence.Weak).toBeGreaterThan(p.defence.Strong);
    const { lambdaHome, lambdaAway } = expectedGoals(p, "Strong", "Weak");
    expect(lambdaHome).toBeGreaterThan(lambdaAway);
  });

  test("future matches are never used (temporal safeguard)", () => {
    const a = fitPoisson(matches, { refDate: "2020-01-03T00:00:00.000Z" });
    const withFuture = [
      ...matches,
      { date: "2020-01-05T15:00:00.000Z", home: "Weak", away: "Strong", homeGoals: 9, awayGoals: 0 },
    ];
    const b = fitPoisson(withFuture, { refDate: "2020-01-03T00:00:00.000Z" });
    expect(a.attack).toEqual(b.attack);
    expect(a.defence).toEqual(b.defence);
    expect(a.n).toBe(2);
    expect(b.n).toBe(2);
  });

  test("score distribution sums to one and agrees with lambdas", () => {
    const d = scoreDistribution(1.6, 1.1);
    expect(d.homeWin + d.draw + d.awayWin).toBeCloseTo(1, 9);
    expect(d.homeWin).toBeGreaterThan(d.awayWin);
    expect(d.over25).toBeGreaterThan(0);
    expect(d.btts).toBeGreaterThan(0);
    expect(d.topScores.length).toBe(6);
    expect(poissonPmf(0, 1.2)).toBeCloseTo(Math.exp(-1.2), 10);
  });
});

describe("temporal leakage protection in football features", () => {
  const base = [
    { date: "2021-08-01T15:00:00.000Z", home: "A", away: "B", homeGoals: 1, awayGoals: 0, season: "2021/22", homeSot: 5, awaySot: 2 },
    { date: "2021-08-08T15:00:00.000Z", home: "C", away: "A", homeGoals: 2, awayGoals: 2, season: "2021/22", homeSot: 4, awaySot: 4 },
    { date: "2021-08-15T15:00:00.000Z", home: "B", away: "C", homeGoals: 0, awayGoals: 1, season: "2021/22", homeSot: 1, awaySot: 3 },
  ];

  test("features for a match do not change when its result or later results change", () => {
    const rowsA = buildFeatureRows(base);
    const tampered = base.map((m) => ({ ...m, homeGoals: 9, awayGoals: 0, homeSot: 30, awaySot: 0 }));
    const rowsB = buildFeatureRows(tampered);
    // Row 0 has no prior matches, so its features must be identical before any result update.
    expect(rowsA[0].x).toEqual(rowsB[0].x);
    // Tampering only with the last match must not change the features of earlier matches.
    const futureTampered = base.map((m, i) => (i === 2 ? { ...m, homeGoals: 9, awayGoals: 0, homeSot: 30, awaySot: 0 } : m));
    const rowsC = buildFeatureRows(futureTampered);
    expect(rowsA[0].x).toEqual(rowsC[0].x);
    expect(rowsA[1].x).toEqual(rowsC[1].x);
    expect(rowsA[2].x).toEqual(rowsC[2].x);
    // Tampering with row 0 does change the later row that depends on it (sanity check).
    expect(rowsA[1].x).not.toEqual(rowsB[1].x);
  });

  test("as-of state excludes the fixture itself and later matches", () => {
    const kickoff = base[1].date;
    const st = FootballState.asOf(
      [
        ...base,
        { date: "2021-07-01T15:00:00.000Z", home: "A", away: "C", homeGoals: 5, awayGoals: 0, season: "2021/22" },
      ],
      kickoff,
    );
    const f = st.features("C", "A", kickoff);
    expect(f.samples).toEqual({ homeMatches: 1, awayMatches: 2 }); // C played the 2021-07-01 match and nothing else; A played two
    expect(f.vector.length).toBe(FEATURE_NAMES.length);
    expect(f.isUnknownTeam).toBe(false);
  });

  test("cold start: unknown team is flagged and low-data threshold works", () => {
    const st = new FootballState();
    expect(st.features("A", "B", "2021-08-01T12:00:00.000Z").isUnknownTeam).toBe(true);
    st.update(base[0]);
    const f = st.features("A", "C", "2021-08-05T12:00:00.000Z");
    expect(f.isUnknownTeam).toBe(true); // C has no matches
    const f2 = st.features("A", "B", "2021-08-05T12:00:00.000Z");
    expect(f2.isUnknownTeam).toBe(false);
    expect(f2.isLowData).toBe(true); // fewer than 5 matches
  });
});

describe("calibration", () => {
  test("temperature scaling reduces log loss of overconfident logits", () => {
    const logits = Array.from({ length: 200 }, (_, i) => (i % 3 === 0 ? [4, 0, -4] : i % 3 === 1 ? [0, 4, -4] : [-4, 0, 4]));
    // true labels are noisy: only 60% follow the top class
    const ys = logits.map((l, i) => (i % 10 < 6 ? l.indexOf(Math.max(...l)) : (l.indexOf(Math.max(...l)) + 1) % 3));
    const cal = fitTemperature(logits, ys);
    expect(cal.temperature).toBeGreaterThan(1);
    expect(cal.after.logLoss).toBeLessThanOrEqual(cal.before.logLoss);
    const p = applyTemperature(logits[0], cal.temperature);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
  });

  test("softmax is stable and normalised", () => {
    const p = softmax([1000, 1001, 999]);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
  });
});
