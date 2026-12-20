# AI Sports & Gaming Prediction Intelligence Platform

## Project Report — MVP (Football AI Engine)

*As of 2026-12-20 · Freebuff*

---

## Abstract

This report describes the design, implementation, validation and testing of a minimum viable product (MVP) for an AI sports prediction platform. The MVP has one sport engine: English Premier League football, pre-match 1X2 (home win, draw, away win). It uses open historical data (21 seasons, 7,980 matches) and a strict, time-aware validation protocol. Three models were built: a Poisson team-strength baseline, a multinomial logistic regression candidate and a gradient boosting candidate. On 1,900 held-out matches, the logistic regression model reached an RPS of 0.2029, against 0.2169 for the baseline. The improvement is +0.0140 with a 95% bootstrap interval of [0.0100, 0.0179]. The platform shows probabilities with calibration, uncertainty, key factors, data freshness and limitations on every prediction. It does not show odds, tips or betting advice.

The web application includes user accounts and roles, immutable prediction tracking, model intelligence pages, dataset uploads, PDF/CSV reports and an admin area. The final browser check clicked every tab. All scripts loaded and no console errors appeared.

---

## 1. Introduction

Sports prediction products often show confident numbers without proof. They rarely report how often they are right in a fair way, and they often hide their errors. This project takes the opposite approach. It builds a working platform where every probability is backed by out-of-sample validation, a named baseline, a sample size and a stated level of uncertainty.

**Problem statement.** Can a small, self-contained platform produce honest pre-match football probabilities and explain them well, while meeting basic needs for security, compliance and usability?

**Goal.** Build the MVP defined in the project specification v2.0: one sport engine, real open data, validated models, and a usable web application.

## 2. Objectives and scope

The MVP was built against the project specification v2.0. The scope was fixed on purpose to keep the work honest and testable.

| In scope (MVP) | Out of scope (planned for later) |
| --- | --- |
| One sport engine: football, pre-match 1X2 | Cricket T20, basketball, tennis, esports |
| Open historical data + private CSV/Excel/JSON uploads | Live match feed, paid data APIs |
| Baseline + two candidate models, calibration, walk-forward validation | Deep learning, in-play prediction |
| Auth, roles, age gate, audit log | Billing, notifications, mobile apps |
| Prediction history, Model Intelligence, PDF/CSV reports | Excel reports, AI analyst, what-if simulator |
| Legal pages, licence register, disclaimers | Multi-language support (i18n) |

Planned features are listed in the app as "planned" and show no fake content.

---

## 3. Background and method

**3.1 Outcome model.** A football match has three outcomes: home win (H), draw (D) and away win (A). A model outputs a probability for each outcome. The three values add up to 1.

**3.2 Baseline: time-weighted Poisson team strength.** Each team has an attack rating and a defence rating. A Poisson distribution turns expected goals into a full scoreline matrix (0–10 goals per side). Older matches get less weight (half-life 270 days). This baseline gives probabilities, expected goals, the total-goals distribution, over 2.5 goals, both teams to score and the most likely scorelines. It is simple, explainable and hard to beat without real signal.

**3.3 Candidate models.** Two models were tested:

1. **Multinomial logistic regression** (L2 = 0.001, 3 bootstrap bags).
2. **Histogram gradient boosted trees** (90 trees, depth 3, learning rate 0.07, min leaf 30, L2 = 3, 32 bins, subsample 0.8, 3 bootstrap bags).

Both use temperature scaling, fitted on a separate calibration season, and both output a range across the three bags as a measure of uncertainty.

**3.4 Metrics.** The primary metric is the **Ranked Probability Score (RPS)**, which respects the order H > D > A. Lower is better. Secondary metrics are log loss, Brier score and expected calibration error (ECE). Accuracy is reported as a secondary statistic only, because a 55% favourite can lose and that is not a model error.

**3.5 Validation protocol.** Every feature uses only matches that kicked off before the fixture (as-of time). Development seasons are 2005/06–2020/21. Walk-forward folds are 2018/19 and 2019/20. The held-out test seasons are 2021/22–2025/26 (1,900 matches) and were touched once per model family. Model selection uses validation RPS only. Promotion requires a test RPS improvement over the baseline whose paired bootstrap 95% interval excludes zero, plus admin approval. If no candidate beats the baseline, the baseline ships.

---

## 4. System architecture

The system is a modular monolith: one Bun HTTP server, clear module boundaries, and sport engines behind a common registry so more sports can be added later.

