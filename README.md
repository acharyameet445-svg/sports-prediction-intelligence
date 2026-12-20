# AI Sports & Gaming Prediction Intelligence Platform

**MVP: Football AI engine (pre-match 1X2)** — probability-based sports analysis with honest validation, explanation, uncertainty, immutable prediction tracking and reports.

> **Integrity note.** No prediction is guaranteed. The platform maximises validated predictive performance and communicates uncertainty honestly. It never claims certainty, never fabricates data and never presents fake metrics. It is **not** betting advice and shows no odds, tips or stake suggestions.

This repository implements the MVP defined in *AI Sports & Gaming Prediction Intelligence Platform — Master Specification v2.0*. Decisions, scope and phase status against the specification are recorded in [`docs/decisions.md`](docs/decisions.md).

---

## 1. What is in the MVP

| Area | Status |
| --- | --- |
| Sport engine | **Football (English Premier League)**, pre-match 1X2. Second engine (cricket T20) is P2. |
| Prediction outputs | Home win / draw / away win probabilities, expected goals, total-goals distribution, over 2.5, both teams to score, most likely scorelines |
| Data | Open historical dataset (21 seasons, 7,980 matches, results + shots) plus private CSV / Excel / JSON uploads with validation and quality scoring |
| Models | Baseline (time-weighted Poisson team-strength) + candidates (multinomial logistic regression, histogram gradient boosting), bagged with temperature calibration |
| Validation | Walk-forward validation folds, one held-out test period, RPS primary metric, paired bootstrap 95% CI on the improvement vs baseline |
| Users | Registration, login (argon2id + HttpOnly session cookie), roles (user, analyst, data steward, ML engineer, admin, auditor), age gate |
| UI | Overview, Football AI, Prediction History, Model Intelligence, Datasets, Reports, Settings, Admin, legal pages; light/dark; responsive |
| Explainability | Local occlusion-based key factors + caveat, GBDT gain importance, calibration curve, reliability tables |
| Reports | PDF and CSV per prediction + CSV export of prediction history (Excel reports are P2) |
| Tracking | Stored predictions are immutable (DB triggers), actual results stored separately, log loss / Brier / RPS vs baseline |
| Compliance | Age gate, disclaimers everywhere, Terms, Privacy, Responsible Use, Data & Licences, Method & Limitations, licence register |
| Not in MVP | Live data, AI analyst, what-if simulator, notifications, Excel reports, billing, i18n, other sports — listed as planned in the UI, never faked |

---

## 2. Quick start

