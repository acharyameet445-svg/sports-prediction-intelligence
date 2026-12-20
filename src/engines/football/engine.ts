// Football engine plug-in. Declares the engine contract (schema, features, candidates,
// baseline, evaluation, cold-start rules, settlement rules) used by the orchestrator.
import {
  FEATURE_LABELS,
  FEATURE_NAMES,
  FEATURE_VERSION,
  FootballMatch,
  FootballState,
  buildFeatureRows,
} from "./state.ts";

export type FootballEngineMatch = FootballMatch;
export { FEATURE_NAMES, FEATURE_LABELS, FEATURE_VERSION, FootballState, buildFeatureRows };
export type { FootballMatch, FeatureRow } from "./state.ts";

export interface EngineDescriptor {
  id: string;
  name: string;
  phase: "mvp" | "p2" | "later";
  sport: string;
  predictionTypes: { id: string; label: string; primaryMetric: string }[];
  baseline: { id: string; label: string; description: string };
  candidates: { id: string; label: string }[];
  featureVersion: string;
  featureNames: string[];
  coldStartRules: string[];
  settlementRules: string[];
  minimumDataRule: string;
  limitations: string[];
}

export const footballEngine: EngineDescriptor = {
  id: "football",
  name: "Football AI",
  phase: "mvp",
  sport: "football",
  predictionTypes: [
    { id: "1x2", label: "Match result (home win / draw / away win)", primaryMetric: "Ranked Probability Score (RPS)" },
  ],
  baseline: {
    id: "poisson-strength",
    label: "Poisson team-strength (time-weighted, home advantage)",
    description:
      "Attack and defence strengths fitted by time-weighted maximum likelihood with home advantage, producing a full scoreline distribution.",
  },
  candidates: [
    { id: "logistic-regression", label: "Multinomial logistic regression" },
    { id: "gradient-boosting", label: "Gradient boosted decision trees (histogram, bagged)" },
  ],
  featureVersion: FEATURE_VERSION,
  featureNames: FEATURE_NAMES,
  coldStartRules: [
    "New team with fewer than 5 prior matches: predictions use league-average priors and are labelled low-confidence.",
    "Team with zero prior matches: prediction is refused with a clear message (insufficient data).",
    "Ratings regress 25% toward the mean at every season boundary.",
    "Recent form is shrunk toward league-average priors (pseudo-count 3 matches; venue form pseudo-count 5 matches).",
  ],
  settlementRules: [
    "Finished matches are settled on the 90-minute result (home win / draw / away win).",
    "Postponed, cancelled or abandoned matches are excluded from evaluation.",
    "Predictions are immutable; actual results are stored separately in prediction_evaluations.",
  ],
  minimumDataRule: "At least 1 prior match for each team (5+ recommended); below 5 the prediction is labelled low-confidence.",
  limitations: [
    "No lineup, injury, suspension or weather data is used in the MVP.",
    "Venue and shots features are derived from results only; no shot-quality (xG) data is included.",
    "Calibration is fitted on a single held-out season; small calibration samples may limit accuracy.",
  ],
};

// Planned engines are listed for the UI (marked as planned, without fake content).
export const plannedEngines = [
  { id: "cricket", name: "Cricket AI", phase: "p2", note: "Planned after MVP validation. T20 pre-match winner and first-innings score first." },
  { id: "basketball", name: "Basketball AI", phase: "later", note: "Planned later." },
  { id: "tennis", name: "Tennis AI", phase: "later", note: "Planned later." },
  { id: "esports", name: "Esports AI", phase: "later", note: "Planned later." },
];
