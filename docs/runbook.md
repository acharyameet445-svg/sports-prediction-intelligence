# Runbook

## Start / restart

```bash
bun install
bun run setup        # only when data/app.db does not exist yet
bun run start        # http://127.0.0.1:3000
```

Health check: `curl http://127.0.0.1:3000/api/meta` returns JSON. Server logs go to stdout/stderr.

## Backup and restore

* The whole state is `data/app.db` (SQLite, WAL mode). Stop the server or use `sqlite3 data/app.db ".backup 'backup.db'"` / copy `app.db`, `app.db-wal`, `app.db-shm` while stopped.
* Restore: stop the server, replace `data/app.db*` with the backup, start the server. Migrations are idempotent.
* Raw data files (`data/raw/football/`) can be re-downloaded with `bun run fetch-data`.
* Run a restore test before any public deployment.

## Rebuild the database from scratch

```bash
rm -f data/app.db data/app.db-wal data/app.db-shm
bun run seed --force-train
```

(On Windows Git Bash use `rm -f`. Never run this on a database whose predictions you need.)

## Retrain and roll back a model

1. Admin signs in → Model Intelligence → **Run training & backtest** (or `bun run train`). This stores new runs as `candidate` (takes about one minute).
2. Check the log, metrics, improvement CI and calibration. **Approve** the chosen run (two-person rule applies when another admin exists).
3. Approval sets it as primary; predictions use it immediately. Older runs remain in the registry.
4. **Rollback:** approve the earlier run again (or reject the current primary — the approved baseline becomes primary). To make the baseline primary explicitly, reject the candidate primary; baseline is then promoted by the approval logic.

## Provider outage / data refresh

* The only provider is the open dataset mirror. If `fetch-data` fails (network/DNS), setup stops with an error; raw files already in `data/raw/football/` are reused. The platform never fabricates data on outage.
* Provider status and last error are shown on Overview and Admin. `POST /api/admin/ingest` re-runs the health check and idempotent ingestion.
* After ingesting a new season, run training again; the serving cutoff follows the latest season.

## Common failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| `No approved model is available` | No model approved | Run `bun run seed --force-train` or approve a model in Model Intelligence as admin |
| `This fixture is before the model training cutoff` | Fixture from before the serving pool | Choose a serving-pool fixture or a kickoff after the cutoff shown in the error |
| `Refused: at least one team has no prior match history` | Cold start | Pick teams with prior matches |
| `Training job is already running` | Concurrent training | Wait for the job to finish |
| Upload rejected with 413 | File above 5 MB | Split the file or raise `UPLOAD_MAX_BYTES` |
| Login rate limited (429) | Too many attempts from one IP | Wait 10 minutes |
| Port already in use | Another server running | Stop it or set `PORT` |

## Incident notes

* On suspected account compromise: the admin can change the user's role; affected user should be deleted (`DELETE /api/account` or admin DB action) and sessions are removed with the account. There is no self-service password reset in the MVP.
* Audit trail: Admin → Audit log (login, prediction, settlement, report, dataset, model review, training, role changes, ingestion, account deletion).
* Model artifact integrity: artifacts are JSON produced by `src/ml` and stored in `model_runs`; the server never loads external model files.

## Known gaps before public launch

Legal review, TLS/reverse proxy (`Secure` cookie flag when `X-Forwarded-Proto: https`), email verification/MFA, password reset, malware scanning, automated backups and monitoring, penetration test, geo-restrictions, drift alerts.
