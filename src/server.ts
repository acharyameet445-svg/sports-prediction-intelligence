// HTTP server entry point: all API routes are registered here.
import { join } from "node:path";
import { config, DISCLAIMER } from "./config.ts";
import { db, migrate, nowIso, audit } from "./db/index.ts";
import { Router, json, fail, HttpError, readJson, rateLimit, cookieHeader, securityHeaders, type Ctx } from "./http.ts";
import {
  authenticate,
  createSession,
  createUser,
  deleteSession,
  getUserById,
  purgeExpiredSessions,
  ROLES,
  type Role,
  type User,
} from "./services/auth.ts";
import {
  authenticate as _auth,
  canReviewModels,
  canTriggerTraining,
  canViewAllPredictions,
} from "./services/auth.ts";
import { listEngines, listPlanned, getEngine } from "./engines/registry.ts";
import {
  licenceRegister,
  providerStatus,
  ingestFootballData,
  footballCsvAdapter,
} from "./services/ingest.ts";
import {
  createPrediction,
  getPrediction,
  listPredictions,
  PredictionError,
  predictionSummaryStats,
  scoringDistributionSummary,
  settlePrediction,
} from "./services/predict.ts";
import { loadFootballMatches, servingCutoffIso } from "./services/training.ts";
import {
  getActiveModels,
  getModelRun,
  listApprovals,
  listModelRuns,
  reviewModel,
  type ModelRunRow,
} from "./services/models.ts";
import {
  exportHistoryCsv,
  generateReport,
  listReports,
  renderReport,
} from "./services/reports.ts";
import {
  createDataset,
  DatasetError,
  deleteDataset,
  getDataset,
  listDatasets,
  PLATFORM_SCHEMA,
  updateMapping,
} from "./services/datasets.ts";
import { EloTable, DEFAULT_ELO_CONFIG } from "./ml/elo.ts";
import { parseJson, round } from "./util.ts";

migrate();

// ---------- helpers ----------

function requireUser(ctx: Ctx): User {
  if (!ctx.user) throw new HttpError(401, "Sign in to continue.");
  return ctx.user;
}

function requireRole(ctx: Ctx, roles: Role[]): User {
  const u = requireUser(ctx);
  if (!roles.includes(u.role)) throw new HttpError(403, "You do not have permission for this action.");
  return u;
}

function sessionCookie(token: string, maxAgeSeconds: number, clear = false): string {
  const secure = false; // local HTTP; set Secure when serving over HTTPS via a reverse proxy
  return cookieHeader("sid", token, { maxAge: maxAgeSeconds, secure, clear });
}

function handleServiceError(err: unknown): Response {
  if (err instanceof HttpError) return fail(err.status, err.message);
  if (err instanceof PredictionError) return fail(err.status, err.message);
  if (err instanceof DatasetError) return fail(err.status, err.message);
  if (err instanceof Error && /not found/i.test(err.message)) return fail(404, err.message);
  if (err instanceof Error) return fail(422, err.message);
  return fail(500, "Unexpected error.");
}

function withUser(user: User | null) {
  if (!user) return null;
  return { id: user.id, email: user.email, role: user.role, timezone: user.timezone, locale: user.locale };
}

const router = new Router();

// ---------- auth ----------

router.add("POST", "/api/auth/register", async (ctx) => {
  rateLimit(`register:${ctx.ip}`, 10, 10 * 60_000);
  const body = await readJson<{ email?: string; password?: string; ageConfirmed?: boolean; timezone?: string }>(ctx.req);
  const user = await createUser({
    email: String(body.email ?? ""),
    password: String(body.password ?? ""),
    ageConfirmed: body.ageConfirmed === true,
    timezone: typeof body.timezone === "string" && body.timezone.length < 64 ? body.timezone : "UTC",
  });
  const session = createSession(user.id);
  return json(
    { user: withUser(user) },
    201,
    { "Set-Cookie": sessionCookie(session.token, config.sessionTtlHours * 3600) },
  );
});