```text
Browser (vanilla JS single-page app, no build step)
        |  JSON API + session cookie
        v
src/server.ts  -- routes, role checks, rate limits, security headers
        |
        +-- engines/football/   state, features, cold-start rules, settlement
        +-- services/           training, models, predict, ingest, datasets,
        |                       reports, auth, audit
        +-- ml/                 metrics, Elo, Poisson, logistic, GBDT, calibration
        +-- db/                 SQLite (bun:sqlite) + versioned SQL migrations
```

| Layer | Technology | Why |
| --- | --- | --- |
| Runtime | Bun 1.4 + TypeScript | One tool runs server, tests and scripts; fast start |
| Database | SQLite (`bun:sqlite`) | Zero setup for an MVP; migrations can move to a server database later |
| Machine learning | Own TypeScript code (no native ML library) | Reproducible, small install, no unsafe model files (no pickle) |
| Frontend | Vanilla JS single-page app, five scripts | No build step; fast to load |
| Reports | `pdf-lib`, CSV writer | Reports built on the server from stored records |
| Uploads | `xlsx` with formulas disabled | Reads Excel files safely |
| Packaging | Dockerfile + CI workflow | Repeatable setup |

The data flow for a prediction is: fixture selected -> features built from matches before kickoff -> baseline and active candidate model produce probabilities -> temperature calibration and ensemble range -> top key factors by occlusion -> the prediction is stored as an immutable record -> the page shows probabilities, goals forecast, factors, uncertainty, model vs baseline and provenance.

---

## 5. Data

| Item | Detail |
| --- | --- |
| Source | football-data.co.uk via the open mirror `github.com/datasets/football-datasets` |
| Licence | Public Domain Dedication and License v1.0 (PDDL-1.0) |
| Coverage | English Premier League, seasons 2005/06 to 2025/26 |
| Volume | 7,980 matches |
| Fields used | date, home team, away team, full-time goals, shots, shots on target |
| Live data | None. No paid API, keys or scraping |

The raw CSV files and the local database are not committed to git; a setup script downloads and ingests them. Every stored event keeps its provider, source URL, source timestamp, retrieval timestamp and licence reference. Team names are normalised through an explicit alias table.

**Private uploads.** Users can upload CSV, XLSX/XLS or JSON files (limits: 5 MB, 5,000 rows, 80 columns). The platform checks the schema, types, dates, duplicates, missing values and outliers, gives a data quality score from 0 to 100, and lets the user map columns to the platform schema. Uploaded rows stay private to the owner and never enter shared training data. Formulas are neutralised to block spreadsheet injection.

---

## 6. Model development

**Features (13, version `football-features-v1`).** Elo ratings for home and away teams plus the difference with home advantage; points per game and goal difference over the last 5 matches (shrunk toward priors); venue-specific points per game (shrunk); rest days; and recent shots-on-target difference. Every feature uses only matches that kicked off before the fixture. Leakage canary tests protect this rule.

**Selection and checks.** Model selection used validation RPS only, never training performance. Promotion required a held-out test improvement over the baseline with a 95% bootstrap interval that excludes zero. An admin then approved the model; when more than one admin exists, a two-person rule applies. The deployed artefact is the same algorithm retrained on 2005/06–2023/24 and calibrated on 2024/25, so predictions on 2025/26 fixtures are out-of-sample.

---

## 7. Results

**Held-out test results (seed 42, n = 1,900 matches):**

| Model | RPS ↓ | Log loss ↓ | Brier ↓ | ECE ↓ | RPS improvement vs baseline [95% CI] |
| --- | --- | --- | --- | --- | --- |
| Baseline: Poisson team strength | 0.2169 | 1.0249 | 0.6143 | 0.0354 | reference |
| **Logistic regression (shipped primary)** | **0.2029** | **0.9866** | **0.5878** | 0.0495 | **+0.0140 [0.0100, 0.0179]** |
| Gradient boosting | 0.2046 | 0.9948 | 0.5924 | 0.0415 | +0.0123 [0.0085, 0.0161] |

Both candidates beat the baseline with an interval that excludes zero. Logistic regression had the best RPS, so it became the primary model and gradient boosting stayed as a candidate.

**Other measured results:**

- Walk-forward validation folds: 2018/19 (380 matches) model RPS 0.1899 vs baseline 0.1919; 2019/20 (380 matches) model RPS 0.2010 vs baseline 0.2015. The logistic model was selected on validation RPS.
- Calibration (logistic, calibration season of 380 matches): temperature T = 1.2; ECE improved from 5.88% to 3.73%; log loss improved from 1.0005 to 0.9970.
- Goals component (held-out test): total-goals MAE 1.326, RMSE 1.674, Poisson deviance 1.192.
- Accuracy on the held-out test: 53.2% for the model vs 47.8% for the baseline (secondary statistic only).

