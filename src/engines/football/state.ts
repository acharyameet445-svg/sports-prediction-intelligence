// Football engine: chronological feature state and as-of feature builder.
// Every feature for a match uses only matches that kicked off strictly before it.
import { EloTable, DEFAULT_ELO_CONFIG } from "../../ml/elo.ts";

export const FEATURE_VERSION = "football-features-v1";

export interface FootballMatch {
  id?: number;
  date: string; // kickoff UTC ISO
  home: string;
  away: string;
  homeGoals: number;
  awayGoals: number;
  homeShots?: number | null;
  awayShots?: number | null;
  homeSot?: number | null;
  awaySot?: number | null;
  season: string;
}

export const FEATURE_NAMES = [
  "elo_home",
  "elo_away",
  "elo_diff_with_home_advantage",
  "home_form5_ppg",
  "away_form5_ppg",
  "home_goal_diff5",
  "away_goal_diff5",
  "home_venue_ppg",
  "away_venue_ppg",
  "home_rest_days",
  "away_rest_days",
  "home_sot_diff5",
  "away_sot_diff5",
];

export const FEATURE_LABELS: Record<string, string> = {
  elo_home: "Home team Elo rating",
  elo_away: "Away team Elo rating",
  elo_diff_with_home_advantage: "Elo difference (home advantage included)",
  home_form5_ppg: "Home team points per game (last 5)",
  away_form5_ppg: "Away team points per game (last 5)",
  home_goal_diff5: "Home team goal difference per game (last 5)",
  away_goal_diff5: "Away team goal difference per game (last 5)",
  home_venue_ppg: "Home team points per game at home (shrunk)",
  away_venue_ppg: "Away team points per game away (shrunk)",
  home_rest_days: "Home team rest days",
  away_rest_days: "Away team rest days",
  home_sot_diff5: "Home team shots on target difference (last 5)",
  away_sot_diff5: "Away team shots on target difference (last 5)",
};

export interface TeamFeatures {
  ppg: number;
  gd: number;
  sotDiff: number;
  venuePpg: number;
  restDays: number;
  matches: number;
  elo: number;
}

export interface MatchFeatures {
  vector: number[];
  home: TeamFeatures;
  away: TeamFeatures;
  samples: { homeMatches: number; awayMatches: number };
  isLowData: boolean;
  isUnknownTeam: boolean;
}

const DAY = 86400_000;

interface FormEntry {
  pts: number;
  gf: number;
  ga: number;
  sotDiff: number;
}

export class FootballState {
  elo = new EloTable(DEFAULT_ELO_CONFIG);
  private recent = new Map<string, FormEntry[]>();
  private homePts = new Map<string, { pts: number; games: number }>();
  private awayPts = new Map<string, { pts: number; games: number }>();
  private lastDate = new Map<string, number>();
  private played = new Map<string, number>();
  private currentSeason: string | null = null;
  public matchesSeen = 0;

  teamFeatures(team: string, isHome: boolean, kickoffMs: number): TeamFeatures {
    const rec = this.recent.get(team) ?? [];
    const last5 = rec.slice(-5);
    const n5 = last5.length;
    let pts = 0;
    let gd = 0;
    let sot = 0;
    for (const r of last5) {
      pts += r.pts;
      gd += r.gf - r.ga;
      sot += r.sotDiff;
    }
    const ppg = (pts + 3 * 1.0) / (n5 + 3);
    const gdAvg = (gd + 3 * 0) / (n5 + 3);
    const sotAvg = (sot + 3 * 0) / (n5 + 3);
    const venue = isHome ? this.homePts.get(team) : this.awayPts.get(team);
    const prior = isHome ? 1.45 : 1.1;
    const venuePpg = ((venue?.pts ?? 0) + 5 * prior) / ((venue?.games ?? 0) + 5);
    const last = this.lastDate.get(team);
    const restDays = last ? Math.min(14, Math.max(1, (kickoffMs - last) / DAY)) : 7;
    return {
      ppg,
      gd: gdAvg,
      sotDiff: sotAvg,
      venuePpg,
      restDays,
      matches: this.played.get(team) ?? 0,
      elo: this.elo.rating(team),
    };
  }