router.add("POST", "/api/auth/login", async (ctx) => {
  rateLimit(`login:${ctx.ip}`, 20, 10 * 60_000);
  const body = await readJson<{ email?: string; password?: string }>(ctx.req);
  const user = await authenticate(String(body.email ?? ""), String(body.password ?? ""));
  if (!user) {
    audit(null, "auth.login_failed", null, { email: String(body.email ?? "").slice(0, 80) }, ctx.ip);
    throw new HttpError(401, "Email or password is incorrect.");
  }
  purgeExpiredSessions();
  const session = createSession(user.id);
  audit(user.id, "auth.login", `user:${user.id}`, null, ctx.ip);
  return json({ user: withUser(user) }, 200, {
    "Set-Cookie": sessionCookie(session.token, config.sessionTtlHours * 3600),
  });
});

router.add("POST", "/api/auth/logout", async (ctx) => {
  if (ctx.cookies.sid) deleteSession(ctx.cookies.sid);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0, true) });
});

router.add("GET", "/api/auth/me", async (ctx) => {
  return json({ user: withUser(ctx.user) });
});

// ---------- meta / public data ----------

router.add("GET", "/api/meta", async () => {
  const events = (db.query("SELECT COUNT(*) AS n FROM events WHERE sport='football'").get() as { n: number }).n;
  const teams = (db.query("SELECT COUNT(*) AS n FROM teams WHERE sport='football'").get() as { n: number }).n;
  const seasons = (db.query("SELECT season, COUNT(*) AS matches, MIN(kickoff_utc) AS from_utc, MAX(kickoff_utc) AS to_utc FROM events WHERE sport='football' GROUP BY season ORDER BY season").all() as {
    season: string;
    matches: number;
    from_utc: string;
    to_utc: string;
  }[]);
  const latest = db.query("SELECT MAX(kickoff_utc) AS d FROM events WHERE sport='football'").get() as { d: string | null };
  return json({
    app: "AI Sports & Gaming Prediction Intelligence Platform",
    version: config.codeVersion,
    disclaimer: DISCLAIMER,
    engines: listEngines(),
    plannedEngines: listPlanned(),
    platformSchema: PLATFORM_SCHEMA,
    data: {
      events,
      teams,
      seasons,
      latestResultKickoff: latest.d,
      servingPoolSeason: seasons[seasons.length - 1]?.season ?? null,
      trainingCutoff: servingCutoffIso(),
      provider: providerStatus(),
      licences: licenceRegister(),
      liveData: "Not used. The MVP uses open historical data only. No live feed is connected.",
    },
    uploadLimits: { maxBytes: config.uploadMaxBytes, maxRows: 5000, maxColumns: 80 },
  });
});

router.add("GET", "/api/teams", async () => {
  const teams = db.query("SELECT id, name FROM teams WHERE sport='football' ORDER BY name").all();
  return json({ teams });
});