**Reading the result honestly.** An RPS gain of 0.0140 is real but modest. It means the model is better ranked than the simple baseline over 1,900 matches, not that any single prediction is safe. A 55% favourite still loses often. The application therefore shows calibration, log loss and Brier alongside the sample size, and it states that a single match is one observation, not proof of performance.

---

## 8. Application walkthrough (screenshots)

All screenshots below were taken from the running application at `http://127.0.0.1:3000` on 20 December 2026, signed in as the admin user. They show real stored data from the local database.

### 8.1 Overview

The landing page shows the product statement, the active model and its held-out test numbers, data freshness, providers, licences, top Elo ratings and the list of engines. Planned engines (cricket, basketball, tennis, esports) are marked as planned and show no predictions.

![Figure 1: Overview page with live model metrics and data freshness](screenshots/fig-01-overview.png)

*Figure 1. Overview page: active model (logistic regression, RPS 0.2029, improvement +0.0140), data freshness, provider status, licence and Elo ratings.*

### 8.2 Football AI: fixtures and custom fixture

The Football AI page lists the 380 fixtures in the serving pool (season 2025/26) with team search and paging. A custom fixture form allows a match on or after the training cutoff, with optional actual-result fields for settlement.

![Figure 2: Football AI fixtures list and custom fixture form](screenshots/fig-02-football.png)

*Figure 2. Football AI: serving-pool fixtures and the custom fixture form.*

### 8.3 Prediction result

After a prediction, the page shows the full record: outcome probabilities with baseline comparison, goals forecast, key factors with direction, uncertainty range across ensemble members, model vs baseline metrics with confidence interval, data freshness and provenance, and actual-result evaluation.

![Figure 3: Prediction detail with probabilities, key factors, uncertainty and validation](screenshots/fig-03-prediction.png)

*Figure 3. Prediction History with a stored prediction open. For Brighton vs Man United the model gives Home win 43.1%, Draw 24.3%, Away win 32.6% (baseline 43.1% / 24.7% / 32.2%). The actual result was 0–3, so the away win is settled with RPS 0.3201 vs baseline 0.3224.*

### 8.4 Model Intelligence

The Model Intelligence page shows the primary model card, the calibration curve on held-out data, the reliability table, calibration temperature, feature importance, walk-forward folds, baseline metrics and the full model registry with approval actions for admins.

![Figure 4: Model Intelligence page with calibration curve, folds and registry](screenshots/fig-04-model-intelligence.png)

*Figure 4. Model Intelligence: primary model, calibration curve, walk-forward validation folds, baseline and registry (gradient boosting candidate, logistic regression approved, Poisson baseline).*

### 8.5 Datasets

Users can upload CSV, Excel or JSON files. The list shows format, rows, columns, quality score and upload date.

![Figure 5: Datasets page with upload form and dataset list](screenshots/fig-05-datasets.png)

*Figure 5. Datasets: upload form and a private uploaded dataset (380 rows, 22 columns, quality 100/100).*

### 8.6 Reports

Reports are generated from stored prediction and model records. PDF and CSV formats are available for download.

![Figure 6: Reports page listing generated PDF and CSV files](screenshots/fig-06-reports.png)

*Figure 6. Reports: generated PDF and CSV reports for a stored prediction.*

### 8.7 Settings

Settings contains account details, display timezone, CSV export of the user's predictions, account deletion, age confirmation and legal links.

![Figure 7: Settings page with account, export, privacy and legal options](screenshots/fig-07-settings.png)

*Figure 7. Settings: account, timezone, data export, privacy controls and legal links.*

### 8.8 Admin

Admins manage user roles, view the licence register and provider freshness, run data ingestion and read the audit log of privileged actions.

![Figure 8: Admin page with users, licence register, providers and audit log](screenshots/fig-08-admin.png)

*Figure 8. Admin: users and roles, licence register, provider freshness and the audit log (logins, predictions, settlements, reports, dataset upload, model approvals).*

---

## 9. Testing and verification

| Check | Result |
| --- | --- |
| TypeScript type check (`tsc --noEmit`) | Pass, no errors |
| Automated tests (`bun test`) | 32 pass, 0 fail, in 3 files |
| Server start and HTTP routes | Server up on `127.0.0.1:3000`; pages and API returned 200 |
| Report downloads | CSV (3,586 bytes) and PDF (5,699 bytes) returned 200 |
| Browser click-through of all tabs | All five scripts loaded (200); no console errors; no failed requests |

