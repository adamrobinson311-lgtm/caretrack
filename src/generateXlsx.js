import * as XLSX from "xlsx";
import { bedStatus, bedResult, NOT_AUDITED_NOTE } from "./bedStatus.js";

const METRICS = [
  { id: "matt_applied", label: "Matt Applied" },
  { id: "wedges_applied", label: "Wedges Applied" },
  { id: "turning_criteria", label: "Turning & Repositioning" },
  { id: "matt_proper", label: "Matt Applied Properly" },
  { id: "wedges_in_room", label: "Wedges in Room" },
  { id: "wedge_offload", label: "Proper Wedge Offloading" },
  { id: "air_supply", label: "Air Supply in Room" },
];

const MAYO_METRICS = [
  { id: "air_reposition", label: "Air Used to Reposition Patient" },
];

const KAISER_METRICS = [
  { id: "heel_boots", label: "Heel Boots On" },
  { id: "turn_clock", label: "Turn Clock" },
];
const KAISER_SOUTH_SAC_METRICS = [
  { id: "air_supply_connected", label: "Air Supply Connected" },
];
const isMayo   = (hospital) => hospital && hospital.toLowerCase().includes("mayo");
const isKaiser = (hospital) => hospital && hospital.toLowerCase().includes("kaiser");
const isKaiserSouthSac = (hospital) => isKaiser(hospital) && hospital.toLowerCase().includes("south sac");
const getMetrics = (hospital) => [
  ...METRICS,
  ...(isMayo(hospital)   ? MAYO_METRICS   : []),
  ...(isKaiser(hospital) ? KAISER_METRICS : []),
  ...(isKaiserSouthSac(hospital) ? KAISER_SOUTH_SAC_METRICS : []),
];

const pct = (n, d) => {
  const nv = parseFloat(n), dv = parseFloat(d);
  if (!dv || isNaN(nv) || isNaN(dv)) return null;
  return Math.round((nv / dv) * 100);
};


const pooledRate = (entries, metricId) => {
  let num = 0, den = 0;
  for (const e of entries) {
    const n = parseFloat(e[`${metricId}_num`]), d = parseFloat(e[`${metricId}_den`]);
    if (!isNaN(n) && !isNaN(d) && d > 0) { num += n; den += d; }
  }
  return den > 0 ? Math.round((num / den) * 100) : null;
};

const pooledOverall = (entries, metrics) => {
  let num = 0, den = 0;
  for (const m of metrics) for (const e of entries) {
    const n = parseFloat(e[`${m.id}_num`]), d = parseFloat(e[`${m.id}_den`]);
    if (!isNaN(n) && !isNaN(d) && d > 0) { num += n; den += d; }
  }
  return den > 0 ? Math.round((num / den) * 100) : null;
};
const today = () => new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