**Requirements:** [Bun](https://bun.sh) 1.1+ (tested with Bun 1.4 on Windows). No Python or Node is needed. Network access is needed once to download the open dataset.

```bash
bun install
bun run setup        # downloads open data, runs migrations, ingests, creates admin, trains & approves models (~1 min)
bun run start        # http://127.0.0.1:3000
```

`bun run setup` runs `bun run fetch-data` and `bun run seed`. Set these environment variables (or copy `.env.example` to `.env`) before `setup`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address |
| `DB_PATH` | `data/app.db` | SQLite database file |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | `admin@example.com` / `ChangeMe!12345` | Initial admin account created by `seed` (**change these**) |
| `SEED_DEMO_USER` | `0` | Set to `1` to also create `demo@example.com` / `DemoUser!12345` |
| `SEED_TRAIN` | `1` | Set to `0` to skip training during seed |
| `UPLOAD_MAX_BYTES` | `5242880` | Upload size limit (5 MB) |
| `SESSION_TTL_HOURS` | `24` | Session lifetime |

Other scripts: `bun run dev` (watch mode), `bun run fetch-data`, `bun run seed --force-train`, `bun run train`, `bun run typecheck`, `bun test`.

**Demo flow:** open the site → confirm the age gate → create an account (or sign in as the admin) → **Football AI** → pick a 2025/26 fixture → **Predict** → view probabilities, goals forecast, factors, uncertainty, model vs baseline and data freshness → **Download PDF / CSV report** → **Prediction History** shows the settled score and log loss / Brier / RPS vs baseline → **Model Intelligence** shows calibration, feature importance, validation folds and (for admins) candidate approval and retraining.

---

## 3. Data

* **Source:** football-data.co.uk via the open mirror [`github.com/datasets/football-datasets`](https://github.com/datasets/football-datasets) (`datasets/premier-league/season-XXXX.csv`).
* **Licence:** Public Domain Dedication and License v1.0 (PDDL-1.0). Recorded in the in-app licence register (and [`docs/licence-register.md`](docs/licence-register.md)).
* **Coverage:** Premier League seasons 2005/06 to 2025/26, 7,980 matches, fields: date, teams, full-time goals, shots, shots on target.
* **Not committed:** raw CSVs are downloaded by `bun run fetch-data` into `data/raw/football/` (git-ignored). The database `data/app.db` is also git-ignored.
* **Provenance:** every event stores provider, source URL, source timestamp, retrieval timestamp and licence reference. The UI shows provider status, licence and freshness.
* **No live feed.** No paid API, keys or scraping are used.

**Entity resolution:** provider team names are normalised and mapped through an explicit alias table (`src/services/entities.ts`) to stable internal team IDs. Unknown names create a new team and are logged by ingestion.

**Uploads (CSV, XLSX/XLS, JSON):** file type/size/row/column checks, UTF-8 with Windows-1252 fallback, formula-injection neutralisation, duplicate/missing/invalid-date/impossible-value checks, quality score 0–100, column mapping to the platform schema, preview, versioning, delete. Uploaded rows are **private to the owner** and never mixed into shared training data. Limits: 5 MB, 5,000 rows, 80 columns.

---

## 4. Models and validation (real numbers from the seed run)

**Features (13, version `football-features-v1`):** Elo ratings (home, away, difference with home advantage), points per game and goal difference over the last 5 matches (shrunk toward priors), venue-specific points per game (shrunk), rest days, recent shots-on-target difference. Elo: K=20, home advantage 60, margin-of-victory weight 0.15, 25% regression toward 1500 at each season boundary. **Every feature uses only matches that kicked off before the fixture.**

**Baseline:** time-weighted Poisson team-strength model (attack/defence + home advantage, half-life 270 days, only prior matches). Produces a full scoreline distribution, so it is also the goals forecast component.

**Candidates:** (1) multinomial logistic regression, L2 = 0.001, 3 bootstrap bags; (2) histogram gradient boosted trees (90 trees, depth 3, lr 0.07, min leaf 30, λ = 3, 32 bins, subsample 0.8), 3 bootstrap bags. Both get temperature scaling fitted on a separate calibration season.

**Protocol:**
* Development seasons 2005/06–2020/21; calibration season 2020/21.
* Walk-forward validation folds: 2018/19 and 2019/20 (train on earlier seasons, calibrate on the season before, validate on the fold).
* Model selection uses **validation RPS only** — never training performance.
* Held-out test seasons 2021/22–2025/26 (1,900 matches) are touched once per model family.
* Promotion requires: validation selection **and** RPS improvement over the baseline with a paired bootstrap 95% CI that excludes zero; then admin approval.
* Deployed model: same algorithm/hyperparameters, retrained on 2005/06–2023/24 and calibrated on 2024/25. Serving pool: 2025/26 fixtures + future custom fixtures, so served predictions are out-of-sample.
* Seeds, library versions, feature version, data version, split and hyperparameters are stored on each model run.

**Held-out test results (seed 42, n = 1,900):**

| Model | RPS ↓ | Log loss ↓ | Brier ↓ | ECE ↓ | RPS improvement vs baseline [95% CI] |
| --- | --- | --- | --- | --- | --- |
| Baseline: Poisson team-strength | 0.2169 | 1.0249 | 0.6143 | 0.0354 | reference |
| **Logistic regression (shipped primary)** | **0.2029** | **0.9866** | **0.5878** | 0.0495 | **+0.0140 [0.0100, 0.0179]** |
| Gradient boosting | 0.2046 | 0.9948 | 0.5924 | 0.0415 | +0.0123 [0.0085, 0.0161] |

Goals component (held-out test, total goals): MAE 1.326, RMSE 1.674, Poisson deviance 1.192. Calibration (logistic): T = 1.2, ECE 5.88% → 3.73% on the calibration season. Accuracy (~48%) is shown only as a secondary statistic: performance is reported as calibration, log loss and Brier score against the baseline with sample size.

Numbers come from stored model records; they can change slightly if the dataset is refreshed. See [`docs/model-card.md`](docs/model-card.md). If no candidate beats the baseline, the baseline ships by design.

---

## 5. Architecture

Modular monolith: one Bun HTTP server, strict internal module boundaries, sport engines behind a common registry.

```
Browser (vanilla JS SPA, no build step)
        │  JSON API + session cookie
        ▼
src/server.ts  ── routes, RBAC, rate limits, security headers
        │
        ├── engines/registry.ts ── engines/football/ (state, features, cold-start, settlement rules)
        ├── services/orchestration:
        │     training.ts   walk-forward + held-out evaluation + artifacts
        │     models.ts     registry, approval workflow (two-person rule), fallback selection
        │     predict.ts    features → model → calibration/uncertainty → explanation → immutable record
        │     ingest.ts     provider adapter, CSV parsing, provenance, idempotent inserts
        │     datasets.ts   uploads, validation, quality score, mapping
        │     reports.ts    PDF (pdf-lib) + CSV generation from stored records
        │     auth.ts       argon2id, sessions, roles
        ├── ml/             metrics, elo, poisson, logistic, gbdt, calibration (no native ML deps)
        └── db/             bun:sqlite, versioned SQL migrations (up + down)
```

* **Runtime:** Bun 1.4, TypeScript, SQLite (`bun:sqlite`). Dependencies: `pdf-lib` (PDF), `xlsx` (Excel upload).
* **`src/config.ts`** holds env config and the shared disclaimer.
* **`public/`** holds the SPA (`index.html`, `app.js`, `styles.css`).
* **`scripts/`** holds `fetch-data.ts`, `seed.ts`, `train.ts`.
* **`tests/`** holds metrics, model/leakage and integration tests.

More detail: [`docs/architecture.md`](docs/architecture.md). Decisions and open spec items: [`docs/decisions.md`](docs/decisions.md). API reference: [`docs/api.md`](docs/api.md). Operations: [`docs/runbook.md`](docs/runbook.md).

### API summary

All endpoints are under `/api`. JSON in/out, session cookie `sid` (HttpOnly, SameSite=Lax), same-origin check on mutations, rate limits on auth/predict/upload/report/review. See [`docs/api.md`](docs/api.md) for the full table and sample `curl` calls.

| Area | Endpoints |
| --- | --- |
| Auth | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` |
| Public data | `GET /api/meta`, `GET /api/overview`, `GET /api/teams`, `GET /api/fixtures` |
| Predictions | `POST /api/predictions`, `GET /api/predictions`, `GET /api/predictions/:id`, `POST /api/predictions/:id/settle`, `GET /api/predictions/export.csv` |
| Models | `GET /api/models`, `GET /api/models/:id`, `GET /api/model-intelligence`, `POST /api/models/:id/review` (admin), `POST/GET /api/admin/train` |
| Reports | `POST /api/reports`, `GET /api/reports`, `GET /api/reports/:id/download` |
| Datasets | `POST /api/datasets`, `GET /api/datasets`, `GET/PATCH/DELETE /api/datasets/:id` |
| Admin | `GET /api/admin/audit`, `GET /api/admin/users`, `POST /api/admin/users/:id/role`, `POST /api/admin/ingest` |
| Settings | `PATCH /api/settings`, `DELETE /api/account` |

---

## 6. Security, privacy, responsible use

* Argon2id password hashing, minimum password rules, session expiry, brute-force rate limits on login/register.
* RBAC on every privileged route; audit log for security-relevant and privileged actions (login, prediction, settlement, report, dataset, model review, training, roles, ingestion, account deletion).
* Security headers (CSP without inline scripts, X-Frame-Options DENY, nosniff, Referrer-Policy, Permissions-Policy), no-store on API responses.
* Upload protections: extension allow-list, size/row/column limits, formula neutralisation, xlsx parsed with formulas disabled, HTML disabled; uploads stay private.
* Model artifacts are JSON produced by this codebase (no pickle/untrusted model loading). Public model details never expose artifacts.
* Predictions are immutable at database level (triggers block UPDATE/DELETE); actual results live in a separate table.
* Account deletion soft-deletes the login and erases uploaded dataset rows; immutable prediction records are retained for audit (documented in the Privacy Policy).
* Age gate (18+) before use; visible disclaimers on every prediction, report, page footer and legal pages; no odds, no tips, no betting links; help resources on the Responsible Use page.
* **Not done in the MVP:** email verification, MFA, malware scanning service, TLS termination, external penetration test, geo-restriction, automated drift alerts. These are listed as limitations / next steps.

---

## 7. Testing and checks

```bash
bun run typecheck   # tsc --noEmit
bun test            # metrics, model/leakage, integration (training + API services) tests
```

The tests cover: probability metrics (log loss, Brier, RPS, ECE, bootstrap CI), Elo, Poisson fitting with a temporal safeguard, as-of feature leakage canary tests, cold-start flags, calibration, auth/password hashing, dataset upload validation and formula neutralisation, training output, prediction immutability (DB trigger), settlement, reports (PDF magic bytes, CSV content, disclaimer), and the two-person approval rule. Integration tests need `data/raw/football/` (run `bun run fetch-data` first) and use a temporary SQLite database.

**Verified in this environment:** typecheck passes; 32 tests pass; server starts on `127.0.0.1:3000`; login, prediction, settlement, PDF/CSV reports and dataset upload were exercised through HTTP; pages were checked in the local browser.

---

## 8. Docker

```bash
docker build -t sports-prediction-intelligence .
docker run --rm -p 3000:3000 -v spi-data:/app/data sports-prediction-intelligence
```

The image runs `bun run fetch-data && bun run seed` if no database exists, then starts the server on `0.0.0.0:3000`. Override `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `PORT` as needed. Health probe: `GET /api/meta`.

---

## 9. Limitations and roadmap

**Limitations (also shown in the UI):** no lineup, injury, suspension, weather or xG data; one competition only; calibration fitted on one season; per-prediction uncertainty for the baseline is not estimated (the UI says so); no live data; predictions in the serving pool are retrospective out-of-sample predictions because the open dataset ends in May 2026; single-instance SQLite; legal documents are templates that need legal review before public/commercial launch.

**P2:** Cricket T20 engine, Excel reports, grounded tool-based AI Analyst, what-if simulator with support matrix, scheduled ingestion, notifications, model comparison dashboards, batch predictions, drift monitoring.
**LATER:** basketball, tennis, esports, live in-play with licensed feed, deep learning only if it beats baselines + GBDT, public API, i18n, mobile apps.

## 10. Licence

Project code: MIT (see `LICENSE`). Football data: PDDL-1.0 via `datasets/football-datasets` (see licence register). Team names are used as text identifiers only; no club or league marks are used.
