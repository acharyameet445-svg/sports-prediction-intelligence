// Entity resolution helpers (stable internal IDs, alias matching, normalisation).
// New provider names are mapped through an explicit alias table. Unknown names are
// created as new entities and recorded in the audit log by the ingestion service.

export function normalizeName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(fc|afc|cf|sc|ac|club|football club)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Canonical names are the names used by the open dataset (football-data.co.uk style).
export const TEAM_ALIASES: Record<string, string> = {
  "manchester united": "Man United",
  "manchester city": "Man City",
  "newcastle united": "Newcastle",
  "nottingham forest": "Nott'm Forest",
  "wolverhampton": "Wolves",
  "wolverhampton wanderers": "Wolves",
  "tottenham hotspur": "Tottenham",
  "west ham united": "West Ham",
  "brighton and hove albion": "Brighton",
  "brighton & hove albion": "Brighton",
  "leeds united": "Leeds",
  "leicester city": "Leicester",
  "norwich city": "Norwich",
  "cardiff city": "Cardiff",
  "hull city": "Hull",
  "stoke city": "Stoke",
  "swansea city": "Swansea",
  "west bromwich albion": "West Brom",
  "sheffield united": "Sheffield United",
  "luton town": "Luton",
  "ipswich town": "Ipswich",
  "sunderland": "Sunderland",
  "bournemouth": "Bournemouth",
  "afc bournemouth": "Bournemouth",
  "coventry city": "Coventry",
};

export function resolveTeamName(providerName: string): string {
  const key = normalizeName(providerName);
  if (TEAM_ALIASES[key]) return TEAM_ALIASES[key];
  return providerName.trim().replace(/\s+/g, " ");
}