router.add("GET", "/api/fixtures", async (ctx) => {
  const cutoff = servingCutoffIso();
  const season = ctx.query.get("season");
  const team = ctx.query.get("team");
  const limit = Math.min(100, Math.max(1, Number(ctx.query.get("limit") ?? 25)));
  const offset = Math.max(0, Number(ctx.query.get("offset") ?? 0));
  const where: string[] = ["e.sport = 'football'", "e.kickoff_utc >= ?"];
  const params: (string | number)[] = [cutoff];
  if (season) {
    where.push("e.season = ?");
    params.push(season);
  }
  if (team) {
    where.push("(lower(ht.name) LIKE ? OR lower(at.name) LIKE ?)");
    params.push(`%${team.toLowerCase()}%`, `%${team.toLowerCase()}%`);
  }
  const w = where.join(" AND ");
  const rows = db
    .query(
      `SELECT e.id, e.season, e.kickoff_utc, ht.name AS home_team, at.name AS away_team, e.status, e.home_goals, e.away_goals, c.name AS competition
       FROM events e JOIN teams ht ON ht.id = e.home_team_id JOIN teams at ON at.id = e.away_team_id
       JOIN competitions c ON c.id = e.competition_id
       WHERE ${w} ORDER BY e.kickoff_utc DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Record<string, unknown>[];
  const count = (db
    .query(
      `SELECT COUNT(*) AS n FROM events e JOIN teams ht ON ht.id = e.home_team_id JOIN teams at ON at.id = e.away_team_id WHERE ${w}`,
    )
    .get(...params) as { n: number }).n;
  const seasons = (
    db
      .query("SELECT DISTINCT season FROM events WHERE sport='football' AND kickoff_utc >= ? ORDER BY season DESC")
      .all(cutoff) as { season: string }[]
  ).map((r) => r.season);
  return json({ total: count, seasons, items: rows });
});

let eloCache: { computedAt: number; rows: { team: string; rating: number; games: number }[] } | null = null;

function topEloRatings() {
  if (eloCache && Date.now() - eloCache.computedAt < 5 * 60_000) return eloCache.rows;
  const matches = loadFootballMatches();
  const elo = new EloTable(DEFAULT_ELO_CONFIG);
  let season: string | null = null;
  for (const m of matches) {
    if (season !== null && m.season !== season) elo.regressAll();
    season = m.season;
    elo.update(m.home, m.away, m.homeGoals, m.awayGoals);
  }
  const rows = Object.entries(elo.snapshot())
    .map(([team, e]) => ({ team, rating: round(e.rating, 1), games: e.games }))
    .sort((a, b) => b.rating - a.rating)
    .slice(0, 8);
  eloCache = { computedAt: Date.now(), rows };
  return rows;
}

function modelHeadline(row: ModelRunRow) {
  const m = parseJson<Record<string, any>>(row.metrics_json, {});
  const test = row.is_baseline === 1 ? m.test ?? {} : m.test ?? {};
  return {
    id: row.id,
    algorithm: row.algorithm,
    label: row.is_baseline ? "Poisson team-strength (time-weighted, home advantage)" : row.algorithm === "logistic-regression" ? "Multinomial logistic regression" : row.algorithm === "gradient-boosting" ? "Gradient boosted decision trees (bagged)" : row.algorithm,
    isBaseline: row.is_baseline === 1,
    versionLabel: row.version_label,
    status: row.status,
    isPrimary: row.is_primary === 1,
    createdAt: row.created_at,
    dataVersion: row.data_version,
    featureVersion: row.feature_version,
    metrics: {
      set: m.set ?? "held-out test",
      n: m.n ?? test.n ?? m.test?.n ?? null,
      rps: test.rps ?? null,
      logLoss: test.logLoss ?? null,
      brier: test.brier ?? null,
      ece: test.ece ?? null,
      accuracy: test.accuracy ?? null,
      beatsBaseline: m.beatsBaseline ?? null,
      improvement: m.improvement ?? null,
    },
  };
}

router.add("GET", "/api/overview", async (ctx) => {
  const stats = predictionSummaryStats();
  const dist = scoringDistributionSummary();
  const active = getActiveModels("football", "1x2");
  const primary = active.primary ?? active.baseline;
  const events = (db.query("SELECT COUNT(*) AS n FROM events WHERE sport='football'").get() as { n: number }).n;
  const latest = db.query("SELECT MAX(kickoff_utc) AS d FROM events WHERE sport='football'").get() as { d: string | null };
  const pools = db
    .query("SELECT season, MIN(kickoff_utc) AS from_utc, MAX(kickoff_utc) AS to_utc, COUNT(*) AS matches FROM events WHERE sport='football' AND kickoff_utc >= ? GROUP BY season ORDER BY season")
    .all(servingCutoffIso());
  return json({
    stats,
    scoringDistribution: dist,
    events,
    latestResultKickoff: latest.d,
    servingPools: pools,
    topRatings: topEloRatings(),
    activeModel: primary ? modelHeadline(primary) : null,
    baselineModel: active.baseline ? modelHeadline(active.baseline) : null,
    fallbackUsed: active.fallbackUsed,
    provider: providerStatus(),
    licences: licenceRegister(),
    predictorCount: (db.query("SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL").get() as { n: number }).n,
  });
});

// ---------- predictions ----------

router.add("POST", "/api/predictions", async (ctx) => {
  const user = requireUser(ctx);
  rateLimit(`predict:${user.id}`, 60, 60_000);
  const body = await readJson<{
    eventId?: number;
    homeTeam?: string;
    awayTeam?: string;
    kickoffUtc?: string;
    actualHomeGoals?: number | null;
    actualAwayGoals?: number | null;
  }>(ctx.req);
  try {
    const result = createPrediction({
      userId: user.id,
      ip: ctx.ip,
      fixture: {
        eventId: body.eventId !== undefined && body.eventId !== null ? Number(body.eventId) : undefined,
        homeTeam: body.homeTeam,
        awayTeam: body.awayTeam,
        kickoffUtc: body.kickoffUtc,
        actualHomeGoals: body.actualHomeGoals ?? null,
        actualAwayGoals: body.actualAwayGoals ?? null,
      },
    });
    return json(result, 201);
  } catch (err) {
    return handleServiceError(err);
  }
});

router.add("GET", "/api/predictions", async (ctx) => {
  const user = requireUser(ctx);
  const scopeAll = ctx.query.get("scope") === "all" && canViewAllPredictions(user);
  const limit = Number(ctx.query.get("limit") ?? 50);
  const offset = Number(ctx.query.get("offset") ?? 0);
  const data = listPredictions({ userId: scopeAll ? undefined : user.id, limit, offset });
  const stats = predictionSummaryStats(scopeAll ? undefined : user.id);
  return json({ ...data, stats, scope: scopeAll ? "all" : "own", canViewAll: canViewAllPredictions(user) });
});

router.add("GET", "/api/predictions/export.csv", async (ctx) => {
  const user = requireUser(ctx);
  const scopeAll = ctx.query.get("scope") === "all" && canViewAllPredictions(user);
  const csv = exportHistoryCsv(scopeAll ? undefined : user.id);
  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="prediction-history.csv"`,
      "Cache-Control": "no-store",
    },
  });
});

