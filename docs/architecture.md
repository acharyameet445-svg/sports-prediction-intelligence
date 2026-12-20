# Architecture

## 1. Style

A **modular monolith**: one deployable process (`src/server.ts`) with strict module boundaries. Sport-specific logic sits behind the engine registry so another sport can be added without changing shared services. Extraction into separate services is deliberately deferred (LATER) to avoid microservice overhead in the MVP.

## 2. Runtime choice

The specification names Next.js/React/FastAPI/PostgreSQL as the target stack. This environment has **Bun 1.4 only** (no Python, no Node), so the MVP uses:

* **Bun HTTP server + TypeScript** for the API (replaces FastAPI).
* **`bun:sqlite` + versioned SQL migrations** (replaces PostgreSQL/SQLAlchemy/Alembic; same relational schema and constraints).
* **TypeScript ML implementations** (`src/ml`) for Elo, Poisson team-strength, multinomial logistic regression, histogram gradient boosting and temperature calibration (replaces scikit-learn/XGBoost; no native wheels required, fully reproducible with seeds).
* **Vanilla JS SPA** with no build step (replaces Next.js/React/Tailwind) — served from `public/`.
* **PDF** via `pdf-lib`, **Excel upload** via `xlsx`.

This deviation is recorded as decision D14 in `docs/decisions.md`.

## 3. Modules

```
src/
  server.ts            HTTP routes, RBAC, job manager, static serving
  http.ts              Router, cookies, JSON helpers, security headers, rate limiter
  config.ts            Env config + shared disclaimer
  util.ts              deterministic RNG, hashing, formatting, stats helpers
  db/
    index.ts           SQLite connection, migration runner, audit helper
    migrations/        001_init.up.sql / 001_init.down.sql (+ runner in db/index.ts)
  engines/
    registry.ts        engine discovery
    football/
      engine.ts        engine descriptor: tasks, baseline, candidates, feature list, cold start, settlement, limitations
      state.ts         chronological feature state (as-of features), feature rows builder
  ml/
    metrics.ts         log loss, Brier, RPS, ECE, reliability curve, bootstrap CIs, MAE/RMSE/Poisson deviance
    elo.ts             Elo table (home advantage, MOV, season regression)
    poisson.ts         time-weighted Poisson attack/defence fit, scoreline distribution
    logistic.ts        softmax regression (Adam, L2), stable softmax
    gbdt.ts            histogram GBDT (multiclass softmax, Newton leaves), bagging
    calibration.ts     temperature scaling
  services/
    auth.ts            argon2id, sessions, roles, RBAC helpers
    entities.ts        team name normalisation + alias table
    ingest.ts          provider adapter, football CSV parsing, provenance, provider status, licence register
    datasets.ts        upload parsing (CSV/XLSX/JSON), validation, quality score, mapping, preview
    training.ts        walk-forward validation, held-out evaluation, artifacts, model run storage inputs
    models.ts          registry queries, active-model selection with fallback, approval workflow
    predict.ts         prediction orchestration, uncertainty, explanations, immutable storage, settlement
    reports.ts         CSV/PDF report builders, report records, history export
  http.ts / server.ts
public/
  index.html, app.js, styles.css
scripts/
  fetch-data.ts, seed.ts, train.ts
tests/
  metrics.test.ts, model.test.ts, api.test.ts
```

## 4. Database schema (SQLite)

Tables: `schema_migrations`, `users`, `sessions`, `audit_logs`, `competitions`, `teams`, `events`, `providers`, `licence_register`, `datasets`, `model_runs`, `model_approvals`, `predictions`, `prediction_evaluations`, `reports`.

Key integrity rules:

* `events` unique on `(sport, competition, season, home, away, kickoff)` → ingestion is idempotent.
* `predictions` has triggers that abort `UPDATE` and `DELETE` → immutable prediction records. Actual results and scores live in `prediction_evaluations` (unique per prediction).
* Every event stores `source`, `source_url`, `source_timestamp`, `ingested_at`, `licence_ref`.
* Model runs store algorithm, hyperparameters, feature version, data version, seed, metrics (with CI), calibration, folds, importance, artifact JSON, status (`candidate` / `approved` / `rejected`), `is_primary`, triggered-by and timestamp.
* `model_approvals` records approver, decision, note, time.
* Soft deletes (`deleted_at`) for users and datasets; uploaded rows are erased on delete.

Migrations run automatically at server/script start (`migrate()`). `001_init.down.sql` reverses the schema.

## 5. Prediction flow

1. Resolve fixture (event ID or custom home/away/kickoff). Reject fixtures before the serving training cutoff.
2. Load matches; build `FootballState` as of kickoff (strictly earlier kickoff times only).
3. Compute 13 features; refuse unknown teams, flag low-data teams (< 5 matches).
4. Select the approved primary model; if unavailable, the approved baseline with a visible `fallback_used` message; if none, refuse.
5. Poisson goals component fitted on matches before kickoff.
6. Model probabilities: baseline → scoreline distribution; bagged candidate → logit average across members, temperature-calibrated, member range as uncertainty.
7. Local explanation by occlusion against the training mean (top 6 features) + caveat.
8. Store the prediction with input snapshot, provenance, freshness, lock time (kickoff).
9. If the actual result is known (finished fixture or user-provided score), settle immediately: log loss, Brier, RPS for model and baseline.

## 6. Training flow

`runTraining()`: load matches → build chronological feature rows → split seasons (test = last 5, calibration = last dev season, validation folds = last two training seasons) → evaluate baseline on test → for each candidate: walk-forward validation folds, held-out test evaluation (train on dev-train, calibrate on calibration season), deployed artifact retrained on seasons before the serving pool and calibrated on the season before that → select by validation RPS, ship primary only if test RPS improvement CI excludes zero → store runs as candidates. Approval is a separate admin action (`POST /api/models/:id/review`). Retraining from the UI spawns `scripts/train.ts` as a child process; new runs need approval and become primary only after approval. Previous approved runs are kept (rollback = approve an older run).

## 7. Frontend

Hash-routed SPA with views for Overview, Football AI, Prediction History, Model Intelligence, Datasets, Reports, Settings, Admin and legal pages. Charts are inline SVG built from real stored data (calibration curve with circle size = sample count, probability bars, importance bars). No hardcoded results, no fake content for planned engines. Age gate is shown until confirmed. Light/dark theme, responsive layout, keyboard focus styles, ARIA labels, reduced-motion support.
