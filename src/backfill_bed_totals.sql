-- ============================================================================
-- Historical backfill — recompute Per Bed session totals using untouched-as-NO
-- ============================================================================
-- Background: the old per-bed totals math required reps to actively tap each
-- bed for it to count in the denominator. Reps treated the default red ✗ as
-- their NO answer, so untouched beds were silently excluded. Result: many
-- sessions read 100% compliance when reality was much lower.
--
-- New rule (matches what reps see and intuit):
--   Denominator = all beds that are NOT marked N/A (entire bed or per-metric)
--   Numerator   = beds where _a = "1" (YES)
--   Untouched beds visually show as red ✗ → counted as NO in totals.
--
-- This script ONLY touches Per Bed sessions (bed_data not null AND non-empty).
-- Simple-mode sessions are untouched.
--
-- Run the PREVIEW query first, sanity-check 5–10 rows against your expectations,
-- then run the BEGIN/COMMIT block. Wrapped in a transaction.
-- ============================================================================

-- ── 0. PREVIEW ─────────────────────────────────────────────────────────────
-- Shows what the new totals would be vs what's stored. Look for sessions
-- showing big swings from 100% → lower numbers.
WITH unrolled AS (
  SELECT
    s.id,
    s.date,
    s.hospital,
    s.location,
    s.matt_applied_num    AS old_ma_n,  s.matt_applied_den    AS old_ma_d,
    s.matt_proper_num     AS old_mp_n,  s.matt_proper_den     AS old_mp_d,
    s.wedges_in_room_num  AS old_wr_n,  s.wedges_in_room_den  AS old_wr_d,
    s.wedges_applied_num  AS old_wa_n,  s.wedges_applied_den  AS old_wa_d,
    s.wedge_offload_num   AS old_wo_n,  s.wedge_offload_den   AS old_wo_d,
    s.turning_criteria_num AS old_tc_n, s.turning_criteria_den AS old_tc_d,
    s.air_supply_num      AS old_as_n,  s.air_supply_den      AS old_as_d,
    s.heel_boots_num      AS old_hb_n,  s.heel_boots_den      AS old_hb_d,
    s.turn_clock_num      AS old_tk_n,  s.turn_clock_den      AS old_tk_d,
    s.air_reposition_num  AS old_ar_n,  s.air_reposition_den  AS old_ar_d,
    bed
  FROM sessions s,
       jsonb_array_elements(s.bed_data) AS bed
  WHERE s.bed_data IS NOT NULL
    AND jsonb_array_length(s.bed_data) > 0
),
counted AS (
  SELECT
    id, date, hospital, location,
    old_ma_n, old_ma_d, old_mp_n, old_mp_d, old_wr_n, old_wr_d,
    old_wa_n, old_wa_d, old_wo_n, old_wo_d, old_tc_n, old_tc_d,
    old_as_n, old_as_d, old_hb_n, old_hb_d, old_tk_n, old_tk_d, old_ar_n, old_ar_d,

    -- For each metric: denominator = beds not entirely N/A AND not per-metric N/A
    --                  numerator   = those beds where _a = "1"
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'matt_applied_na')::boolean, false) = false
            THEN 1 ELSE 0 END) AS new_ma_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'matt_applied_na')::boolean, false) = false
              AND bed->>'matt_applied_a' = '1'
            THEN 1 ELSE 0 END) AS new_ma_n,

    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'matt_proper_na')::boolean, false) = false
            THEN 1 ELSE 0 END) AS new_mp_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'matt_proper_na')::boolean, false) = false
              AND bed->>'matt_proper_a' = '1'
            THEN 1 ELSE 0 END) AS new_mp_n,

    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'wedges_in_room_na')::boolean, false) = false
            THEN 1 ELSE 0 END) AS new_wr_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'wedges_in_room_na')::boolean, false) = false
              AND bed->>'wedges_in_room_a' = '1'
            THEN 1 ELSE 0 END) AS new_wr_n,

    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'wedges_applied_na')::boolean, false) = false
            THEN 1 ELSE 0 END) AS new_wa_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'wedges_applied_na')::boolean, false) = false
              AND bed->>'wedges_applied_a' = '1'
            THEN 1 ELSE 0 END) AS new_wa_n,

    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'wedge_offload_na')::boolean, false) = false
            THEN 1 ELSE 0 END) AS new_wo_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'wedge_offload_na')::boolean, false) = false
              AND bed->>'wedge_offload_a' = '1'
            THEN 1 ELSE 0 END) AS new_wo_n,

    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'turning_criteria_na')::boolean, false) = false
            THEN 1 ELSE 0 END) AS new_tc_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'turning_criteria_na')::boolean, false) = false
              AND bed->>'turning_criteria_a' = '1'
            THEN 1 ELSE 0 END) AS new_tc_n,

    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'air_supply_na')::boolean, false) = false
            THEN 1 ELSE 0 END) AS new_as_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'air_supply_na')::boolean, false) = false
              AND bed->>'air_supply_a' = '1'
            THEN 1 ELSE 0 END) AS new_as_n,

    -- Kaiser-only metrics — only count if the bed_data actually has them
    SUM(CASE WHEN bed ? 'heel_boots_a'
              AND COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'heel_boots_na')::boolean, false) = false
            THEN 1 ELSE 0 END) AS new_hb_d,
    SUM(CASE WHEN bed ? 'heel_boots_a'
              AND COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'heel_boots_na')::boolean, false) = false
              AND bed->>'heel_boots_a' = '1'
            THEN 1 ELSE 0 END) AS new_hb_n,

    SUM(CASE WHEN bed ? 'turn_clock_a'
              AND COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'turn_clock_na')::boolean, false) = false
            THEN 1 ELSE 0 END) AS new_tk_d,
    SUM(CASE WHEN bed ? 'turn_clock_a'
              AND COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'turn_clock_na')::boolean, false) = false
              AND bed->>'turn_clock_a' = '1'
            THEN 1 ELSE 0 END) AS new_tk_n,

    -- Mayo-only metric
    SUM(CASE WHEN bed ? 'air_reposition_a'
              AND COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'air_reposition_na')::boolean, false) = false
            THEN 1 ELSE 0 END) AS new_ar_d,
    SUM(CASE WHEN bed ? 'air_reposition_a'
              AND COALESCE((bed->>'na')::boolean, false) = false
              AND COALESCE((bed->>'air_reposition_na')::boolean, false) = false
              AND bed->>'air_reposition_a' = '1'
            THEN 1 ELSE 0 END) AS new_ar_n
  FROM unrolled
  GROUP BY id, date, hospital, location,
           old_ma_n, old_ma_d, old_mp_n, old_mp_d, old_wr_n, old_wr_d,
           old_wa_n, old_wa_d, old_wo_n, old_wo_d, old_tc_n, old_tc_d,
           old_as_n, old_as_d, old_hb_n, old_hb_d, old_tk_n, old_tk_d, old_ar_n, old_ar_d
)
SELECT
  date, hospital, location,
  old_ma_n || '/' || old_ma_d || ' → ' || new_ma_n || '/' || new_ma_d AS matt_applied,
  old_wa_n || '/' || old_wa_d || ' → ' || new_wa_n || '/' || new_wa_d AS wedges_applied,
  old_tc_n || '/' || old_tc_d || ' → ' || new_tc_n || '/' || new_tc_d AS turning,
  old_as_n || '/' || old_as_d || ' → ' || new_as_n || '/' || new_as_d AS air_supply
