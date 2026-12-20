# Model Card — Football 1X2 (MVP)

## Task

Pre-match prediction of the 90-minute result (home win / draw / away win) for English Premier League fixtures, with a supplementary goals forecast.

## Data

* Open dataset: football-data.co.uk via `github.com/datasets/football-datasets`, PDDL-1.0.
* 7,980 matches, seasons 2005/06–2025/26; fields: date, home/away team, full-time goals, shots, shots on target.
* Data version is stored on every model run (hash of match contents).
* No lineup, injury, suspension, weather or xG data.

## Features (`football-features-v1`, 13 features)

| Feature | Definition (as of kickoff, strictly prior matches only) |
| --- | --- |
| `elo_home`, `elo_away` | Chronological Elo (K=20, home advantage 60, MOV weight 0.15, 25% season regression toward 1500) |
| `elo_diff_with_home_advantage` | `elo_home + 60 - elo_away` |
| `home_form5_ppg`, `away_form5_ppg` | Points per game over last 5 matches, shrunk with 3 pseudo-matches at 1.0 |
| `home_goal_diff5`, `away_goal_diff5` | Mean goal difference over last 5, shrunk with 3 pseudo-matches at 0 |
| `home_venue_ppg`, `away_venue_ppg` | Venue-specific PPG, shrunk with 5 pseudo-matches at 1.45 (home) / 1.10 (away) |
| `home_rest_days`, `away_rest_days` | Days since previous match (1–14, default 7) |
| `home_sot_diff5`, `away_sot_diff5` | Mean shots-on-target difference over last 5, shrunk with 3 pseudo-matches at 0 |

## Baseline

Time-weighted Poisson team-strength model: attack and defence ratings + home/away mean goals, fitted by alternating weighted maximum likelihood (exponential decay, half-life 270 days, 4-match shrinkage), using only matches before the reference time. Output: scoreline probability matrix (0–10 goals each side) → home/draw/away, expected goals, over 2.5, BTTS, most likely scores, total-goals distribution.

## Candidates

| Candidate | Settings | Ensemble / calibration |
| --- | --- | --- |
| Multinomial logistic regression | Adam, 300 epochs, lr 0.05, L2 0.001, batch 256, standardised features | 3 bootstrap bags, logit average, temperature scaling |
| Histogram gradient boosting | 90 trees, depth 3, lr 0.07, min leaf 30, λ=3, 32 bins, subsample 0.8 | 3 bootstrap bags, logit average, temperature scaling |

## Validation protocol

* Development: 2005/06–2020/21. Calibration season: 2020/21.
* Walk-forward folds: 2018/19 and 2019/20 (train on earlier seasons; calibrate on the season before the fold; validate on the fold).
* Held-out test: 2021/22–2025/26 (1,900 matches), evaluated once per model family.
* Primary metric: RPS (lower is better). Secondary: log loss, Brier, ECE, accuracy.
* Selection: lowest mean validation RPS. Shipping: only if test RPS improvement (baseline − model) has a paired bootstrap 95% CI with lower bound > 0. Otherwise the baseline ships.
* Deployed artifact: same algorithm, retrained on 2005/06–2023/24, calibrated on 2024/25; serving pool is 2025/26 + future fixtures.

## Results (seed 42, held-out test n = 1,900)

| Model | RPS | Log loss | Brier | ECE | Accuracy (secondary) |
| --- | --- | --- | --- | --- | --- |
| Poisson baseline | 0.2169 | 1.0249 | 0.6143 | 0.0354 | 47.8% |
| Logistic regression (primary) | 0.2029 | 0.9866 | 0.5878 | 0.0495 | — |
| Gradient boosting | 0.2046 | 0.9948 | 0.5924 | 0.0415 | — |

RPS improvement (baseline − model): logistic +0.0140 [0.0100, 0.0179]; GBDT +0.0123 [0.0085, 0.0161].
Validation mean RPS: logistic 0.1955 vs baseline 0.1967; GBDT 0.1992 vs baseline 0.1967.
Calibration (logistic, calibration season): T = 1.2, ECE 5.88% → 3.73%, log loss 1.0005 → 0.9970.
Goals component (test): total-goals MAE 1.326, RMSE 1.674, Poisson deviance 1.192.

Exact values are in `model_runs.metrics_json` in the database and on the Model Intelligence page. Accuracy is a secondary statistic: the platform headlines calibration, log loss and Brier vs baseline with sample size.

## Uncertainty

* Candidate models: range across 3 bagged ensemble members + standard deviation of the home-win probability across members. Labelled as model disagreement, not a guarantee.
* Baseline: scoreline distribution is shown; parameter uncertainty is not estimated and the UI says so.

## Cold start and refusal

* Team with zero prior matches → prediction refused.
* Team with 1–4 prior matches → allowed with a low-data warning; league-average priors used.
* Sample sizes (prior matches per team) are stored on every prediction.

## Explanation

* Candidate models: occlusion — each feature is replaced with the training mean and the change in the top outcome's probability is reported as the effect (top 6 features by absolute effect).
* Baseline: Elo difference, attack/defence strengths and home advantage.
* Caveat shown everywhere: explanations describe how the model used its inputs, not real-world causes.

## Limitations and risks

* Single league; 7,980 matches is small for high-variance models.
* No lineup, injury, weather or xG data; model can miss sudden team changes.
* Calibration temperature fitted on one season.
* Historical test performance does not guarantee future performance; no automated drift alerts yet (manual review in P2).
* Serving-pool fixtures are retrospective out-of-sample predictions (actual results are in the open dataset). Prospective custom fixtures are supported for future dates.

## Ethical / legal boundaries

Statistical analysis only. No odds, no stake advice, no betting links. Age gate 18+. Disclaimers on every output and report.