router.add("GET", "/api/predictions/:id", async (ctx) => {
  const user = requireUser(ctx);
  const pred = getPrediction(Number(ctx.params.id));
  if (!pred) return fail(404, "Prediction not found.");
  if (pred.userId !== user.id && !canViewAllPredictions(user)) return fail(403, "You do not have access to this prediction.");
  return json({ prediction: pred });
});

router.add("POST", "/api/predictions/:id/settle", async (ctx) => {
  const user = requireUser(ctx);
  const pred = getPrediction(Number(ctx.params.id));
  if (!pred) return fail(404, "Prediction not found.");
  if (pred.userId !== user.id && user.role !== "admin") return fail(403, "Only the owner or an admin can settle this prediction.");
  const body = await readJson<{ homeGoals?: number; awayGoals?: number }>(ctx.req);
  try {
    const ev = settlePrediction(pred.id, Number(body.homeGoals), Number(body.awayGoals), "user-provided result", user.id);
    return json({ evaluation: ev, prediction: getPrediction(pred.id) });
  } catch (err) {
    return handleServiceError(err);
  }
});

// ---------- models / model intelligence ----------

function sanitizeRun(row: ModelRunRow, detail: boolean) {
  const base = modelHeadline(row);
  if (!detail) return base;
  const params = parseJson<Record<string, any>>(row.params_json, {});
  const calibration = parseJson<Record<string, any>>(row.calibration_json, {});
  const folds = parseJson<Record<string, any> | null>(row.folds_json, null);
  const importance = parseJson<{ feature: string; importance: number }[] | null>(row.importance_json, null);
  const metrics = parseJson<Record<string, any>>(row.metrics_json, {});
  return {
    ...base,
    featureVersion: row.feature_version,
    dataVersion: row.data_version,
    seed: row.seed,
    params: { protocol: params.protocol, split: params.split, hyperparameters: params.hyperparameters ?? null, bags: params.bags ?? null, eloConfig: params.eloConfig, poissonHalfLifeDays: params.poissonHalfLifeDays },
    calibration,
    folds,
    importance,
    metrics,
    approvals: listApprovals(row.id),
  };
}

