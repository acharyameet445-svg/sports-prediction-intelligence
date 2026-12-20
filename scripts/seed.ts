// Setup script: migrations, data ingestion, initial accounts, training and bootstrap approval.
// Run `bun run fetch-data` first (or `bun run setup` which does both).
import { config } from "../src/config.ts";
import { migrate, db, audit } from "../src/db/index.ts";
import { createUser, findUserByEmail } from "../src/services/auth.ts";
import { ingestFootballData } from "../src/services/ingest.ts";
import { runTraining } from "../src/services/training.ts";
import { reviewModel } from "../src/services/models.ts";
import { footprintSummary } from "../src/services/reports.ts";
import { printTrainingSummary } from "./train.ts";

async function ensureAdmin(): Promise<{ id: number; created: boolean }> {
  const existing = findUserByEmail(config.adminEmail);
  if (existing) return { id: existing.id, created: false };
  const user = await createUser({
    email: config.adminEmail,
    password: config.adminPassword,
    role: "admin",
    ageConfirmed: true,
  });
  console.log(`Created admin account: ${user.email}`);
  return { id: user.id, created: true };
}

async function main() {
  migrate();
  console.log("Migrations applied.");
  const ingest = ingestFootballData();
  console.log(
    `Ingested ${ingest.files} files: ${ingest.eventsInserted} new events, ${ingest.eventsSkipped} already present, ${ingest.eventsRejected} rejected, ${ingest.teamsCreated} teams. Data version ${ingest.dataVersion}`,
  );
  const admin = await ensureAdmin();
  if (config.seedDemoUser) {
    if (!findUserByEmail("demo@example.com")) {
      await createUser({ email: "demo@example.com", password: "DemoUser!12345", role: "user", ageConfirmed: true });
      console.log("Created demo user: demo@example.com");
    }
  }
  const trainEnabled = process.env.SEED_TRAIN !== "0";
  if (!trainEnabled) {
    console.log("SEED_TRAIN=0: skipping training.");
    return;
  }
  const existingModels = db.query("SELECT COUNT(*) AS n FROM model_runs WHERE sport = 'football'").get() as { n: number };
  if (existingModels.n > 0 && !process.argv.includes("--force-train")) {
    console.log(`Model runs already exist (${existingModels.n}). Use --force-train to retrain.`);
    return;
  }
  console.log("Training models (baseline + candidates)...");
  const t0 = Date.now();
  const out = runTraining({ triggeredBy: admin.id });
  printTrainingSummary(out);
  console.log(`Training took ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  // Bootstrap approval: the seeded admin approves the baseline and, if it beats the baseline,
  // the model selected by validation. The single-admin exception to the two-person rule is logged.
  reviewModel({ approverId: admin.id, modelId: out.modelIds.baseline, decision: "approved", note: "Bootstrap approval by seeded admin." });
  if (out.shipPrimaryAlgorithm !== "poisson-strength") {
    const id = out.modelIds.candidates[out.shipPrimaryAlgorithm];
    if (id) {
      reviewModel({
        approverId: admin.id,
        modelId: id,
        decision: "approved",
        note: "Bootstrap approval by seeded admin: selected on validation RPS and beats baseline on held-out test (95% bootstrap CI excludes 0).",
      });
    }
  }
  audit(admin.id, "seed.complete", null, { dataVersion: out.dataVersion });
  console.log("Approved baseline and primary model.");
  console.log("Footprint summary:", footprintSummary());
  console.log("Setup complete. Start the server with `bun run start`.");
}

await main();