FROM counted
ORDER BY date DESC, hospital, location;

-- ── 1. BACKFILL ───────────────────────────────────────────────────────────
-- After the preview looks right, uncomment and run this block.

/*
BEGIN;

WITH unrolled AS (
  SELECT s.id, bed
  FROM sessions s,
       jsonb_array_elements(s.bed_data) AS bed
  WHERE s.bed_data IS NOT NULL
    AND jsonb_array_length(s.bed_data) > 0
),
new_totals AS (
  SELECT
    id,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'matt_applied_na')::boolean, false) = false THEN 1 ELSE 0 END) AS ma_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'matt_applied_na')::boolean, false) = false AND bed->>'matt_applied_a' = '1' THEN 1 ELSE 0 END) AS ma_n,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'matt_proper_na')::boolean, false) = false THEN 1 ELSE 0 END) AS mp_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'matt_proper_na')::boolean, false) = false AND bed->>'matt_proper_a' = '1' THEN 1 ELSE 0 END) AS mp_n,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'wedges_in_room_na')::boolean, false) = false THEN 1 ELSE 0 END) AS wr_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'wedges_in_room_na')::boolean, false) = false AND bed->>'wedges_in_room_a' = '1' THEN 1 ELSE 0 END) AS wr_n,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'wedges_applied_na')::boolean, false) = false THEN 1 ELSE 0 END) AS wa_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'wedges_applied_na')::boolean, false) = false AND bed->>'wedges_applied_a' = '1' THEN 1 ELSE 0 END) AS wa_n,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'wedge_offload_na')::boolean, false) = false THEN 1 ELSE 0 END) AS wo_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'wedge_offload_na')::boolean, false) = false AND bed->>'wedge_offload_a' = '1' THEN 1 ELSE 0 END) AS wo_n,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'turning_criteria_na')::boolean, false) = false THEN 1 ELSE 0 END) AS tc_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'turning_criteria_na')::boolean, false) = false AND bed->>'turning_criteria_a' = '1' THEN 1 ELSE 0 END) AS tc_n,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'air_supply_na')::boolean, false) = false THEN 1 ELSE 0 END) AS as_d,
    SUM(CASE WHEN COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'air_supply_na')::boolean, false) = false AND bed->>'air_supply_a' = '1' THEN 1 ELSE 0 END) AS as_n,
    SUM(CASE WHEN bed ? 'heel_boots_a' AND COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'heel_boots_na')::boolean, false) = false THEN 1 ELSE 0 END) AS hb_d,
    SUM(CASE WHEN bed ? 'heel_boots_a' AND COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'heel_boots_na')::boolean, false) = false AND bed->>'heel_boots_a' = '1' THEN 1 ELSE 0 END) AS hb_n,
    SUM(CASE WHEN bed ? 'turn_clock_a' AND COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'turn_clock_na')::boolean, false) = false THEN 1 ELSE 0 END) AS tk_d,
    SUM(CASE WHEN bed ? 'turn_clock_a' AND COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'turn_clock_na')::boolean, false) = false AND bed->>'turn_clock_a' = '1' THEN 1 ELSE 0 END) AS tk_n,
    SUM(CASE WHEN bed ? 'air_reposition_a' AND COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'air_reposition_na')::boolean, false) = false THEN 1 ELSE 0 END) AS ar_d,
    SUM(CASE WHEN bed ? 'air_reposition_a' AND COALESCE((bed->>'na')::boolean, false) = false AND COALESCE((bed->>'air_reposition_na')::boolean, false) = false AND bed->>'air_reposition_a' = '1' THEN 1 ELSE 0 END) AS ar_n
  FROM unrolled
  GROUP BY id
)
UPDATE sessions s
SET
  matt_applied_num    = nt.ma_n::text, matt_applied_den    = NULLIF(nt.ma_d, 0)::text,
  matt_proper_num     = nt.mp_n::text, matt_proper_den     = NULLIF(nt.mp_d, 0)::text,
  wedges_in_room_num  = nt.wr_n::text, wedges_in_room_den  = NULLIF(nt.wr_d, 0)::text,
  wedges_applied_num  = nt.wa_n::text, wedges_applied_den  = NULLIF(nt.wa_d, 0)::text,
  wedge_offload_num   = nt.wo_n::text, wedge_offload_den   = NULLIF(nt.wo_d, 0)::text,
  turning_criteria_num = nt.tc_n::text, turning_criteria_den = NULLIF(nt.tc_d, 0)::text,
  air_supply_num      = nt.as_n::text, air_supply_den      = NULLIF(nt.as_d, 0)::text,
  heel_boots_num      = CASE WHEN nt.hb_d > 0 THEN nt.hb_n::text ELSE s.heel_boots_num END,
  heel_boots_den      = CASE WHEN nt.hb_d > 0 THEN nt.hb_d::text ELSE s.heel_boots_den END,
  turn_clock_num      = CASE WHEN nt.tk_d > 0 THEN nt.tk_n::text ELSE s.turn_clock_num END,
  turn_clock_den      = CASE WHEN nt.tk_d > 0 THEN nt.tk_d::text ELSE s.turn_clock_den END,
  air_reposition_num  = CASE WHEN nt.ar_d > 0 THEN nt.ar_n::text ELSE s.air_reposition_num END,
  air_reposition_den  = CASE WHEN nt.ar_d > 0 THEN nt.ar_d::text ELSE s.air_reposition_den END
FROM new_totals nt
WHERE s.id = nt.id;

-- Audit trail
INSERT INTO audit_log (action, performed_by, details)
VALUES (
  'BACKFILL_BED_TOTALS',
  'arobinson@hovertechinternational.com',
  jsonb_build_object(
    'reason', 'Recompute Per Bed totals using untouched-as-NO denominator logic',
    'fixed_at', now()
  )
);

COMMIT;
*/

-- ── 2. SPOT-CHECK after backfill ──────────────────────────────────────────
/*
SELECT date, hospital, location,
  matt_applied_num    || '/' || matt_applied_den    AS matt_applied,
  wedges_applied_num  || '/' || wedges_applied_den  AS wedges_applied,
  turning_criteria_num || '/' || turning_criteria_den AS turning,
  air_supply_num      || '/' || air_supply_den      AS air_supply
FROM sessions
WHERE bed_data IS NOT NULL AND jsonb_array_length(bed_data) > 0
  AND date >= '2026-04-01'
ORDER BY date DESC
LIMIT 30;
*/