router.add("GET", "/api/models", async (ctx) => {
  const user = ctx.user;
  const runs = listModelRuns("football", "1x2");
  const visible = runs.filter((r) => r.status === "approved" || user !== null);
  return json({
    runs: visible.map((r) => ({ ...sanitizeRun(r, false), approvedAt: r.status === "approved" ? r.created_at : null })),
    canReview: canReviewModels(user),
    canTrain: canTriggerTraining(user),
  });
});

router.add("GET", "/api/models/:id", async (ctx) => {
  const run = getModelRun(Number(ctx.params.id));
  if (!run || run.sport !== "football") return fail(404, "Model run not found.");
  if (run.status !== "approved" && !ctx.user) return fail(403, "Sign in to view candidate model runs.");
  return json({ run: sanitizeRun(run, true) });
});

router.add("GET", "/api/model-intelligence", async () => {
  const active = getActiveModels("football", "1x2");
  const runs = listModelRuns("football", "1x2");
  const primary = active.primary ?? null;
  const baseline = active.baseline ?? null;
  return json({
    primary: primary ? sanitizeRun(primary, true) : null,
    baseline: baseline ? sanitizeRun(baseline, true) : null,
    fallbackUsed: active.fallbackUsed,
    runs: runs.map((r) => sanitizeRun(r, false)),
    engine: getEngine("football"),
    monitoring: {
      note: "Drift monitoring and automated retraining alerts are planned for P2. Current checks are manual (Model Intelligence page).",
    },
  });
});

router.add("POST", "/api/models/:id/review", async (ctx) => {
  const user = requireRole(ctx, ["admin"]);
  rateLimit(`review:${user.id}`, 30, 60_000);
  const body = await readJson<{ decision?: string; note?: string }>(ctx.req);
  if (body.decision !== "approved" && body.decision !== "rejected") throw new HttpError(422, "Decision must be 'approved' or 'rejected'.");
  try {
    const res = reviewModel({
      approverId: user.id,
      modelId: Number(ctx.params.id),
      decision: body.decision,
      note: String(body.note ?? "").slice(0, 500),
      ip: ctx.ip,
    });
    return json(res);
  } catch (err) {
    return handleServiceError(err);
  }
});

// Training job manager (single process, one job at a time)
export interface TrainJob {
  id: string;
  status: "running" | "succeeded" | "failed";
  startedAt: string;
  startedBy: string;
  finishedAt: string | null;
  log: string;
  exitCode: number | null;
}

let trainJob: TrainJob | null = null;

router.add("POST", "/api/admin/train", async (ctx) => {
  const user = requireRole(ctx, ["admin", "ml_engineer"]);
  if (trainJob && trainJob.status === "running") throw new HttpError(409, "A training job is already running.");
  const job: TrainJob = {
    id: `train-${Date.now()}`,
    status: "running",
    startedAt: nowIso(),
    startedBy: user.email,
    finishedAt: null,
    log: "",
    exitCode: null,
  };
  trainJob = job;
  audit(user.id, "model.train_started", null, { jobId: job.id }, ctx.ip);
  const proc = Bun.spawn([process.execPath, "run", join(config.root, "scripts", "train.ts"), `--user=${user.id}`], {
    cwd: config.root,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, DB_PATH: config.dbPath },
  });
  const readAll = async (stream: ReadableStream<Uint8Array> | null) => {
    if (!stream) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      job.log = (job.log + decoder.decode(value)).slice(-12000);
    }
  };
  Promise.all([readAll(proc.stdout), readAll(proc.stderr)])
    .then(() => proc.exited)
    .then((code) => {
      job.exitCode = code;
      job.status = code === 0 ? "succeeded" : "failed";
      job.finishedAt = nowIso();
      audit(user.id, "model.train_finished", null, { jobId: job.id, exitCode: code }, null);
    })
    .catch((err) => {
      job.status = "failed";
      job.finishedAt = nowIso();
      job.log += `\n[error] ${String(err)}`;
    });
  return json({ job }, 202);
});

