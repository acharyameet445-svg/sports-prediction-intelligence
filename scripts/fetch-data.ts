// Downloads open Premier League match data (results + shots) from the public
// `datasets/football-datasets` repository (source: football-data.co.uk, licence PDDL-1.0).
// Files are written to data/raw/football/ and are NOT committed to git.
import { mkdirSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../src/config.ts";

export const SEASON_CODES = [
  "0506", "0607", "0708", "0809", "0910", "1011", "1112", "1213", "1314", "1415", "1516",
  "1617", "1718", "1819", "1920", "2021", "2122", "2223", "2324", "2425", "2526",
];

export const DATASET_URL =
  "https://raw.githubusercontent.com/datasets/football-datasets/main/datasets/premier-league";

async function main() {
  mkdirSync(config.rawFootballDir, { recursive: true });
  let ok = 0;
  let skipped = 0;
  for (const code of SEASON_CODES) {
    const dest = join(config.rawFootballDir, `E0_${code}.csv`);
    if (existsSync(dest) && statSync(dest).size > 1000) {
      skipped++;
      continue;
    }
    const url = `${DATASET_URL}/season-${code}.csv`;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!text.startsWith("Date,")) throw new Error("unexpected response content");
      writeFileSync(dest, text, "utf8");
      ok += 1;
      console.log(`downloaded ${code}: ${text.length} bytes`);
    } catch (err) {
      console.error(`failed ${code}: ${(err as Error).message}`);
      process.exitCode = 1;
    }
  }
  console.log(`done. downloaded=${ok} skipped=${skipped} dir=${config.rawFootballDir}`);
}

if (import.meta.main) {
  await main();
}
