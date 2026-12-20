// Runs the full training + walk-forward validation + held-out evaluation pipeline and
// prints a summary. Model runs are stored as candidates; approval is a separate step
// (scripts/seed.ts or an admin in the Model Intelligence page).
import { migrate, nowIso } from "../src/db/index.ts";
import { runTraining } from "../src/services/training.ts";

export function printTrainingSummary(out: ReturnType<typeof runTraining>) {
  console.log(`\nData version: ${out.dataVersion} | matches=${out.matches} rows=${out.rows}`);
  console.log(`Split: test=${out.split.test[0]}..${out.split.test[out.split.test.length - 1]} | calibration=${out.split.calibration}`);
  console.log(`Baseline (Poisson) held-out test (n=${out.baselineTest.n}):`);
  console.log(
    `  RPS=${out.baselineTest.rps.toFixed(4)} logLoss=${out.baselineTest.logLoss.toFixed(4)} Brier=${out.baselineTest.brier.toFixed(4)} ECE=${out.baselineTest.ece.toFixed(4)} accuracy=${(out.baselineTest.accuracy * 100).toFixed(1)}% (secondary)`,
  );
  console.log(
    `  Goals (total): MAE=${out.baselineGoals.mae} RMSE=${out.baselineGoals.rmse} Poisson deviance=${out.baselineGoals.poissonDeviance}`,
  );
  for (const c of out.candidates) {
    console.log(`\nCandidate: ${c.algorithm}`);
    console.log(
      `  Validation folds: ${c.validationFolds.map((f) => `${f.season} RPS ${f.rps} vs baseline ${f.baselineRps}`).join(" | ")}`,
    );
    console.log(
      `  Held-out test: RPS=${c.test.model.rps.toFixed(4)} logLoss=${c.test.model.logLoss.toFixed(4)} Brier=${c.test.model.brier.toFixed(4)} ECE=${c.test.model.ece.toFixed(4)}`,
    );
    const imp = c.test.improvement.rps;
    console.log(
      `  RPS improvement over baseline: ${imp.diff.toFixed(4)} [95% CI ${imp.lo.toFixed(4)}, ${imp.hi.toFixed(4)}] -> ${c.test.beatsBaseline ? "BEATS baseline" : "does NOT beat baseline"}`,
    );
    console.log(
      `  Calibration: T=${c.calibration.temperature} ECE ${c.calibration.before.ece.toFixed(4)} -> ${c.calibration.after.ece.toFixed(4)} (logLoss ${c.calibration.before.logLoss.toFixed(4)} -> ${c.calibration.after.logLoss.toFixed(4)})`,
    );
  }
  console.log(`\nSelected by validation: ${out.selectedAlgorithm}; ship primary: ${out.shipPrimaryAlgorithm}`);
  console.log(`Model run ids: baseline=${out.modelIds.baseline} candidates=${JSON.stringify(out.modelIds.candidates)}`);
}

if (import.meta.main) {
  migrate();
  const userArg = process.argv.find((a) => a.startsWith("--user="));
  const triggeredBy = userArg ? Number(userArg.split("=")[1]) || null : null;
  const out = runTraining({ triggeredBy });
  printTrainingSummary(out);
  console.log(`\nCandidate runs stored at ${nowIso()}. Approve them as an admin to make them primary.`);
}