  features(home: string, away: string, kickoffIso: string): MatchFeatures {
    const kickoffMs = new Date(kickoffIso).getTime();
    const h = this.teamFeatures(home, true, kickoffMs);
    const a = this.teamFeatures(away, false, kickoffMs);
    const eloDiff = h.elo + this.elo.cfg.homeAdvantage - a.elo;
    const vector = [
      h.elo,
      a.elo,
      eloDiff,
      h.ppg,
      a.ppg,
      h.gd,
      a.gd,
      h.venuePpg,
      a.venuePpg,
      h.restDays,
      a.restDays,
      h.sotDiff,
      a.sotDiff,
    ];
    const isUnknownTeam = h.matches === 0 || a.matches === 0;
    const isLowData = !isUnknownTeam && (h.matches < 5 || a.matches < 5);
    return {
      vector,
      home: h,
      away: a,
      samples: { homeMatches: h.matches, awayMatches: a.matches },
      isLowData,
      isUnknownTeam,
    };
  }

  update(m: FootballMatch): void {
    if (this.currentSeason !== null && m.season !== this.currentSeason) {
      this.elo.regressAll();
    }
    this.currentSeason = m.season;
    const kickoffMs = new Date(m.date).getTime();
    const hg = m.homeGoals;
    const ag = m.awayGoals;
    const homePtsGained = hg > ag ? 3 : hg === ag ? 1 : 0;
    const awayPtsGained = ag > hg ? 3 : hg === ag ? 1 : 0;
    const sotDiffHome = (m.homeSot ?? 0) - (m.awaySot ?? 0);
    const pushForm = (team: string, pts: number, gf: number, ga: number, sotDiff: number) => {
      const arr = this.recent.get(team) ?? [];
      arr.push({ pts, gf, ga, sotDiff });
      if (arr.length > 10) arr.shift();
      this.recent.set(team, arr);
    };
    pushForm(m.home, homePtsGained, hg, ag, sotDiffHome);
    pushForm(m.away, awayPtsGained, ag, hg, -sotDiffHome);

    const hp = this.homePts.get(m.home) ?? { pts: 0, games: 0 };
    hp.pts += homePtsGained;
    hp.games += 1;
    this.homePts.set(m.home, hp);
    const ap = this.awayPts.get(m.away) ?? { pts: 0, games: 0 };
    ap.pts += awayPtsGained;
    ap.games += 1;
    this.awayPts.set(m.away, ap);

    this.lastDate.set(m.home, kickoffMs);
    this.lastDate.set(m.away, kickoffMs);
    this.elo.update(m.home, m.away, hg, ag);
    this.played.set(m.home, (this.played.get(m.home) ?? 0) + 1);
    this.played.set(m.away, (this.played.get(m.away) ?? 0) + 1);
    this.matchesSeen += 1;
  }

  /** Build state from all matches strictly before the kickoff time. */
  static asOf(matches: FootballMatch[], kickoffIso: string): FootballState {
    const st = new FootballState();
    const cutoff = new Date(kickoffIso).getTime();
    for (const m of matches) {
      if (new Date(m.date).getTime() < cutoff) st.update(m);
    }
    return st;
  }
}

export interface FeatureRow {
  eventId?: number;
  date: string;
  season: string;
  home: string;
  away: string;
  homeGoals: number;
  awayGoals: number;
  y: number; // 0 home, 1 draw, 2 away
  x: number[];
  samples: { homeMatches: number; awayMatches: number };
  lowData: boolean;
}

export function buildFeatureRows(matches: FootballMatch[]): FeatureRow[] {
  const state = new FootballState();
  const rows: FeatureRow[] = [];
  for (const m of matches) {
    // Features use only matches seen so far (strictly before this kickoff).
    const f = state.features(m.home, m.away, m.date);
    const y = m.homeGoals > m.awayGoals ? 0 : m.homeGoals === m.awayGoals ? 1 : 2;
    rows.push({
      eventId: m.id,
      date: m.date,
      season: m.season,
      home: m.home,
      away: m.away,
      homeGoals: m.homeGoals,
      awayGoals: m.awayGoals,
      y,
      x: f.vector,
      samples: f.samples,
      lowData: f.isLowData,
    });
    state.update(m);
  }
  return rows;
}
