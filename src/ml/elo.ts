// Elo rating table with home advantage, margin-of-victory weighting and season regression.
// Ratings are computed chronologically, so each historical prediction uses only prior information.

export interface EloConfig {
  k: number;
  homeAdvantage: number;
  seasonRegression: number; // fraction pulled toward 1500 at a season boundary
  movWeight: number; // margin-of-victory weight per extra goal (capped)
}

export const DEFAULT_ELO_CONFIG: EloConfig = {
  k: 20,
  homeAdvantage: 60,
  seasonRegression: 0.25,
  movWeight: 0.15,
};

export interface EloEntry {
  rating: number;
  games: number;
}

export class EloTable {
  private map = new Map<string, EloEntry>();
  constructor(public cfg: EloConfig = DEFAULT_ELO_CONFIG) {}

  entry(team: string): EloEntry {
    let e = this.map.get(team);
    if (!e) {
      e = { rating: 1500, games: 0 };
      this.map.set(team, e);
    }
    return e;
  }

  rating(team: string): number {
    return this.map.get(team)?.rating ?? 1500;
  }

  games(team: string): number {
    return this.map.get(team)?.games ?? 0;
  }

  expectedHome(home: string, away: string): number {
    const diff = this.rating(home) + this.cfg.homeAdvantage - this.rating(away);
    return 1 / (1 + 10 ** (-diff / 400));
  }

  regressAll(): void {
    for (const e of this.map.values()) {
      e.rating = 1500 + (e.rating - 1500) * (1 - this.cfg.seasonRegression);
    }
  }

  update(home: string, away: string, homeGoals: number, awayGoals: number): void {
    const eh = this.entry(home);
    const ea = this.entry(away);
    const expected = 1 / (1 + 10 ** (-(eh.rating + this.cfg.homeAdvantage - ea.rating) / 400));
    const score = homeGoals > awayGoals ? 1 : homeGoals === awayGoals ? 0.5 : 0;
    const gd = Math.abs(homeGoals - awayGoals);
    const mov = 1 + this.cfg.movWeight * Math.min(Math.max(gd - 1, 0), 3);
    const change = this.cfg.k * mov * (score - expected);
    eh.rating += change;
    ea.rating -= change;
    eh.games += 1;
    ea.games += 1;
  }

  snapshot(): Record<string, EloEntry> {
    const out: Record<string, EloEntry> = {};
    for (const [k, v] of this.map) out[k] = { rating: v.rating, games: v.games };
    return out;
  }
}
