// National network benchmark — de-identified participation counts.
// Counts are rounded DOWN to their leading digit ("47" -> "40+", "3,612" -> "3,000+")
// so exact network size is never shown. Must match public.ct_tier() in SQL.

export const tierLabel = (n) => {
  if (!n || n < 1) return null;
  if (n < 10) return "fewer than 10";
  const mag = Math.pow(10, Math.floor(Math.log10(n)));
  return `${(Math.floor(n / mag) * mag).toLocaleString("en-US")}+`;
};

const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();

// Used where full session rows are available (scheduled-report PDF route).
// Returns null when rows carry no hospital field (the in-app metric-only fetch).
export const computeNetworkStats = (sessions) => {
  if (!Array.isArray(sessions) || sessions.length === 0) return null;
  const rows = sessions.filter(s => s && norm(s.hospital));
  if (rows.length === 0) return null;
  const hospitals = new Set(rows.map(s => norm(s.hospital)));
  const units = new Set(rows.map(s => `${norm(s.hospital)}|${norm(s.location)}`));
  return { hospitals: tierLabel(hospitals.size), units: tierLabel(units.size), audits: tierLabel(rows.length) };
};

export const NETWORK_LABEL = "National network average";

export const networkFootnote = (stats) => {
  if (!stats || !stats.hospitals) return `${NETWORK_LABEL}: pooled results from all participating hospitals nationwide.`;
  return `${NETWORK_LABEL}: pooled results from ${stats.hospitals} participating hospitals, ${stats.units} units and ${stats.audits} audits nationwide.`;
};