**What the tests cover:** probability metrics (log loss, Brier, RPS, ECE, bootstrap CI), Elo ratings, Poisson fitting with a time safeguard, feature leakage canary tests, cold-start flags, calibration, password hashing and auth, dataset upload validation and formula neutralisation, training output, prediction immutability (database trigger), settlement, PDF/CSV report content and the two-person approval rule.

**Browser checks by Freebuff.** I opened the running app in a browser, clicked Overview, Football AI, Prediction History, Model Intelligence, Datasets, Reports, Settings and Admin, ran a new prediction, opened a stored record, opened every legal page, downloaded a report, toggled the theme, signed out and signed back in. The console stayed empty and every API call returned 200/201.

---

## 10. Security, privacy and responsible use

- **Passwords and sessions:** Argon2id password hashing, minimum password rules, session expiry and brute-force rate limits on login and registration. Sessions use an HttpOnly, SameSite=Lax cookie.
- **Roles:** six roles (user, analyst, data steward, ML engineer, admin, auditor) with checks on every privileged route. Privileged actions go to an audit log.
- **Headers:** a strict Content Security Policy (no inline scripts), frame denial, nosniff, referrer policy and no-store on API responses.
- **Uploads:** extension allow-list, size/row/column limits, formula neutralisation, Excel parsing with formulas disabled, and private-by-default storage.
- **Model safety:** model artefacts are JSON from this codebase; no pickle or untrusted model loading, and public model pages never expose artefacts.
- **Immutable predictions:** database triggers block UPDATE and DELETE on prediction records; actual results are stored separately. This keeps the performance history honest.
- **Responsible use:** an 18+ age gate, disclaimers on every prediction, report and footer, no odds, no tips, no stake suggestions and no betting links. Help resources are on the Responsible Use page. There is no live data feed: the UI states "Not connected. No live feed is used."

---

## 11. Limitations

1. **One league, one market.** Only English Premier League, pre-match 1X2. Other sports and markets are planned, not built.
2. **Small, narrow data.** 7,980 matches and only results, shots and shots on target. No lineups, injuries, suspensions, weather or expected goals (xG).
3. **Modest edge.** The model beats the baseline by 0.0140 RPS. This is a real but small gain, not a guarantee for any match.
4. **Calibration fit on one season.** Temperature is fitted on a single 380-match season.
5. **Retrospective serving pool.** The open dataset ends in May 2026, so 2025/26 pool predictions are out-of-sample but their results are already known. Future custom fixtures are supported.
6. **Single SQLite file.** Good for one machine and one process; use a server database for many users.
7. **Legal pages are templates.** A qualified lawyer must review them before a public or commercial launch.
8. **Not yet tested at scale.** The Docker image and CI workflow are written but not run in this environment; there is no email verification, multi-factor login, malware scan, TLS setup or external security test.

---

## 12. Future work

The project plan lists the next phases:

- **Phase 2:** a cricket T20 engine, Excel reports, a grounded AI analyst, a what-if simulator, scheduled ingestion, notifications, drift monitoring and batch predictions.
- **Later:** basketball, tennis and esports engines; live in-play prediction with a licensed feed; deep learning only if it beats the baseline and boosting; a public API, translations and mobile apps.

For a production launch, the first steps are: change default passwords, move to a server database, run the Docker build and CI, add TLS and external security testing, get legal review, and deploy to a hosted server.

---

## 13. Conclusion

The MVP meets its goal. It provides a working, tested football prediction platform with honest probabilities, clear validation against a named baseline, visible uncertainty, immutable tracking and full traceability from data source to report. The logistic regression model beats the Poisson baseline by 0.0140 RPS on 1,900 held-out matches with a 95% interval that excludes zero. All tabs load in the browser with no console errors, type checks pass and 32 tests pass.

The project is ready for demonstration, coursework review and internal use. Before a public launch, the legal templates, hosting, database and default credentials need work as listed in the limitations.

---

## References

1. Football data: football-data.co.uk, via open mirror `https://github.com/datasets/football-datasets` (PDDL-1.0).
2. Project repository: `https://github.com/acharyameet445-svg/sports-prediction-intelligence`.
3. Project documentation: `README.md`, `docs/model-card.md`, `docs/architecture.md`, `docs/decisions.md`, `docs/api.md`, `docs/runbook.md`, `docs/licence-register.md`.
4. Project specification: AI Sports & Gaming Prediction Intelligence Platform, Master Specification v2.0 (local document).
5. Supporting source files: `src/ml/metrics.ts`, `src/ml/elo.ts`, `src/ml/poisson.ts`, `src/services/training.ts`, `src/services/predict.ts`.

---

*Screenshots are stored in `docs/report/screenshots/`. The editable source of this report is `docs/report/Project-Report.md`.*