// Builds the workbook without saving it, so the scheduled-report route
// (Node, no browser) can attach it to an email. periodLabel is optional.
export function buildXlsxWorkbook(entries, hospitalFilter = "", preparedBy = "", periodLabel = "") {
  const wb = XLSX.utils.book_new();
  wb.Props = {
    Title: "CareTrack Bedside Practice Audit Report",
    Author: preparedBy || "HoverTech CareTrack",
    CreatedDate: new Date(),
  };

  // Determine if any entries are from Mayo hospitals — include Mayo metric in summary if so
  const hasMayo   = entries.some(e => isMayo(e.hospital));
  const hasKaiser = entries.some(e => isKaiser(e.hospital));
  const hasKaiserSouthSac = entries.some(e => isKaiserSouthSac(e.hospital));
  const summaryMetrics = [
    ...METRICS,
    ...(hasMayo   ? MAYO_METRICS   : []),
    ...(hasKaiser ? KAISER_METRICS : []),
    ...(hasKaiserSouthSac ? KAISER_SOUTH_SAC_METRICS : []),
  ];

  // ── SHEET 1: SUMMARY ──────────────────────────────────────────────────────
  const summaryData = [];

  summaryData.push(["CareTrack — Bedside Practice Audit Report"]);
  summaryData.push([`Generated: ${today()}`]);
  if (preparedBy) summaryData.push([`Prepared by: ${preparedBy}`]);
  if (hospitalFilter && hospitalFilter !== "All") summaryData.push([`Hospital Filter: ${hospitalFilter}`]);
  if (periodLabel) summaryData.push([`Period: ${periodLabel}`]);
  summaryData.push([`Total Sessions: ${entries.length}`]);
  summaryData.push([]);

  // Overall average
  const overallAvg = pooledOverall(entries, summaryMetrics);
  summaryData.push(["OVERALL AVERAGE COMPLIANCE", overallAvg !== null ? `${overallAvg}%` : "—"]);
  summaryData.push([]);

  // Per-metric summary
  summaryData.push(["METRIC", "AVERAGE", "SESSIONS WITH DATA", "NUMERATOR TOTAL", "DENOMINATOR TOTAL"]);
  summaryMetrics.forEach(m => {
    // Same inclusion rule as pooledRate(): a session counts only when both
    // values parse and the denominator is above zero. Using one rule for the
    // count, the totals and the average means NUMERATOR TOTAL / DENOMINATOR
    // TOTAL always equals the AVERAGE column a reader sees beside them.
    // (A `vals` array used to supply the count; it was removed when the
    // average moved to pooling, which left a ReferenceError that broke every
    // Excel export.)
    const withData = entries.filter(e => {
      const n = parseFloat(e[`${m.id}_num`]), d = parseFloat(e[`${m.id}_den`]);
      return !isNaN(n) && !isNaN(d) && d > 0;
    });
    const avg = pooledRate(entries, m.id);
    const numTotal = withData.reduce((s, e) => s + parseFloat(e[`${m.id}_num`]), 0);
    const denTotal = withData.reduce((s, e) => s + parseFloat(e[`${m.id}_den`]), 0);
    summaryData.push([m.label, avg !== null ? `${avg}%` : "—", withData.length, numTotal, denTotal]);
  });

  summaryData.push([]);

  // Per-hospital breakdown
  const hospitals = [...new Set(entries.map(e => e.hospital).filter(Boolean))].sort();
  if (hospitals.length > 1) {
    summaryData.push(["HOSPITAL BREAKDOWN"]);
    summaryData.push(["HOSPITAL", "SESSIONS", "OVERALL AVG", ...summaryMetrics.map(m => m.label)]);
    hospitals.forEach(h => {
      const hEntries = entries.filter(e => e.hospital === h);
      const hMetrics = getMetrics(h);
      const hAvg = pooledOverall(hEntries, hMetrics);
      const metricAvgs = summaryMetrics.map(m => {
        const r = pooledRate(hEntries, m.id);
        return r !== null ? `${r}%` : "—";
      });
      summaryData.push([h, hEntries.length, hAvg !== null ? `${hAvg}%` : "—", ...metricAvgs]);
    });
  }

  const summarySheet = XLSX.utils.aoa_to_sheet(summaryData);

  // Column widths for summary
  summarySheet["!cols"] = [
    { wch: 35 }, { wch: 14 }, { wch: 20 }, { wch: 20 }, { wch: 20 },
    { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 },
  ];

  XLSX.utils.book_append_sheet(wb, summarySheet, "Summary");

  // ── SHEET 2: RAW SESSIONS ─────────────────────────────────────────────────
  const headers = [
    "Date", "Submitted At", "Hospital", "Location", "Protocol", "Logged By", "Notes",
    ...summaryMetrics.flatMap(m => [`${m.label} (Num)`, `${m.label} (Den)`, `${m.label} (%)`]),
    "Overall %",
  ];

  const rows = entries.map(e => {
    const entryMetrics = getMetrics(e.hospital);
    const metricCols = summaryMetrics.flatMap(m => {
      // Only show values for metrics relevant to this entry's hospital
      if (!entryMetrics.find(x => x.id === m.id)) return ["—", "—", "—"];
      const num = e[`${m.id}_num`] ?? "";
      const den = e[`${m.id}_den`] ?? "";
      const p = pct(num, den);
      return [num, den, p !== null ? `${p}%` : "—"];
    });
    const overall = pooledOverall([e], entryMetrics);
    return [
      e.date || "", e.created_at ? new Date(e.created_at).toLocaleString("en-US") : "",
      e.hospital || "", e.location || "", e.protocol_for_use || "", e.logged_by || "", e.notes || "",
      ...metricCols, overall !== null ? `${overall}%` : "—",
    ];
  });

  const sessionsSheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);

  // Column widths for sessions
  sessionsSheet["!cols"] = [
    { wch: 12 }, { wch: 20 }, { wch: 28 }, { wch: 20 }, { wch: 20 },
    { wch: 20 }, { wch: 30 },
    ...METRICS.flatMap(() => [{ wch: 8 }, { wch: 8 }, { wch: 10 }]),
    { wch: 12 },
  ];

  // Freeze top row
  sessionsSheet["!freeze"] = { xSplit: "0", ySplit: "1", topLeftCell: "A2", activePane: "bottomLeft" };

  XLSX.utils.book_append_sheet(wb, sessionsSheet, "Raw Sessions");

  // ── SHEET 3: PER BED DETAIL (if any sessions have bed_data) ─────────────
  // One YES / NO / N/A per bed per metric, read from the bed's own answer.
  // The old layout derived a per-bed % from _a/_q, and _q stays "0" until a
  // tap, so untapped metrics showed blank even though the session total
  // counted them as NO. Status column marks beds excluded from totals.
  const bedEntries = entries.filter(e => e.bed_data && Array.isArray(e.bed_data) && e.bed_data.length > 0);
  if (bedEntries.length > 0) {
    const allSessionMetrics = [...new Set(bedEntries.flatMap(e => getMetrics(e.hospital).map(m => m.id)))];
    const allDefs = [...METRICS, ...MAYO_METRICS, ...KAISER_METRICS, ...KAISER_SOUTH_SAC_METRICS];
    const metricLabels = allSessionMetrics.map(id => (allDefs.find(x => x.id === id) || { label: id }).label);
    const bedHeaders = ["Date", "Hospital", "Location", "Bed #", "Room", "Status", ...metricLabels];
    const bedRows = [];
    bedEntries.forEach(e => {
      e.bed_data.forEach((bed, idx) => {
        bedRows.push([
          e.date || "", e.hospital || "", e.location || "", idx + 1, bed.room || "", bedStatus(bed),
          ...allSessionMetrics.map(id => bedResult(bed, id) ?? ""),
        ]);
      });
    });
    bedRows.push([]);
    bedRows.push([`Status "Not audited": ${NOT_AUDITED_NOTE}`]);
    const bedSheet = XLSX.utils.aoa_to_sheet([bedHeaders, ...bedRows]);
    bedSheet["!cols"] = [{ wch: 12 }, { wch: 28 }, { wch: 18 }, { wch: 7 }, { wch: 10 }, { wch: 12 }, ...metricLabels.map(() => ({ wch: 14 }))];
    bedSheet["!freeze"] = { xSplit: "0", ySplit: "1", topLeftCell: "A2", activePane: "bottomLeft" };
    XLSX.utils.book_append_sheet(wb, bedSheet, "Per Bed Detail");
  }

  return wb;
}

// Base64 .xlsx for email attachments
export function xlsxBase64(entries, hospitalFilter = "", preparedBy = "", periodLabel = "") {
  const wb = buildXlsxWorkbook(entries, hospitalFilter, preparedBy, periodLabel);
  return XLSX.write(wb, { type: "base64", bookType: "xlsx" });
}

export function generateXlsx(entries, hospitalFilter = "", preparedBy = "") {
  const wb = buildXlsxWorkbook(entries, hospitalFilter, preparedBy);
  // ── DOWNLOAD ──────────────────────────────────────────────────────────────
  const dateStr = new Date().toISOString().slice(0, 10);
  const hospitalSlug = hospitalFilter && hospitalFilter !== "All"
    ? "_" + hospitalFilter.replace(/[^a-zA-Z0-9]/g, "_").replace(/_+/g, "_")
    : "";
  XLSX.writeFile(wb, `CareTrack_Report${hospitalSlug}_${dateStr}.xlsx`);
}
