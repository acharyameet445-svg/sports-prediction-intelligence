# Licence Register

The same information is stored in the `licence_register` table and shown in the app (Overview, Admin, Data & Licences page).

| Source | URL | Permitted uses | Restrictions | Attribution | Expiry |
| --- | --- | --- | --- | --- | --- |
| football-datasets (football-data.co.uk mirror) | https://github.com/datasets/football-datasets | Open data under Public Domain Dedication and License v1.0 (PDDL-1.0): use, modify and redistribute for any purpose, including commercial use. | The source website football-data.co.uk requires permission for commercial use of its own files; this project uses the PDDL-licensed mirror. Verify terms again before commercial launch. | Football data sourced from football-data.co.uk via github.com/datasets/football-datasets (PDDL-1.0). | none |

Dataset downloaded by `scripts/fetch-data.ts`: `datasets/premier-league/season-XXXX.csv`, seasons 2005/06–2025/26 (380 matches per full season, 7,980 matches total). Raw files are stored in `data/raw/football/` (git-ignored) and are not redistributed by this repository; only the download script is included.

## Assets

* Team names: text identifiers only. No club crests, logos or league marks are used.
* Chart library: none (inline SVG).
* Software dependencies: `pdf-lib` (MIT), `xlsx` (Apache-2.0), `typescript` and `@types/bun` (dev, Apache-2.0 / MIT). See `package.json` and lockfile.

## User uploads

Users confirm they have the right to upload data. Uploaded rows stay private to the owner, are validated, and are never added to shared training data. Owners can delete them at any time.
