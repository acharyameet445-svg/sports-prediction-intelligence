// Time-weighted Poisson team-strength model (attack / defence ratings + home advantage).
// This is the football baseline: it produces a full scoreline distribution, so it gives
// 1X2 probabilities, expected goals, total-goals distribution and both-teams-to-score.

export interface PoissonMatch {
  date: string; // ISO
  home: string;
  away: string;
  homeGoals: number;
  awayGoals: number;
}

export interface PoissonOptions {
  refDate: string; // only matches strictly before this time are used
  halfLifeDays?: number;
  iterations?: number;
  shrinkK?: number;
}

export interface PoissonParams {
  muHome: number;
  muAway: number;
  attack: Record<string, number>;
  defence: Record<string, number>;
  refDate: string;
  xi: number;
  n: number;
  teams: Record<string, { matches: number; weightedMatches: number }>;
}

const DAY = 86400_000;

export function fitPoisson(matches: PoissonMatch[], opts: PoissonOptions): PoissonParams {
  const halfLifeDays = opts.halfLifeDays ?? 270;
  const xi = Math.LN2 / halfLifeDays;
  const iterations = opts.iterations ?? 40;
  const shrinkK = opts.shrinkK ?? 4;
  const refMs = new Date(opts.refDate).getTime();

  // Only strictly prior matches are used (temporal safeguard).
  const used = matches.filter((m) => new Date(m.date).getTime() < refMs);
  const weights: number[] = [];
  let wSum = 0;
  let whSum = 0;
  let waSum = 0;
  for (const m of used) {
    const days = (refMs - new Date(m.date).getTime()) / DAY;
    const w = Math.exp(-xi * days);
    weights.push(w);
    wSum += w;
    whSum += w * m.homeGoals;
    waSum += w * m.awayGoals;
  }
  const muHome = wSum > 0 ? whSum / wSum : 1.4;
  const muAway = wSum > 0 ? waSum / wSum : 1.1;

  const attack: Record<string, number> = {};
  const defence: Record<string, number> = {};
  const teams: Record<string, { matches: number; weightedMatches: number }> = {};
  for (const m of used) {
    for (const t of [m.home, m.away]) {
      if (!teams[t]) {
        teams[t] = { matches: 0, weightedMatches: 0 };
        attack[t] = 1;
        defence[t] = 1;
      }
    }
  }
  for (let i = 0; i < used.length; i++) {
    teams[used[i].home].matches += 1;
    teams[used[i].away].matches += 1;
    teams[used[i].home].weightedMatches += weights[i];
    teams[used[i].away].weightedMatches += weights[i];
  }

  for (let it = 0; it < iterations; it++) {
    const aNum: Record<string, number> = {};
    const aDen: Record<string, number> = {};
    const dNum: Record<string, number> = {};
    const dDen: Record<string, number> = {};
    for (const t of Object.keys(teams)) {
      aNum[t] = 0;
      aDen[t] = 0;
      dNum[t] = 0;
      dDen[t] = 0;
    }
    for (let i = 0; i < used.length; i++) {
      const m = used[i];
      const w = weights[i];
      // Home attack and away defence
      aNum[m.home] += w * m.homeGoals;
      aDen[m.home] += w * muHome * defence[m.away];
      dNum[m.away] += w * m.homeGoals;
      dDen[m.away] += w * muHome * attack[m.home];
      // Away attack and home defence
      aNum[m.away] += w * m.awayGoals;
      aDen[m.away] += w * muAway * defence[m.home];
      dNum[m.home] += w * m.awayGoals;
      dDen[m.home] += w * muAway * attack[m.away];
    }
    const shrink = (raw: number, weightedN: number): number => 1 + (raw - 1) * (weightedN / (weightedN + shrinkK));
    let aMean = 0;
    let dMean = 0;
    const names = Object.keys(teams);
    for (const t of names) {
      const rawA = aDen[t] > 0 ? aNum[t] / aDen[t] : 1;
      const rawD = dDen[t] > 0 ? dNum[t] / dDen[t] : 1;
      attack[t] = Math.max(0.2, shrink(rawA, teams[t].weightedMatches));
      defence[t] = Math.max(0.2, shrink(rawD, teams[t].weightedMatches));
      aMean += attack[t];
      dMean += defence[t];
    }
    aMean /= names.length || 1;
    dMean /= names.length || 1;
    for (const t of names) {
      attack[t] /= aMean;
      defence[t] /= dMean;
    }
  }

  return { muHome, muAway, attack, defence, refDate: opts.refDate, xi, n: used.length, teams };
}

export function expectedGoals(params: PoissonParams, home: string, away: string): { lambdaHome: number; lambdaAway: number } {
  const attH = params.attack[home] ?? 1;
  const defH = params.defence[home] ?? 1;
  const attA = params.attack[away] ?? 1;
  const defA = params.defence[away] ?? 1;
  return {
    lambdaHome: params.muHome * attH * defA,
    lambdaAway: params.muAway * attA * defH,
  };
}

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];

export function poissonPmf(k: number, lambda: number): number {
  if (k < 0 || !Number.isFinite(lambda) || lambda < 0) return 0;
  if (k >= FACT.length) return 0;
  return Math.exp(-lambda + k * Math.log(Math.max(lambda, 1e-12)) - Math.log(FACT[k]));
}

export interface ScoreDistribution {
  lambdaHome: number;
  lambdaAway: number;
  matrix: number[][]; // P(home goals i, away goals j)
  homeWin: number;
  draw: number;
  awayWin: number;
  over25: number;
  btts: number;
  totalGoals: number[]; // distribution 0..8+
  topScores: { home: number; away: number; probability: number }[];
}

export function scoreDistribution(lambdaHome: number, lambdaAway: number, maxGoals = 10): ScoreDistribution {
  const matrix: number[][] = [];
  let total = 0;
  for (let i = 0; i <= maxGoals; i++) {
    matrix.push([]);
    for (let j = 0; j <= maxGoals; j++) {
      const p = poissonPmf(i, lambdaHome) * poissonPmf(j, lambdaAway);
      matrix[i].push(p);
      total += p;
    }
  }
  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  let over25 = 0;
  let btts = 0;
  const totalGoals = new Array<number>(9).fill(0);
  const scores: { home: number; away: number; probability: number }[] = [];
  for (let i = 0; i <= maxGoals; i++) {
    for (let j = 0; j <= maxGoals; j++) {
      const p = matrix[i][j] / total;
      matrix[i][j] = p;
      if (i > j) homeWin += p;
      else if (i === j) draw += p;
      else awayWin += p;
      if (i + j >= 3) over25 += p;
      if (i >= 1 && j >= 1) btts += p;
      totalGoals[Math.min(i + j, 8)] += p;
      scores.push({ home: i, away: j, probability: p });
    }
  }
  scores.sort((a, b) => b.probability - a.probability);
  return {
    lambdaHome,
    lambdaAway,
    matrix,
    homeWin,
    draw,
    awayWin,
    over25,
    btts,
    totalGoals,
    topScores: scores.slice(0, 6),
  };
}
