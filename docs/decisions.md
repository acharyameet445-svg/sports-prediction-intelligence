# Decision Log and Phase 0 Record

Status values: Decided / Open / Deferred. Dates: 2026-12-20 unless noted.

## Decisions from Section 21 of the specification

| ID | Decision | Recommendation / choice | Status | Notes |
| --- | --- | --- | --- | --- |
| D1 | Application format | Web, responsive | Decided | Vanilla JS SPA + Bun API. Mobile/desktop apps are LATER. |
| D2 | Business model and purpose | Learning / free analytics product with open data | Decided (MVP) | No payments, no billing. Revisit before any commercial launch. |
| D3 | Wagering-related functionality | Excluded | Decided | No odds, tips, stake suggestions or bookmaker links. |
| D4 | Target countries and states | To be listed; legal opinion required before public launch | Open | Legal pages are templates, not legal advice. |
| D5 | First sport | Football (Premier League) | Decided | See data-readiness scoring below. Cricket T20 is next (P2). |
| D6 | Data providers and licences | Open data for MVP | Decided | `datasets/football-datasets` (PDDL-1.0). Paid feeds evaluated later. |
| D7 | Initial competitions | English Premier League, seasons 2005/06–2025/26 | Decided | One competition for a clean first engine. |
| D8 | Hosting, budget, expected users | Local / single container; budget TBD | Open | SQLite single instance; no cloud cost in MVP. |
| D9 | Live-data requirement | Deferred (LATER) | Deferred | No live feed connected; UI says so. |
| D10 | Languages | English first | Decided (MVP) | Unicode + UTC storage + timezone display in place; i18n is P2. |
| D11 | Authentication | Own accounts (argon2id + HttpOnly session cookie) | Decided (MVP) | MFA and email verification not implemented; listed as next steps. |
| D12 | Model promotion approvers | Admin only; two-person rule when another admin exists; single-admin exception logged | Decided | Implemented in `services/models.ts`. |
| D13 | Data retention | Account deletion removes login, sessions and uploaded dataset rows; immutable predictions retained; uploads deletable by owner | Decided (MVP) | Formal retention schedule needs legal review. |
| D14 | Stack for this environment | Bun + TypeScript + SQLite + vanilla JS instead of Python/FastAPI/PostgreSQL/Next.js | Decided | Only Bun is installed in the build environment. See `docs/architecture.md` §2. |

## First-sport data-readiness test (Section 9.2)

| Criterion (weight) | Football (Premier League) | Cricket T20 |
| --- | --- | --- |
| Historical depth (20%) | 5 — 21 seasons, 7,980 matches, directly downloadable | 4 — Cricsheet has ball-by-ball data, but needs parsing and entity extraction |
| Completeness (20%) | 4 — results and shots; no lineups/xG | 4 — full ball-by-ball, but weather/pitch data missing |
| Licence suitability for free/open MVP (20%) | 5 — PDDL-1.0 mirror is open | 4 — Cricsheet open licence (verify terms) |
| Venue/lineup data (10%) | 2 — venue not in dataset, lineups absent | 4 — venue in match metadata |
| Cost (10%) | 5 — free | 5 — free |
| Ease of entity mapping (10%) | 5 — 44 team names, clean season files | 3 — many teams, formats, player-level entities |
| Matches per season (10%) | 4 — 380 | 3 — format-dependent (T20 leagues vary) |
| **Weighted score** | **4.3** | **3.9** |

**Outcome:** build the football engine first. Recorded in `README.md` and the Model Intelligence page.

## Phase 0 / compliance notes

* Business model: free analytics product using open data, no monetisation, no advertising.
* Legal review: not performed. Terms, Privacy, Disclaimer and Responsible Use pages are templates and must be reviewed by qualified counsel before any public or commercial launch.
* Licence register: started and stored in the database + `docs/licence-register.md`.
* Jurisdictions to list and geo-restriction rules: open.
* Data-readiness scoring sheet: recorded above.
* Budget: zero infra cost for local MVP; provider API caps not applicable (no paid API).
* Data protection: no analytics trackers, no third-party runtime calls, session cookie only. DPDP/GDPR review open.

## Risk register (inherited from specification, MVP status)

| ID | Risk | Mitigation status in MVP |
| --- | --- | --- |
| R1 | Data licensing blocks use | Open PDDL-1.0 data; register in app; verify before commercial launch |
| R2 | Legal / gambling exposure | No betting features, age gate, disclaimers, legal pages (templates) |
| R3 | Models fail to beat baseline | Baseline-first; baseline ships if no candidate beats it on test RPS with CI excluding 0 |
| R4 | Temporal leakage | As-of features, prior-only Poisson fit, leakage tests, serving cutoff |
| R5 | Provider outage | Adapter + provider status + health check; raw files allow offline setup; manual upload fallback |
| R6 | Scope creep | MVP tagged features only; planned engines listed without content |
| R7 | Entity mapping errors | Explicit alias table, normalisation, stable IDs (steward review queue not yet built) |
| R8 | Probabilities read as guarantees | Wording standards, calibration display, disclaimers, age gate |
| R9 | Drift unnoticed | Manual checks in Model Intelligence; automated monitoring is P2 |
| R10 | Security incident | Hashing, RBAC, audit log, upload validation, headers, rate limits; pen test not done |
| R11 | Costs exceed budget | Local SQLite MVP; no paid APIs |
| R12 | AI Analyst hallucination | AI Analyst not in MVP (P2); tool-only design planned |
| R13 | Small samples | Cold-start rules, refusal, low-data warnings, sample sizes displayed |
| R14 | Key-person dependency | Documentation, architecture notes, runbook |
| R15 | Rule/format changes | Season boundaries reset Elo partially; formats separation designed for P2 cricket |
