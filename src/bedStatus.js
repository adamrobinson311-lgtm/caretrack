// bedStatus.js — one definition of Per Bed audit status, shared by App.jsx
// and the PDF / Excel / PowerPoint exports (v4.5).
//
// A bed counts as AUDITED once the rep records anything on it: a YES/NO tap
// (_touched / _q = "1" / _a = "1"), a per-metric N/A, or ALL NO.
// A bed with nothing recorded is NOT AUDITED and is excluded from totals,
// exactly like a bed marked N/A. On an audited bed, a metric left untapped
// still counts as NO (the red ✗ default is the rep's answer).
//
// The SQL in backfill_untouched_beds.sql applies the same rule to stored
// sessions. Change one, change both.

const truthy = (v) => v === true || v === "true";

export const bedHasAnswer = (bed) =>
  !!bed && Object.keys(bed).some(k =>
    (k.endsWith("_touched") && truthy(bed[k])) ||
    (k.endsWith("_q") && String(bed[k]) === "1") ||
    (k.endsWith("_a") && String(bed[k]) === "1") ||
    (k.endsWith("_na") && truthy(bed[k])));

export const isBedCounted    = (bed) => !!bed && !bed.na && bedHasAnswer(bed);
export const isBedNotAudited = (bed) => !!bed && !bed.na && !bedHasAnswer(bed);

// "PT beds audited": audited beds that feed at least one metric's denominator.
// A bed with every metric individually marked N/A is left out, the same as a
// bed marked N/A as a whole.
const feedsAnyMetric = (bed) => Object.keys(bed).some(k =>
  k.endsWith("_a") && !truthy(bed[`${k.slice(0, -2)}_na`]));
export const countedBeds = (bedData) =>
  Array.isArray(bedData) ? bedData.filter(b => isBedCounted(b) && feedsAnyMetric(b)).length : 0;

// Bed-level status for export rows: "Audited" | "N/A" | "Not audited"
export const bedStatus = (bed) =>
  bed?.na ? "N/A" : bedHasAnswer(bed) ? "Audited" : "Not audited";

// One metric's result on one bed: "YES" | "NO" | "N/A" | "—" (not audited)
// | null when the metric was never part of this bed (e.g. a Kaiser metric on a
// non-Kaiser bed) — render null as an empty cell.
export const bedResult = (bed, metricId) => {
  if (!bed) return null;
  if (bed.na) return "N/A";
  if (!bedHasAnswer(bed)) return "—";
  if (!(`${metricId}_a` in bed) && !(`${metricId}_na` in bed)) return null;
  if (truthy(bed[`${metricId}_na`])) return "N/A";
  return String(bed[`${metricId}_a`]) === "1" ? "YES" : "NO";
};

export const NOT_AUDITED_NOTE =
  "— = bed not audited (nothing recorded); excluded from totals, like N/A beds.";
