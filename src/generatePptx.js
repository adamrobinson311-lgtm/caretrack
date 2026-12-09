// generatePptx v4.0
import pptxgen from "pptxgenjs";
import { bedResult, NOT_AUDITED_NOTE } from "./bedStatus.js";

export async function generatePptx(entries, summary = "", hospitalFilter = "", preparedBy = "", branding = null, chartData = [], mom = null) {
  const pres = new pptxgen();
  pres.layout = "LAYOUT_16x9";
  pres.author = "HoverTech CareTrack";
  pres.title = "Bedside Practice Audit Report";

  const BRAND = {
    primary:   "4F6E77",
    secondary: "678093",
    accent:    "7C5366",
    mid:       "7C7270",
    light:     "DEDAD9",
    bg:        "F5F3F1",
    white:     "FFFFFF",
    ink:       "2A2624",
    inkLight:  "7C7270",
    green:     "3A7D5C",
    amber:     "8A6A2A",
    red:       "9E3A3A",
  };

  // Apply branding accent if provided — convert hex to 6-char string for pptxgenjs
  const brandPrimary = branding?.accentColor ? branding.accentColor.replace("#","") : BRAND.primary;

  const METRICS = [
    { id: "matt_applied",     label: "Matt Applied" },
    { id: "wedges_applied",   label: "Wedges Applied" },
    { id: "turning_criteria", label: "Turning & Repositioning" },
    { id: "matt_proper",      label: "Matt Applied Properly" },
    { id: "wedges_in_room",   label: "Wedges in Room" },
    { id: "wedge_offload",    label: "Proper Wedge Offloading" },
    { id: "air_supply",       label: "Air Supply in Room" },
  ];

  const MAYO_METRICS = [{ id: "air_reposition", label: "Air Used to Reposition Patient" }];
  const KAISER_METRICS = [
    { id: "heel_boots", label: "Heel Boots" },
    { id: "turn_clock", label: "Turn Clock" },
  ];
  const isMayo   = (hospital) => hospital && hospital.toLowerCase().includes("mayo");
  const isKaiser = (hospital) => hospital && hospital.toLowerCase().includes("kaiser");
  const getMetrics = (hospital) => {
    let m = [...METRICS];
    if (isMayo(hospital))   m = [...m, ...MAYO_METRICS];
    if (isKaiser(hospital)) m = [...m, ...KAISER_METRICS];
    return m;
  };
  const hasMayo   = entries.some(e => isMayo(e.hospital));
  const hasKaiser = entries.some(e => isKaiser(e.hospital));
  // Matches generatePdf.js — the PowerPoint previously omitted the Kaiser
  // metrics entirely, so a Kaiser report's overall percentage disagreed with
  // the PDF's for the same data.
  const summaryMetrics = [...METRICS, ...(hasMayo ? MAYO_METRICS : []), ...(hasKaiser ? KAISER_METRICS : [])];

  const pct = (n, d) => {
    const nv = parseFloat(n), dv = parseFloat(d);
    if (!dv || isNaN(nv) || isNaN(dv)) return null;
    return Math.round((nv / dv) * 100);
  };

// Pooled compliance rate: sum numerators and denominators across sessions,
// then divide ONCE. The old code averaged per-session percentages, which
// weights a 4-patient session the same as a 30-patient one and drifts off the
// true rate (8 of 16 patients with air = 50%, not the 54% averaging produced).
const pooledRate = (entries, metricId) => {
  let num = 0, den = 0;
  for (const e of entries) {
    const n = parseFloat(e[`${metricId}_num`]), d = parseFloat(e[`${metricId}_den`]);
    if (!isNaN(n) && !isNaN(d) && d > 0) { num += n; den += d; }
  }
  return den > 0 ? Math.round((num / den) * 100) : null;
};

// Pooled overall across several metrics: pool every metric's num/den together.
const pooledOverall = (entries, metrics) => {
  let num = 0, den = 0;
  for (const m of metrics) for (const e of entries) {
    const n = parseFloat(e[`${m.id}_num`]), d = parseFloat(e[`${m.id}_den`]);
    if (!isNaN(n) && !isNaN(d) && d > 0) { num += n; den += d; }
  }
  return den > 0 ? Math.round((num / den) * 100) : null;
};

  const pctColor = (v) => {
    if (v === null) return BRAND.inkLight;
    if (v >= 90) return BRAND.green;
    if (v >= 70) return BRAND.amber;
    return BRAND.red;
  };

  const avgMetrics = summaryMetrics.map(m => {
    return { ...m, avg: pooledRate(entries, m.id) };
  }).sort((a, b) => {
    const rank = (v) => v === null ? 3 : v >= 90 ? 0 : v >= 70 ? 1 : 2;
    return rank(a.avg) - rank(b.avg);
  });

  const hospitals = [...new Set(entries.map(e => e.hospital).filter(Boolean))].sort();
  const today = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });

  const addSectionLabel = (slide, text) => {
    slide.addShape(pres.shapes.RECTANGLE, { x: 0, y: 0, w: 0.22, h: 5.625, fill: { color: brandPrimary }, line: { color: brandPrimary } });
    slide.addText(text, { x: 0.38, y: 0.28, w: 9.3, h: 0.35, fontSize: 9, fontFace: "Calibri", color: brandPrimary, charSpacing: 3, bold: true, margin: 0 });
  };

  // ── SLIDE 1: TITLE ────────────────────────────────────────────────────────
  const s1 = pres.addSlide();
  s1.background = { color: brandPrimary };
  s1.addShape(pres.shapes.RECTANGLE, { x: 6.8, y: 0, w: 3.2, h: 5.625, fill: { color: "416069" }, line: { color: "416069" } });
  s1.addShape(pres.shapes.RECTANGLE, { x: 9.6, y: 0, w: 0.4, h: 5.625, fill: { color: BRAND.accent }, line: { color: BRAND.accent } });
  s1.addText("Bedside Practice", { x: 0.55, y: 1.3, w: 6.0, h: 0.8, fontSize: 44, fontFace: "Georgia", color: BRAND.white, bold: true, margin: 0 });
  s1.addText("Audit Report", { x: 0.55, y: 2.05, w: 6.0, h: 0.8, fontSize: 44, fontFace: "Georgia", color: BRAND.light, bold: false, italic: true, margin: 0 });
  s1.addText("Pressure injury prevention & safe patient handling", { x: 0.55, y: 2.92, w: 6.0, h: 0.32, fontSize: 14, fontFace: "Calibri", color: "A8C8D0", margin: 0 });
  s1.addShape(pres.shapes.RECTANGLE, { x: 0.55, y: 3.32, w: 2.5, h: 0.04, fill: { color: "7CA8B4" }, line: { color: "7CA8B4" } });
  s1.addText(`Generated ${today}`, { x: 0.55, y: 3.48, w: 6.0, h: 0.3, fontSize: 12, fontFace: "Calibri", color: "A8C8D0", margin: 0 });
  s1.addText(`${entries.length} units audited${hospitals.length > 1 ? `  ·  ${hospitals.length} facilities` : ""}`, { x: 0.55, y: 3.8, w: 6.0, h: 0.3, fontSize: 12, fontFace: "Calibri", color: "A8C8D0", margin: 0 });
  // The facility list was a single 0.3in-tall line, so a long roster clipped.
  // Cap the roster and let the remainder collapse into a count.
  const titleMax = 8;
  const titleList = hospitals.length === 0
    ? "All Hospitals"
    : hospitals.slice(0, titleMax).join("  ·  ") + (hospitals.length > titleMax ? `  ·  +${hospitals.length - titleMax} more` : "");
  s1.addText(titleList, { x: 0.55, y: 4.12, w: 6.0, h: 0.6, fontSize: hospitals.length > 4 ? 9 : 12, fontFace: "Calibri", color: "A8C8D0", valign: "top", margin: 0 });
  if (preparedBy) s1.addText(`Prepared by ${preparedBy}`, { x: 0.55, y: 4.8, w: 6.0, h: 0.3, fontSize: 12, fontFace: "Calibri", color: "7CA8B4", margin: 0 });
  s1.addText("HOVERTECH", { x: 6.95, y: 1.9, w: 2.5, h: 0.45, fontSize: 20, fontFace: "Georgia", color: BRAND.white, bold: true, align: "center", margin: 0 });
  s1.addText("an Etac Company", { x: 6.95, y: 2.38, w: 2.5, h: 0.28, fontSize: 11, fontFace: "Calibri", color: "A8C8D0", italic: true, align: "center", margin: 0 });
  s1.addText("CARETRACK", { x: 6.95, y: 4.8, w: 2.5, h: 0.3, fontSize: 9, fontFace: "Calibri", color: "7CA8B4", align: "center", charSpacing: 4, margin: 0 });

  // ── SLIDE 2: COMPLIANCE SUMMARY ───────────────────────────────────────────
  const s2 = pres.addSlide();
  s2.background = { color: BRAND.bg };
  addSectionLabel(s2, "COMPLIANCE SUMMARY");
  s2.addText("Average Compliance by Metric", { x: 0.38, y: 0.68, w: 9.3, h: 0.5, fontSize: 24, fontFace: "Georgia", color: BRAND.ink, bold: true, margin: 0 });
  s2.addText(`Across all ${entries.length} logged sessions`, { x: 0.38, y: 1.18, w: 9.3, h: 0.28, fontSize: 12, fontFace: "Calibri", color: BRAND.inkLight, margin: 0 });

  // Card geometry scales with the metric count. At the fixed 1.26in width, nine
  // metrics (Kaiser) ran 2.4in past the right edge of the slide.
  const cardGap = 0.08;
  const cardW = Math.min(1.26, (9.3 - (avgMetrics.length - 1) * cardGap) / Math.max(avgMetrics.length, 1));
  const cardH = 2.8, cardY = 1.62;
  const tight = cardW < 1.1;
  const labelSize = tight ? 7.5 : 9;
  const valueSize = tight ? 20 : 26;
  const iconW = tight ? 0.36 : 0.45;

  // SVG icon data URIs for each metric — rendered as images on cards
  const ICON_SVGS = {
    matt_applied: (col) => `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"><rect x="2" y="7" width="20" height="10" rx="2.5" stroke="${col}" stroke-width="1.6"/><line x1="8" y1="7" x2="8" y2="17" stroke="${col}" stroke-width="1" stroke-opacity="0.4"/><line x1="16" y1="7" x2="16" y2="17" stroke="${col}" stroke-width="1" stroke-opacity="0.4"/><line x1="2" y1="12" x2="22" y2="12" stroke="${col}" stroke-width="1" stroke-opacity="0.4"/><circle cx="18.5" cy="6.5" r="4" fill="${col}"/><polyline points="16.2,6.5 18,8.2 21,5" stroke="white" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    wedges_applied: (col) => `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"><path d="M2 19 L7 10 L12 19 Z" stroke="${col}" stroke-width="1.4" stroke-linejoin="round"/><path d="M12 19 L17 10 L22 19 Z" stroke="${col}" stroke-width="1.4" stroke-linejoin="round"/><line x1="2" y1="19" x2="22" y2="19" stroke="${col}" stroke-width="1.4" stroke-linecap="round"/><circle cx="19" cy="7" r="4" fill="${col}"/><polyline points="16.8,7 18.5,8.8 21.5,5.2" stroke="white" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    turning_criteria: (col) => `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="10" r="8.5" stroke="${col}" stroke-width="1.5"/><line x1="12" y1="10" x2="12" y2="5.5" stroke="${col}" stroke-width="1.4" stroke-linecap="round"/><line x1="12" y1="10" x2="15.5" y2="12" stroke="${col}" stroke-width="1.4" stroke-linecap="round"/><circle cx="12" cy="10" r="1" fill="${col}"/><circle cx="12" cy="17" r="3" fill="white" stroke="${col}" stroke-width="1.4"/><path d="M7 24 Q7 21 12 21 Q17 21 17 24" stroke="${col}" stroke-width="1.5" stroke-linecap="round" fill="white"/><line x1="8.5" y1="20.2" x2="15.5" y2="20.2" stroke="white" stroke-width="1.5"/></svg>`,
    matt_proper: (col) => `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"><rect x="1" y="5" width="17" height="14" rx="2" stroke="${col}" stroke-width="1.4"/><line x1="9.5" y1="9" x2="9.5" y2="15" stroke="${col}" stroke-width="1.2" stroke-linecap="round"/><line x1="6.5" y1="12" x2="12.5" y2="12" stroke="${col}" stroke-width="1.2" stroke-linecap="round"/><polyline points="8.2,10.2 9.5,9 10.8,10.2" stroke="${col}" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/><polyline points="8.2,13.8 9.5,15 10.8,13.8" stroke="${col}" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/><polyline points="7.8,10.7 6.5,12 7.8,13.3" stroke="${col}" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/><polyline points="11.2,10.7 12.5,12 11.2,13.3" stroke="${col}" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/><path d="M19 2 L23 4 L23 8 Q23 11.5 19 13 Q15 11.5 15 8 L15 4 Z" stroke="${col}" stroke-width="1.3" fill="white" stroke-linejoin="round"/><polyline points="17.2,7.5 18.8,9.2 21.2,5.8" stroke="${col}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    wedges_in_room: (col) => `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"><path d="M12 2 C8.5 2 6 4.8 6 8 C6 12.5 12 20 12 20 C12 20 18 12.5 18 8 C18 4.8 15.5 2 12 2 Z" stroke="${col}" stroke-width="1.4" stroke-linejoin="round"/><path d="M8.5 10 L12 5.5 L15.5 10 Z" stroke="${col}" stroke-width="1.2" stroke-linejoin="round" fill="${col}"/><line x1="8.5" y1="10" x2="15.5" y2="10" stroke="${col}" stroke-width="1.2" stroke-linecap="round"/></svg>`,
    wedge_offload: (col) => `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"><circle cx="3.5" cy="5" r="2.2" stroke="${col}" stroke-width="1.3"/><rect x="7" y="3" width="14" height="4" rx="2" stroke="${col}" stroke-width="1.3"/><path d="M18.5 5 Q17 3.6 15.5 5 Q17 6.4 18.5 5" stroke="${col}" stroke-width="0.9" stroke-linecap="round"/><path d="M1 15 L1 17 L8 17 L8 13 Z" stroke="${col}" stroke-width="1.3" stroke-linejoin="round"/><path d="M10 16.5 L10 14 M11.2 16.5 L11.2 13.5 M12.4 16.5 L12.4 14 M13.6 16.5 L13.6 14.5" stroke="${col}" stroke-width="0.9" stroke-linecap="round"/><path d="M10 16.5 Q9.5 18 10 18.5 L13.6 18.5 Q14.2 18 13.6 16.5" stroke="${col}" stroke-width="1" stroke-linejoin="round"/><path d="M15 13 L15 17 L22 17 L22 15 Z" stroke="${col}" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
    air_supply: (col) => `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"><path d="M3 20 L3 4 L21 4 L21 20" stroke="${col}" stroke-width="1.6" stroke-linecap="round"/><line x1="2" y1="20" x2="22" y2="20" stroke="${col}" stroke-width="1.6" stroke-linecap="round"/><path d="M6 10 Q8.5 7.5 11 10 Q13.5 12.5 16 10 Q18.5 7.5 20 10" stroke="${col}" stroke-width="1.5" stroke-linecap="round"/><path d="M6 15 Q8.5 12.5 11 15 Q13.5 17.5 16 15 Q18.5 12.5 20 15" stroke="${col}" stroke-width="1.5" stroke-linecap="round"/><circle cx="19" cy="4" r="4" fill="${col}"/><polyline points="16.8,4 18.5,5.8 21.5,2.2" stroke="white" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    heel_boots: (col) => `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"><path d="M8 2 L8 11 Q8 14 5 15.5 L3 16.5 Q2 17 2 18.2 L2 20 L16 20 L16 16 Q16 13 13 11.5 L13 2 Z" stroke="${col}" stroke-width="1.4" stroke-linejoin="round"/><line x1="8" y1="7" x2="13" y2="7" stroke="${col}" stroke-width="1" stroke-opacity="0.5"/><line x1="4" y1="20" x2="16" y2="20" stroke="${col}" stroke-width="1.5" stroke-linecap="round"/><circle cx="19" cy="5" r="4" fill="${col}"/><polyline points="16.8,5 18.5,6.8 21.5,3.2" stroke="white" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    turn_clock: (col) => `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="${col}" stroke-width="1.5"/><line x1="12" y1="12" x2="12" y2="6.5" stroke="${col}" stroke-width="1.5" stroke-linecap="round"/><line x1="12" y1="12" x2="16" y2="14" stroke="${col}" stroke-width="1.5" stroke-linecap="round"/><circle cx="12" cy="12" r="1.1" fill="${col}"/><line x1="12" y1="2.4" x2="12" y2="4" stroke="${col}" stroke-width="1.2" stroke-linecap="round"/><line x1="21.6" y1="12" x2="20" y2="12" stroke="${col}" stroke-width="1.2" stroke-linecap="round"/><line x1="12" y1="21.6" x2="12" y2="20" stroke="${col}" stroke-width="1.2" stroke-linecap="round"/><line x1="2.4" y1="12" x2="4" y2="12" stroke="${col}" stroke-width="1.2" stroke-linecap="round"/></svg>`,
  };

  const svgToDataUri = (svg) => `data:image/svg+xml;base64,${btoa(svg)}`;

  avgMetrics.forEach((m, i) => {
    const cx = 0.38 + i * (cardW + cardGap);
    const col = pctColor(m.avg);
    const hexCol = `#${col}`;
    s2.addShape(pres.shapes.RECTANGLE, { x: cx, y: cardY, w: cardW, h: cardH, fill: { color: BRAND.white }, line: { color: BRAND.light }, shadow: { type: "outer", color: "000000", blur: 4, offset: 1, angle: 135, opacity: 0.08 } });
    s2.addShape(pres.shapes.RECTANGLE, { x: cx, y: cardY, w: cardW, h: 0.12, fill: { color: col }, line: { color: col } });
    // Icon
    if (ICON_SVGS[m.id]) {
      s2.addImage({ data: svgToDataUri(ICON_SVGS[m.id](hexCol)), x: cx + (cardW - iconW) / 2, y: cardY + 0.16, w: iconW, h: iconW });
    }
    s2.addText(m.label, { x: cx + 0.06, y: cardY + 0.68, w: cardW - 0.12, h: 0.56, fontSize: labelSize, fontFace: "Calibri", color: BRAND.inkLight, align: "center", margin: 0 });
    s2.addText(m.avg !== null ? `${m.avg}%` : "—", { x: cx + 0.03, y: cardY + 1.22, w: cardW - 0.06, h: 0.65, fontSize: valueSize, fontFace: "Georgia", color: m.avg !== null ? col : BRAND.inkLight, bold: true, align: "center", margin: 0 });
    s2.addShape(pres.shapes.RECTANGLE, { x: cx + 0.1, y: cardY + 1.95, w: cardW - 0.2, h: 0.14, fill: { color: BRAND.light }, line: { color: BRAND.light } });
    if (m.avg !== null) {
      const barW = Math.max(0.04, ((cardW - 0.2) * m.avg) / 100);
      s2.addShape(pres.shapes.RECTANGLE, { x: cx + 0.1, y: cardY + 1.95, w: barW, h: 0.14, fill: { color: col }, line: { color: col } });
    }
    const status = m.avg === null ? "N/A" : m.avg >= 90 ? "ON TARGET" : m.avg >= 70 ? "MONITOR" : "NEEDS ATTENTION";
    s2.addText(status, { x: cx + 0.03, y: cardY + 2.25, w: cardW - 0.06, h: 0.25, fontSize: tight ? 6 : 7, fontFace: "Calibri", color: m.avg !== null ? col : BRAND.inkLight, align: "center", bold: true, charSpacing: tight ? 0 : 1, margin: 0 });
  });
  [["90%+", BRAND.green, "On Target"], ["70-89%", BRAND.amber, "Monitor"], ["< 70%", BRAND.red, "Needs Attention"]].forEach(([range, color, label], i) => {
    const lx = 0.38 + i * 3.1;
    s2.addShape(pres.shapes.RECTANGLE, { x: lx, y: 5.1, w: 0.18, h: 0.18, fill: { color }, line: { color } });
    s2.addText(`${range} — ${label}`, { x: lx + 0.25, y: 5.08, w: 2.6, h: 0.22, fontSize: 9, fontFace: "Calibri", color: BRAND.inkLight, margin: 0 });
  });

  // ── SLIDE 3: TREND CHART ──────────────────────────────────────────────────
  const s3 = pres.addSlide();
  s3.background = { color: BRAND.bg };
  addSectionLabel(s3, "COMPLIANCE TRENDS");
  s3.addText("Metric Performance Overview", { x: 0.38, y: 0.68, w: 9.3, h: 0.5, fontSize: 24, fontFace: "Georgia", color: BRAND.ink, bold: true, margin: 0 });
  s3.addText("Average compliance percentage per metric", { x: 0.38, y: 1.18, w: 9.3, h: 0.28, fontSize: 12, fontFace: "Calibri", color: BRAND.inkLight, margin: 0 });
  s3.addChart(pres.charts.BAR, [{ name: "Avg Compliance %", labels: avgMetrics.map(m => m.label), values: avgMetrics.map(m => m.avg ?? 0) }], {
    x: 0.38, y: 1.55, w: 9.3, h: 3.7, barDir: "col",
    chartColors: avgMetrics.map(m => pctColor(m.avg)),
    chartArea: { fill: { color: BRAND.white } },
    plotArea: { fill: { color: BRAND.white } },
    catAxisLabelColor: BRAND.inkLight, valAxisLabelColor: BRAND.inkLight,
    catAxisLabelFontSize: 9, valAxisLabelFontSize: 9,
    valAxisMaxVal: 100, valAxisMinVal: 0,
    valGridLine: { color: "E8E4E0", size: 0.5 }, catGridLine: { style: "none" },
    showValue: true, dataLabelColor: BRAND.ink, dataLabelFontSize: 10, dataLabelFontBold: true,
    showLegend: false,
  });
  [["90%+ Target", BRAND.green, 0.38], ["70-89% Monitor", BRAND.amber, 2.7], ["<70% Needs Attention", BRAND.red, 5.1]].forEach(([label, color, lx]) => {
    s3.addShape(pres.shapes.RECTANGLE, { x: lx, y: 5.3, w: 0.14, h: 0.14, fill: { color }, line: { color } });
    s3.addText(label, { x: lx + 0.2, y: 5.28, w: 2.2, h: 0.18, fontSize: 9, fontFace: "Calibri", color: BRAND.inkLight, margin: 0 });
  });

  // ── SLIDE: MONTH-OVER-MONTH ───────────────────────────────────────────────
  if (mom?.hasData) {
    const sMom = pres.addSlide();
    sMom.background = { color: BRAND.bg };
    addSectionLabel(sMom, mom.isRange ? "PERIOD-OVER-PERIOD COMPARISON" : "MONTH-OVER-MONTH COMPARISON");
    sMom.addText(mom.isRange ? "Period Performance" : "Monthly Performance", { x: 0.38, y: 0.68, w: 9.3, h: 0.5, fontSize: 24, fontFace: "Georgia", color: BRAND.ink, bold: true, margin: 0 });
    sMom.addText(`${mom.lastMonth}  →  ${mom.thisMonth}`, { x: 0.38, y: 1.18, w: 9.3, h: 0.28, fontSize: 12, fontFace: "Calibri", color: BRAND.inkLight, margin: 0 });

    // Summary cards
    const momCards = [
      { label: mom.thisMonth, value: mom.thisAvg !== null ? `${mom.thisAvg}%` : "—", sub: `${mom.thisSessions} sessions`, color: mom.thisAvg !== null ? pctColor(mom.thisAvg) : BRAND.inkLight },
      { label: mom.lastMonth, value: mom.lastAvg !== null ? `${mom.lastAvg}%` : "—", sub: `${mom.lastSessions} sessions`, color: mom.lastAvg !== null ? pctColor(mom.lastAvg) : BRAND.inkLight },
      { label: "Change", value: mom.delta !== null ? `${mom.delta > 0 ? "+" : ""}${mom.delta}%` : "—", sub: mom.isRange ? "vs prior period" : "vs last month", color: mom.delta === null ? BRAND.inkLight : mom.delta > 0 ? BRAND.green : mom.delta < 0 ? BRAND.red : BRAND.inkLight },
    ];

    momCards.forEach((card, i) => {
      const cx = 0.38 + i * 3.2;
      sMom.addShape(pres.shapes.RECTANGLE, { x: cx, y: 1.55, w: 3.0, h: 1.5, fill: { color: BRAND.white }, line: { color: BRAND.light } });
      sMom.addShape(pres.shapes.RECTANGLE, { x: cx, y: 1.55, w: 3.0, h: 0.07, fill: { color: card.color }, line: { color: card.color } });
      sMom.addText(card.label, { x: cx, y: 1.65, w: 3.0, h: 0.25, fontSize: 9, fontFace: "Calibri", color: BRAND.inkLight, align: "center", margin: 0 });
      sMom.addText(card.value, { x: cx, y: 1.95, w: 3.0, h: 0.55, fontSize: 28, fontFace: "Georgia", color: card.color, align: "center", bold: true, margin: 0 });
      sMom.addText(card.sub, { x: cx, y: 2.55, w: 3.0, h: 0.25, fontSize: 9, fontFace: "Calibri", color: BRAND.inkLight, align: "center", margin: 0 });
    });

    // Per-metric table
    const momTableHeader = [
      { text: "Metric", options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: 9, fontFace: "Calibri" } },
      { text: mom.lastMonth, options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: 9, fontFace: "Calibri", align: "center" } },
      { text: mom.thisMonth, options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: 9, fontFace: "Calibri", align: "center" } },
      { text: "Change", options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: 9, fontFace: "Calibri", align: "center" } },
      { text: "Trend", options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: 9, fontFace: "Calibri", align: "center" } },
    ];

    const momTableRows = mom.metricDeltas.map((m, idx) => {
      const rowBg = idx % 2 === 0 ? BRAND.white : "F0EDEA";
      const deltaStr = m.delta === null ? "—" : `${m.delta > 0 ? "+" : ""}${m.delta}%`;
      const deltaColor = m.delta === null ? BRAND.inkLight : m.delta > 0 ? BRAND.green : m.delta < 0 ? BRAND.red : BRAND.inkLight;
      const trendStr = m.delta === null ? "—" : m.delta > 0 ? "▲ Improved" : m.delta < 0 ? "▼ Declined" : "→ Unchanged";
      return [
        { text: m.label, options: { fill: { color: rowBg }, color: BRAND.ink, fontSize: 9, fontFace: "Calibri" } },
        { text: m.last !== null ? `${m.last}%` : "—", options: { fill: { color: rowBg }, color: m.last !== null ? pctColor(m.last) : BRAND.inkLight, fontSize: 9, fontFace: "Calibri", align: "center", bold: m.last !== null } },
        { text: m.this !== null ? `${m.this}%` : "—", options: { fill: { color: rowBg }, color: m.this !== null ? pctColor(m.this) : BRAND.inkLight, fontSize: 9, fontFace: "Calibri", align: "center", bold: m.this !== null } },
        { text: deltaStr, options: { fill: { color: rowBg }, color: deltaColor, fontSize: 9, fontFace: "Calibri", align: "center", bold: m.delta !== null } },
        { text: trendStr, options: { fill: { color: rowBg }, color: deltaColor, fontSize: 9, fontFace: "Calibri", align: "center" } },
      ];
    });

    sMom.addTable([momTableHeader, ...momTableRows], {
      x: 0.38, y: 3.2, w: 9.3, rowH: 0.27,
      border: { pt: 0.5, color: BRAND.light },
      colW: [2.8, 1.6, 1.6, 1.3, 2.0],
    });
  }

  // ── SLIDE 4: HOSPITAL COMPARISON (if multiple) ────────────────────────────
  if (hospitals.length > 1) {
    const s4 = pres.addSlide();
    s4.background = { color: BRAND.bg };
    addSectionLabel(s4, "HOSPITAL COMPARISON");
    s4.addText("Performance by Hospital", { x: 0.38, y: 0.68, w: 9.3, h: 0.5, fontSize: 24, fontFace: "Georgia", color: BRAND.ink, bold: true, margin: 0 });

    // When every facility shares leading word(s) — a whole Kaiser IDN, say —
    // those words eat the category axis without distinguishing anything.
    const nameWords = hospitals.map(h => String(h).trim().split(/\s+/));
    let prefixLen = 0;
    while (
      prefixLen < Math.min(...nameWords.map(w => w.length)) - 1 &&
      nameWords.every(w => w[prefixLen].toLowerCase() === nameWords[0][prefixLen].toLowerCase())
    ) prefixLen++;
    const sharedPrefix = prefixLen > 0 ? nameWords[0].slice(0, prefixLen).join(" ") : "";
    const shortHosp = (h) => {
      if (!prefixLen) return h;
      const w = String(h).trim().split(/\s+/);
      return w.slice(prefixLen).join(" ") || h;
    };

    let chartY = 1.3, chartH = 3.8;
    if (sharedPrefix) {
      s4.addText(`All facilities shown are ${sharedPrefix}; names below are abbreviated.`, { x: 0.38, y: 1.18, w: 9.3, h: 0.26, fontSize: 10, fontFace: "Calibri", color: BRAND.inkLight, margin: 0 });
      chartY = 1.5; chartH = 3.5;
    }

    const hospitalAvgs = hospitals.map(h => {
      const hEntries = entries.filter(e => e.hospital === h);
      const overall = pooledOverall(hEntries, getMetrics(h));
      return { hospital: h, short: shortHosp(h), sessions: hEntries.length, overall };
    });

    // Long category labels at a fixed 10pt overlapped each other once past six
    // hospitals; scale down and rotate so each stays readable.
    const n = hospitalAvgs.length;
    const catSize = n > 14 ? 6 : n > 10 ? 7 : n > 6 ? 8 : 10;

    s4.addChart(pres.charts.BAR, [{ name: "Overall Avg %", labels: hospitalAvgs.map(h => h.short), values: hospitalAvgs.map(h => h.overall ?? 0) }], {
      x: 0.38, y: chartY, w: 9.3, h: chartH, barDir: "col",
      chartColors: hospitalAvgs.map(h => pctColor(h.overall)),
      chartArea: { fill: { color: BRAND.white } }, plotArea: { fill: { color: BRAND.white } },
      catAxisLabelColor: BRAND.inkLight, valAxisLabelColor: BRAND.inkLight, catAxisLabelFontSize: catSize,
      catAxisLabelRotate: n > 6 ? -45 : 0,
      valAxisMaxVal: 100, valAxisMinVal: 0,
      valGridLine: { color: "E8E4E0", size: 0.5 }, catGridLine: { style: "none" },
      showValue: true, dataLabelColor: BRAND.ink, dataLabelFontSize: n > 10 ? 8 : 11, dataLabelFontBold: true,
      showLegend: false,
    });

    // Session counts wrap across two lines — one line truncated the list at
    // roughly six hospitals.
    s4.addText(`Sessions: ${hospitalAvgs.map(h => `${h.short} (${h.sessions})`).join("  ·  ")}`, {
      x: 0.38, y: 5.06, w: 9.3, h: 0.5, fontSize: n > 8 ? 8 : 10, fontFace: "Calibri", color: BRAND.inkLight, valign: "top", margin: 0,
    });
  }

  // ── SLIDE 5: SESSION HISTORY TABLE ───────────────────────────────────────
  const s5 = pres.addSlide();
  s5.background = { color: BRAND.bg };
  addSectionLabel(s5, "SESSION HISTORY");
  s5.addText("Session Log", { x: 0.38, y: 0.68, w: 9.3, h: 0.5, fontSize: 24, fontFace: "Georgia", color: BRAND.ink, bold: true, margin: 0 });

  // Long hospital names wrap to two lines, growing each row past the nominal
  // rowH; twelve rows then ran off the bottom of the slide. Ten fits either way.
  const MAX_HIST_ROWS = 10;
  const recentSessions = [...entries].reverse().slice(0, MAX_HIST_ROWS);
  const hdrOpts = (text, size = 9) => ({ text, options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: size, fontFace: "Calibri", align: "center" } });

  // Metric columns are derived from summaryMetrics rather than hardcoded, so a
  // Kaiser or Mayo report shows its extra metrics instead of silently dropping
  // them. Column widths rebalance to keep the table at 9.3in.
  const METRIC_HDR = {
    matt_applied: "Matt", wedges_applied: "Wedges", turning_criteria: "Turning",
    matt_proper: "Matt Prop.", wedges_in_room: "Wdg Rm", wedge_offload: "Offload",
    air_supply: "Air", air_reposition: "Air Rep.", heel_boots: "Heel", turn_clock: "Clock",
  };
  const fixedColW = [0.85, 1.30, 0.80];    // Date, Hospital, Location
  const loggedByW = 0.95;
  const metricColW = Math.max(0.5, (9.3 - fixedColW.reduce((a, b) => a + b, 0) - loggedByW) / summaryMetrics.length);
  const tableHeader = [hdrOpts("Date"), hdrOpts("Hospital"), hdrOpts("Location"),
    ...summaryMetrics.map(m => hdrOpts(METRIC_HDR[m.id] || m.label, summaryMetrics.length > 7 ? 7.5 : 9)), hdrOpts("Logged By")];

  const tableRows = recentSessions.map((e, idx) => {
    const rowBg = idx % 2 === 0 ? BRAND.white : "F0EDEA";
    const metricCell = (id) => {
      const p = pct(e[`${id}_num`], e[`${id}_den`]);
      return { text: p !== null ? `${p}%` : "—", options: { fill: { color: rowBg }, color: p !== null ? pctColor(p) : BRAND.inkLight, fontSize: 9, fontFace: "Calibri", align: "center", bold: p !== null } };
    };
    return [
      { text: e.date || "—", options: { fill: { color: rowBg }, color: BRAND.ink, fontSize: 8, fontFace: "Calibri", align: "center" } },
      { text: e.hospital || "—", options: { fill: { color: rowBg }, color: brandPrimary, fontSize: 8, fontFace: "Calibri", bold: true } },
      { text: e.location || "—", options: { fill: { color: rowBg }, color: BRAND.inkLight, fontSize: 8, fontFace: "Calibri" } },
      ...summaryMetrics.map(m => metricCell(m.id)),
      { text: e.logged_by || "—", options: { fill: { color: rowBg }, color: BRAND.inkLight, fontSize: 8, fontFace: "Calibri" } },
    ];
  });

  s5.addTable([tableHeader, ...tableRows], {
    x: 0.38, y: 1.25, w: 9.3, rowH: 0.28,
    border: { pt: 0.5, color: BRAND.light },
    colW: [...fixedColW, ...summaryMetrics.map(() => metricColW), loggedByW],
  });
  if (entries.length > MAX_HIST_ROWS) {
    s5.addText(`Showing most recent ${recentSessions.length} of ${entries.length} sessions`, { x: 0.38, y: 5.3, w: 9.3, h: 0.22, fontSize: 9, fontFace: "Calibri", color: BRAND.inkLight, italic: true, margin: 0 });
  }

  // ── SLIDE(S): PER BED DETAIL (if any sessions have bed_data) ────────────
  const bedEntries = [...entries].reverse().filter(e => e.bed_data && e.bed_data.length > 0).slice(0, 6);
  if (bedEntries.length > 0) {
    // Flatten all beds into a single list first
    const allBedRows = [];
    bedEntries.forEach(e => {
      const dateStr = e.created_at
        ? new Date(e.created_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
        : e.date;
      e.bed_data.forEach((bed, idx) => {
        allBedRows.push({ bed, idx, dateStr, location: e.location || "—", isFirst: idx === 0 });
      });
    });

    // Bucketed metric order
    const BED_BUCKETS = [
      { label: "Turn Protocol",    ids: ["turning_criteria"],                                    single: true  },
      { label: "Matt Compliance",  ids: ["matt_applied", "matt_proper"],                         single: false },
      { label: "Wedge Compliance", ids: ["wedges_in_room", "wedges_applied", "wedge_offload"],   single: false },
      { label: "Air Supply",       ids: ["air_supply"],                                          single: true  },
      { label: "Air Repositioning", ids: ["air_reposition"],                                     single: true  },
      { label: "Kaiser Metrics",   ids: ["heel_boots", "turn_clock", "air_supply_connected"],    single: false },
    ];
    const orderedBedMetrics = BED_BUCKETS.flatMap(b =>
      b.ids.filter(id => bedEntries.some(e => e.bed_data.some(bed => bed[`${id}_a`] !== undefined || bed[`${id}_na`] !== undefined)))
    );

    const METRIC_SHORT = {
      matt_applied: "Matt\nApp.", wedges_applied: "Wdg\nApp.", turning_criteria: "Turn\nProt.",
      matt_proper: "Matt\nProp.", wedges_in_room: "Wdg\nRoom", wedge_offload: "Offload",
      air_supply: "Air\nSupply", heel_boots: "Heel\nBoots", turn_clock: "Trn\nClock",
      air_reposition: "Air\nRepos.", air_supply_connected: "Air\nConn.",
    };

    const fixedW = [1.0, 0.85, 0.38, 0.52];
    const totalFixed = fixedW.reduce((a, b) => a + b, 0);
    const metricColW = Math.max(0.48, (9.3 - totalFixed) / Math.max(orderedBedMetrics.length, 1));
    const metricColWs = orderedBedMetrics.map(() => metricColW);

    const rowH = 0.18;
    const tableStartY = 1.38;
    const headerH = 0.40;
    const ROWS_PER_SLIDE = 14;
    const totalSlides = Math.ceil(allBedRows.length / ROWS_PER_SLIDE);

    for (let slideIdx = 0; slideIdx < totalSlides; slideIdx++) {
      const slideRows = allBedRows.slice(slideIdx * ROWS_PER_SLIDE, (slideIdx + 1) * ROWS_PER_SLIDE);
      const sBed = pres.addSlide();
      sBed.background = { color: BRAND.bg };
      addSectionLabel(sBed, totalSlides > 1 ? `PER BED DETAIL · ${slideIdx + 1} OF ${totalSlides}` : "PER BED DETAIL");
      sBed.addText("Bed-Level Compliance", { x: 0.38, y: 0.68, w: 9.3, h: 0.5, fontSize: 24, fontFace: "Georgia", color: BRAND.ink, bold: true, margin: 0 });
      sBed.addText("Sessions recorded using Per Bed mode — individual bed data", { x: 0.38, y: 1.1, w: 9.3, h: 0.25, fontSize: 9, fontFace: "Calibri", color: BRAND.inkLight, italic: true, margin: 0 });

      const fixedHdr = [
        { text: "Date",     options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: 7, fontFace: "Calibri", align: "center" } },
        { text: "Location", options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: 7, fontFace: "Calibri", align: "center" } },
        { text: "Bed",      options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: 7, fontFace: "Calibri", align: "center" } },
        { text: "Room",     options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: 7, fontFace: "Calibri", align: "center" } },
      ];
      const metricHdrs = orderedBedMetrics.map(id => ({
        text: METRIC_SHORT[id] || id,
        options: { fill: { color: brandPrimary }, color: BRAND.white, bold: true, fontSize: 6.5, fontFace: "Calibri", align: "center" }
      }));
      const tableHeader = [...fixedHdr, ...metricHdrs];

      const bedTableRows = slideRows.map(({ bed, idx, dateStr, location, isFirst }, ri) => {
        const rowBg = ri % 2 === 0 ? BRAND.white : "F0EDEA";
        const metricCells = orderedBedMetrics.map(id => {
          // Shared rule: a bed with nothing recorded is "—" (not audited) rather
          // than NO, matching the session totals and the PDF / Excel exports.
          const r = bedResult(bed, id);
          let val = r ?? ""; let color = BRAND.inkLight; let fill = rowBg; let bold = false;
          if (r === "YES") { color = BRAND.green; fill = "E8F4EE"; bold = true; }
          else if (r === "NO") { color = BRAND.red; fill = "FDE8E8"; bold = true; }
          return { text: val, options: { fill: { color: fill }, color, fontSize: 7, fontFace: "Calibri", align: "center", bold } };
        });
        return [
          { text: isFirst ? dateStr : "", options: { fill: { color: rowBg }, color: BRAND.inkLight, fontSize: 6, fontFace: "Calibri" } },
          { text: isFirst ? location : "", options: { fill: { color: rowBg }, color: BRAND.inkLight, fontSize: 6, fontFace: "Calibri" } },
          { text: String(idx + 1), options: { fill: { color: rowBg }, color: BRAND.ink, fontSize: 7, fontFace: "Calibri", align: "center" } },
          { text: String(bed.room || (idx + 1)), options: { fill: { color: rowBg }, color: BRAND.inkLight, fontSize: 6, fontFace: "Calibri", align: "center" } },
          ...metricCells,
        ];
      });

      sBed.addTable([tableHeader, ...bedTableRows], {
        x: 0.38, y: tableStartY, w: 9.3, rowH: rowH,
        border: { pt: 0.3, color: BRAND.light },
        colW: [...fixedW, ...metricColWs],
      });

      // Footer
      sBed.addText(
        `Beds ${slideIdx * ROWS_PER_SLIDE + 1}–${Math.min((slideIdx + 1) * ROWS_PER_SLIDE, allBedRows.length)} of ${allBedRows.length}   ·   ${NOT_AUDITED_NOTE}`,
        // Pinned to the slide bottom: rows render taller than rowH once cell
        // text wraps, so a position computed from rowH landed on the table.
        { x: 0.38, y: 5.36, w: 9.3, h: 0.2, fontSize: 8, fontFace: "Calibri", color: BRAND.inkLight, italic: true, margin: 0 }
      );
    }
  }

  // ── SLIDE 6: AI SUMMARY (if available) ───────────────────────────────────
  if (summary && summary.length > 10) {
    const s6 = pres.addSlide();
    s6.background = { color: BRAND.bg };
    addSectionLabel(s6, "AI CLINICAL ANALYSIS");
    s6.addText("Clinical Insights", { x: 0.38, y: 0.68, w: 9.3, h: 0.5, fontSize: 24, fontFace: "Georgia", color: BRAND.ink, bold: true, margin: 0 });
    s6.addShape(pres.shapes.RECTANGLE, { x: 0.38, y: 1.28, w: 9.3, h: 3.8, fill: { color: BRAND.white }, line: { color: BRAND.light }, shadow: { type: "outer", color: "000000", blur: 4, offset: 1, angle: 135, opacity: 0.06 } });
    s6.addShape(pres.shapes.RECTANGLE, { x: 0.38, y: 1.28, w: 0.22, h: 3.8, fill: { color: brandPrimary }, line: { color: brandPrimary } });
    s6.addText("✦  AI CLINICAL ANALYSIS", { x: 0.75, y: 1.42, w: 8.7, h: 0.28, fontSize: 9, fontFace: "Calibri", color: brandPrimary, bold: true, charSpacing: 2, margin: 0 });
    s6.addText(summary.slice(0, 900), { x: 0.75, y: 1.82, w: 8.7, h: 3.0, fontSize: 11, fontFace: "Calibri", color: BRAND.inkLight, lineSpacingMultiple: 1.4, valign: "top", margin: 0 });
    s6.addText(`Generated by HoverTech CareTrack${preparedBy ? ` · Prepared by ${preparedBy}` : ""}`, { x: 0.38, y: 5.28, w: 9.3, h: 0.22, fontSize: 9, fontFace: "Calibri", color: BRAND.inkLight, italic: true, align: "right", margin: 0 });
  }

  // ── CLOSING SLIDE ─────────────────────────────────────────────────────────
  const sEnd = pres.addSlide();
  sEnd.background = { color: brandPrimary };
  sEnd.addShape(pres.shapes.RECTANGLE, { x: 9.6, y: 0, w: 0.4, h: 5.625, fill: { color: BRAND.accent }, line: { color: BRAND.accent } });
  sEnd.addShape(pres.shapes.RECTANGLE, { x: 0, y: 0, w: 0.22, h: 5.625, fill: { color: "3d5a62" }, line: { color: "3d5a62" } });
  sEnd.addText("HOVERTECH", { x: 0.55, y: 1.8, w: 9.0, h: 0.7, fontSize: 38, fontFace: "Georgia", color: BRAND.white, bold: true, align: "center", margin: 0 });
  sEnd.addText("an Etac Company", { x: 0.55, y: 2.5, w: 9.0, h: 0.4, fontSize: 16, fontFace: "Calibri", color: "A8C8D0", italic: true, align: "center", margin: 0 });
  sEnd.addShape(pres.shapes.RECTANGLE, { x: 3.5, y: 3.05, w: 3.0, h: 0.04, fill: { color: "7CA8B4" }, line: { color: "7CA8B4" } });
  sEnd.addText("CareTrack · Bedside Practice Audits", { x: 0.55, y: 3.22, w: 9.0, h: 0.3, fontSize: 11, fontFace: "Calibri", color: "7CA8B4", align: "center", charSpacing: 2, margin: 0 });

  const dateStr = new Date().toISOString().slice(0, 10);
  const hospitalSlug = hospitalFilter && hospitalFilter !== "All" ? "_" + hospitalFilter.replace(/[^a-zA-Z0-9]/g, "_").replace(/_+/g, "_") : "";
  pres.writeFile({ fileName: `CareTrack_Report${hospitalSlug}_${dateStr}.pptx` });
}