router.add("GET", "/api/admin/train", async (ctx) => {
  requireRole(ctx, ["admin", "ml_engineer", "auditor"]);
  return json({ job: trainJob });
});

// ---------- reports ----------

router.add("POST", "/api/reports", async (ctx) => {
  const user = requireUser(ctx);
  rateLimit(`report:${user.id}`, 60, 60_000);
  const body = await readJson<{ predictionId?: number; format?: string }>(ctx.req);
  const format = body.format === "pdf" ? "pdf" : body.format === "csv" ? "csv" : null;
  if (!format) throw new HttpError(422, "Format must be 'pdf' or 'csv'.");
  const pred = getPrediction(Number(body.predictionId));
  if (!pred) return fail(404, "Prediction not found.");
  if (pred.userId !== user.id && !canViewAllPredictions(user)) return fail(403, "You do not have access to this prediction.");
  try {
    const report = generateReport({ userId: user.id, predictionId: pred.id, format, ip: ctx.ip });
    return json({ report }, 201);
  } catch (err) {
    return handleServiceError(err);
  }
});

router.add("GET", "/api/reports", async (ctx) => {
  const user = requireUser(ctx);
  return json({ reports: listReports(user.id) });
});

router.add("GET", "/api/reports/:id/download", async (ctx) => {
  const user = requireUser(ctx);
  const row = db.query("SELECT * FROM reports WHERE id = ?").get(Number(ctx.params.id)) as
    | { id: number; owner_id: number; filename: string; format: string }
    | null;
  if (!row) return fail(404, "Report not found.");
  if (row.owner_id !== user.id && user.role !== "admin" && user.role !== "auditor") return fail(403, "You do not have access to this report.");
  try {
    const out = await renderReport(row.id);
    return new Response(out.bytes as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": out.contentType,
        "Content-Disposition": `attachment; filename="${out.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return handleServiceError(err);
  }
});

// ---------- datasets (user uploads) ----------

router.add("POST", "/api/datasets", async (ctx) => {
  const user = requireUser(ctx);
  rateLimit(`upload:${user.id}`, 20, 60 * 60_000);
  const contentType = ctx.req.headers.get("content-type") ?? "";
  if (!contentType.includes("multipart/form-data")) throw new HttpError(422, "Upload must use multipart/form-data with a 'file' field.");
  const len = Number(ctx.req.headers.get("content-length") ?? 0);
  if (len > config.uploadMaxBytes + 100_000) throw new HttpError(413, "File is too large.");
  let form: FormData;
  try {
    form = await ctx.req.formData();
  } catch {
    throw new HttpError(422, "Could not read the uploaded file.");
  }
  const file = form.get("file");
  if (!file || typeof file === "string") throw new HttpError(422, "No file was uploaded.");
  const name = String(form.get("name") ?? "").slice(0, 80);
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    const dataset = createDataset({ userId: user.id, filename: file.name || "upload.csv", bytes, name: name || undefined, ip: ctx.ip });
    return json({ dataset }, 201);
  } catch (err) {
    return handleServiceError(err);
  }
});

router.add("GET", "/api/datasets", async (ctx) => {
  const user = requireUser(ctx);
  return json({ datasets: listDatasets(user.id) });
});

router.add("GET", "/api/datasets/:id", async (ctx) => {
  const user = requireUser(ctx);
  try {
    return json({ dataset: getDataset(user.id, Number(ctx.params.id)) });
  } catch (err) {
    return handleServiceError(err);
  }
});

router.add("PATCH", "/api/datasets/:id/mapping", async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson<{ mapping?: Record<string, string> }>(ctx.req);
  try {
    const dataset = updateMapping(user.id, Number(ctx.params.id), body.mapping ?? {});
    return json({ dataset });
  } catch (err) {
    return handleServiceError(err);
  }
});

router.add("DELETE", "/api/datasets/:id", async (ctx) => {
  const user = requireUser(ctx);
  try {
    return json(deleteDataset(user.id, Number(ctx.params.id)));
  } catch (err) {
    return handleServiceError(err);
  }
});

// ---------- admin ----------

router.add("GET", "/api/admin/audit", async (ctx) => {
  requireRole(ctx, ["admin", "auditor"]);
  const logs = db
    .query("SELECT a.id, a.user_id, u.email, a.action, a.resource, a.details, a.ip, a.created_at FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 100")
    .all();
  return json({ logs });
});

router.add("GET", "/api/admin/users", async (ctx) => {
  requireRole(ctx, ["admin"]);
  const users = db
    .query("SELECT id, email, role, timezone, age_confirmed_at, created_at, deleted_at FROM users ORDER BY id")
    .all();
  return json({ users, roles: ROLES });
});

router.add("POST", "/api/admin/users/:id/role", async (ctx) => {
  const admin = requireRole(ctx, ["admin"]);
  const body = await readJson<{ role?: string }>(ctx.req);
  if (!body.role || !ROLES.includes(body.role as Role)) throw new HttpError(422, "Unknown role.");
  const target = getUserById(Number(ctx.params.id));
  if (!target) return fail(404, "User not found.");
  if (target.id === admin.id && body.role !== "admin") throw new HttpError(422, "You cannot remove your own admin role.");
  db.run("UPDATE users SET role = ? WHERE id = ?", [body.role, target.id]);
  audit(admin.id, "admin.role_change", `user:${target.id}`, { from: target.role, to: body.role }, ctx.ip);
  return json({ ok: true, user: withUser(getUserById(target.id)) });
});

router.add("POST", "/api/admin/ingest", async (ctx) => {
  const admin = requireRole(ctx, ["admin", "data_steward"]);
  const health = await footballCsvAdapter.healthCheck();
  const summary = ingestFootballData();
  audit(admin.id, "data.ingest", null, { inserted: summary.eventsInserted, skipped: summary.eventsSkipped, health: health.ok }, ctx.ip);
  return json({ summary, health });
});

// ---------- settings / account ----------

router.add("PATCH", "/api/settings", async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson<{ timezone?: string }>(ctx.req);
  if (body.timezone) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: body.timezone }).format(new Date());
    } catch {
      throw new HttpError(422, "Unknown timezone.");
    }
    db.run("UPDATE users SET timezone = ? WHERE id = ?", [body.timezone, user.id]);
    audit(user.id, "settings.timezone", `user:${user.id}`, { timezone: body.timezone }, ctx.ip);
  }
  return json({ user: withUser(getUserById(user.id)) });
});

router.add("DELETE", "/api/account", async (ctx) => {
  const user = requireUser(ctx);
  const now = nowIso();
  db.transaction(() => {
    db.run("UPDATE users SET deleted_at = ?, email = ? WHERE id = ?", [now, `deleted-${user.id}-${user.email}`, user.id]);
    db.run("DELETE FROM sessions WHERE user_id = ?", [user.id]);
    db.run("UPDATE datasets SET deleted_at = ?, rows_json = NULL WHERE owner_id = ? AND deleted_at IS NULL", [now, user.id]);
  })();
  audit(user.id, "account.delete", `user:${user.id}`, { note: "soft delete; immutable prediction records are retained" }, ctx.ip);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0, true) });
});

// ---------- start ----------

const server = Bun.serve({
  port: config.port,
  hostname: config.host,
  async fetch(req, srv) {
    const ip = srv.requestIP(req)?.address ?? "unknown";
    const secure = req.headers.get("x-forwarded-proto") === "https";
    return router.handle(req, ip, secure);
  },
  maxRequestBodySize: Math.max(config.uploadMaxBytes + 200_000, 1_000_000),
});

console.log(`Sports Prediction Intelligence server running at http://${config.host}:${config.port}`);
console.log(`Database: ${config.dbPath}`);

export { server };
