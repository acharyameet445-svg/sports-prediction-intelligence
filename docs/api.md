# API Reference

Base URL: `http://127.0.0.1:3000`. All endpoints return JSON unless noted. Errors: `{ "error": "message" }` with HTTP 4xx/5xx.

Security: session cookie `sid` (HttpOnly, SameSite=Lax). Mutating requests must be same-origin (`Origin` / `Sec-Fetch-Site` checked). Rate limits: register 10 / 10 min / IP, login 20 / 10 min / IP, predictions 60 / min / user, reports 60 / min / user, uploads 20 / hour / user, model review 30 / min / admin.

## Auth

| Method | Path | Auth | Body | Notes |
| --- | --- | --- | --- | --- |
| POST | `/api/auth/register` | – | `{ email, password, ageConfirmed, timezone? }` | Password ≥ 10 chars with letters and numbers; `ageConfirmed` must be `true`; sets session cookie |
| POST | `/api/auth/login` | – | `{ email, password }` | Sets session cookie |
| POST | `/api/auth/logout` | any | – | Clears session |
| GET | `/api/auth/me` | any | – | `{ user }` or `{ user: null }` |

## Public data

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/meta` | App info, disclaimer, engine descriptors, planned engines, platform schema, dataset counts and seasons, serving cutoff, provider status, licence register, upload limits |
| GET | `/api/overview` | Prediction stats, active/baseline model headlines, top Elo ratings, serving pools, provider, licences |
| GET | `/api/teams` | `{ teams: [{ id, name }] }` |
| GET | `/api/fixtures?season=&team=&limit=&offset=` | Serving-pool fixtures (kickoff ≥ training cutoff); `limit` ≤ 100 |
| GET | `/api/models` | Approved runs for guests; all runs for signed-in users; includes `canReview`, `canTrain` |
| GET | `/api/models/:id` | Full run details (split, hyperparameters, calibration, folds, importance, metrics, approvals). Candidates require sign-in |
| GET | `/api/model-intelligence` | Active primary, baseline, all runs, engine descriptor, monitoring note |

## Predictions (signed in)

| Method | Path | Body | Notes |
| --- | --- | --- | --- |
| POST | `/api/predictions` | `{ eventId }` or `{ homeTeam, awayTeam, kickoffUtc, actualHomeGoals?, actualAwayGoals? }` | Returns `{ predictionId, prediction, settlement }`. Refuses unknown teams (422), fixtures before serving cutoff (422), missing approved model (503). Settles immediately when the actual result is known |
| GET | `/api/predictions?scope=own\|all&limit=&offset=` | – | `scope=all` allowed for admin/auditor; includes stats |
| GET | `/api/predictions/:id` | – | Owner or admin/auditor |
| POST | `/api/predictions/:id/settle` | `{ homeGoals, awayGoals }` | Owner or admin; only after kickoff; idempotent |
| GET | `/api/predictions/export.csv?scope=` | – | CSV attachment |

Sample:

```bash
# sign in (stores cookie)
curl -c cookies.txt -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"ChangeMe!12345"}' \
  http://127.0.0.1:3000/api/auth/login

# predict a serving-pool fixture
curl -b cookies.txt -H "Content-Type: application/json" -d '{"eventId":7971}' \
  http://127.0.0.1:3000/api/predictions

# custom fixture with an actual result (settles immediately)
curl -b cookies.txt -H "Content-Type: application/json" \
  -d '{"homeTeam":"Arsenal","awayTeam":"Chelsea","kickoffUtc":"2025-12-01T15:00:00.000Z","actualHomeGoals":2,"actualAwayGoals":1}' \
  http://127.0.0.1:3000/api/predictions
```

## Models (admin)

| Method | Path | Auth | Body |
| --- | --- | --- | --- |
| POST | `/api/models/:id/review` | admin | `{ decision: "approved" \| "rejected", note? }` |
| POST | `/api/admin/train` | admin, ml_engineer | – (starts `scripts/train.ts` as a child process; 409 if a job is running) |
| GET | `/api/admin/train` | admin, ml_engineer, auditor | – (job status and log tail) |

## Reports (signed in)

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/reports` | `{ predictionId, format: "pdf" \| "csv" }` → `{ report }` |
| GET | `/api/reports` | Own reports |
| GET | `/api/reports/:id/download` | PDF or CSV attachment, regenerated from the stored immutable record |

## Datasets (signed in)

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/datasets` | `multipart/form-data` with `file` (`.csv`, `.xlsx`, `.xls`, `.json`) and optional `name` |
| GET | `/api/datasets` | Own datasets |
| GET | `/api/datasets/:id` | Details, issues, mapping, summary, preview |
| PATCH | `/api/datasets/:id/mapping` | `{ mapping: { "<column>": "<platform field>" } }` — re-validates, increments version |
| DELETE | `/api/datasets/:id` | Soft delete + rows erased |

## Admin / settings

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/admin/audit` | admin, auditor | Latest 100 audit entries |
| GET | `/api/admin/users` | admin | Users + role list |
| POST | `/api/admin/users/:id/role` | admin | `{ role }`; cannot remove own admin role |
| POST | `/api/admin/ingest` | admin, data_steward | Health check + idempotent re-ingest of raw files |
| PATCH | `/api/settings` | signed in | `{ timezone }` (IANA name) |
| DELETE | `/api/account` | signed in | Soft delete, sessions removed, datasets erased; immutable predictions retained |

## Static

`GET /` → `public/index.html`; `GET /app.js`, `GET /styles.css`. CSP: `default-src 'self'`; no inline scripts.
