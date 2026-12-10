// CareTrack v4.9
import { useState, useEffect, useMemo, useRef, Fragment } from "react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import { supabase } from "./supabaseClient";
import { generatePptx } from "./generatePptx";
import { generatePdf } from "./generatePdf";
import { generateXlsx } from "./generateXlsx";
import { MetricIcon } from "./MetricIcons";
import AssessmentTab from "./AssessmentTab";
// Per Bed audit rule (v4.5) — shared with the exports and the backfill SQL.
import { isBedCounted, isBedNotAudited, countedBeds } from "./bedStatus.js";
import { NETWORK_LABEL, networkFootnote } from "./networkStats.js";

const ADMIN_EMAILS = ["arobinson@hovertechinternational.com", "edoherty@hovertechinternational.com"];

// PostgREST caps every query at 1000 rows server-side, so a plain .select()
// silently truncates once the table grows past that. This pages through with
// .range() until a short page comes back, returning every matching row.
// `queryFactory` MUST return a fresh query builder each call (select + filters
// + order, but NO .range()) so .range() can be applied cleanly per page.
const PAGE_SIZE = 1000;
async function fetchAllRows(queryFactory) {
  let from = 0;
  let all = [];
  // Hard ceiling of 100 pages (100k rows) so a logic error can never loop forever.
  for (let page = 0; page < 100; page++) {
    const { data, error } = await queryFactory().range(from, from + PAGE_SIZE - 1);
    if (error) return { data: all, error };
    const batch = data || [];
    all = all.concat(batch);
    if (batch.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return { data: all, error: null };
}

const LIGHT = {
  bg: "#f5f3f1", surface: "#ffffff", surfaceAlt: "#DEDAD9", border: "#cec9c7", borderDark: "#b8b2af",
  ink: "#2a2624", inkMid: "#4F6E77", inkLight: "#7C7270", inkFaint: "#c0bbb9",
  primary: "#4F6E77", primaryLight: "#e8eff1", secondary: "#678093", secondaryLight: "#edf0f3",
  accent: "#7C5366", accentLight: "#f3eef1",
  green: "#3a7d5c", greenLight: "#e8f4ee", red: "#9e3a3a", redLight: "#fdf0f0",
  amber: "#8a6a2a", amberLight: "#fdf6e8",
};
const DARK = {
  bg: "#1a1e1f", surface: "#242a2b", surfaceAlt: "#2e3536", border: "#3a4244", borderDark: "#4a5558",
  ink: "#e8e4e2", inkMid: "#8ab0b8", inkLight: "#6a8e96", inkFaint: "#3a4a4e",
  primary: "#6a9aaa", primaryLight: "#1e3035", secondary: "#7a96a8", secondaryLight: "#1e2a30",
  accent: "#a07388", accentLight: "#2a1e24",
  green: "#4fa87a", greenLight: "#0e2a1c", red: "#c85858", redLight: "#2a0e0e",
  amber: "#b8903a", amberLight: "#2a1e08",
};

// C is set at runtime — components read from this object
let C = { ...LIGHT };

const METRICS = [
  { id: "turning_criteria", label: "Turning & Repositioning",desc: "Can patient tolerate Q2 turning?" },
  { id: "matt_applied",     label: "Matt Applied",           desc: "Is a matt under patient?" },
  { id: "matt_proper",      label: "Matt Applied Properly",  desc: "Is matt correctly positioned under patient?" },
  { id: "wedges_in_room",   label: "Wedges in Room",         desc: "Are there wedges in patient room?" },
  { id: "wedges_applied",   label: "Wedges Applied",         desc: "Were wedges being used to offload patient?" },
  { id: "wedge_offload",    label: "Proper Wedge Offloading",desc: "Were wedges properly placed under patient?" },
  { id: "air_supply",       label: "Air Supply in Room",     desc: "Was there an Air Supply in the patient room, if applicable?" },
];

const MAYO_METRICS = [
  { id: "air_reposition",   label: "Air Used to Reposition Patient", desc: "Rep observed or confirmed air is being used to reposition patient" },
];

const KAISER_METRICS = [
  { id: "heel_boots",       label: "Heel Boots On",                  desc: "Qualifying patients that had heel boots applied" },
  { id: "turn_clock",       label: "Turn Clock",                     desc: "Qualifying patients with Turn Clock compliance" },
];

// Kaiser South Sacramento-only opt-in metric (functions like the KAISER_METRICS above)
const KAISER_SOUTH_SAC_METRICS = [
  { id: "air_supply_connected", label: "Air Supply Connected",       desc: "Was the air supply unit connected?" },
];

const METRIC_BUCKETS = [
  { label: "Patient Met Criteria", ids: ["turning_criteria"] },
  { label: "Matt Compliance", ids: ["matt_applied", "matt_proper"] },
  { label: "Wedge Compliance", ids: ["wedges_in_room", "wedges_applied", "wedge_offload"] },
  { label: "Air Supply", ids: ["air_supply"] },
];
const MAYO_BUCKET   = { label: "Air Supply",      ids: ["air_supply", "air_reposition"] };
const KAISER_BUCKET = { label: "Kaiser Metrics", ids: ["heel_boots", "turn_clock", "air_supply_connected"] };
const getBuckets = (hospital) => {
  let buckets = METRIC_BUCKETS.map(b => b.label === "Air Supply" && isMayo(hospital) ? MAYO_BUCKET : b);
  if (isKaiser(hospital)) buckets = [...buckets, KAISER_BUCKET];
  return buckets;
};

const isMayo   = (hospital) => hospital && hospital.toLowerCase().includes("mayo");
const isKaiser = (hospital) => hospital && hospital.toLowerCase().includes("kaiser");
// Kaiser South Sacramento gets the extra opt-in "Air Supply Connected" metric
const isKaiserSouthSac = (hospital) => isKaiser(hospital) && hospital.toLowerCase().includes("south sac");
const getMetrics = (hospital) => [
  ...METRICS,
  ...(isMayo(hospital)   ? MAYO_METRICS   : []),
  ...(isKaiser(hospital) ? KAISER_METRICS : []),
  ...(isKaiserSouthSac(hospital) ? KAISER_SOUTH_SAC_METRICS : []),
];

const defaultForm = () => ({
  date: new Date().toISOString().slice(0, 10),
  hospital: "", protocol_for_use: "", location: "", notes: "",
  ...Object.fromEntries([...METRICS, ...MAYO_METRICS, ...KAISER_METRICS, ...KAISER_SOUTH_SAC_METRICS].flatMap(m => [[`${m.id}_num`, ""], [`${m.id}_den`, ""]]))
});

// Normalise a person's name for identity matching. Collapses case and
// whitespace so duplicate user_profiles rows ("Haley Miller" / "haley  miller")
// resolve to a single person instead of producing duplicate chart rows.
const normPerson = (s) => (s || "").trim().toLowerCase().replace(/\s+/g, " ");

const pct = (n, d) => { const nv = parseFloat(n), dv = parseFloat(d); if (!dv || isNaN(nv) || isNaN(dv)) return null; return Math.round((nv / dv) * 100); };

// Pooled compliance rate: sum numerators and denominators across all sessions,
// then divide once. Averaging per-session percentages (the old approach)
// weighted a 4-patient session the same as a 30-patient one and drifted off
// the true rate — 8 of 16 patients with air = 50%, not 54%.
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
const pctColor = (v) => { if (v === null) return C.inkLight; if (v >= 90) return C.green; if (v >= 70) return C.amber; return C.red; };
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
const isInStandaloneMode = () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
const pctBg = (v) => { if (v === null) return C.surfaceAlt; if (v >= 90) return C.greenLight; if (v >= 70) return C.amberLight; return C.redLight; };
const LINE_COLORS = ["#4F6E77", "#678093", "#7C5366", "#3a7d5c", "#8a6a2a", "#5b7fa6", "#7C7270"];

const formatTimestamp = (ts, date) => {
  if (ts) {
    const d = new Date(ts);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
      + " · " + d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
  }
  return date || "—";
};

// ── Login Screen ─────────────────────────────────────────────────────────────
const LoginScreen = ({ onLogin }) => {
  const [mode, setMode] = useState("login"); // login | signup | forgot | verify
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("rep");
  const [region, setRegion] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pendingApproval, setPendingApproval] = useState(false);
  const [otpCode, setOtpCode] = useState("");

  const REGIONS = ["Northeast", "West", "Central", "Southeast"];

  const handleSubmit = async () => {
    setLoading(true); setError(""); setMessage("");
    if (mode === "signup") {
      if (!name.trim()) { setError("Please enter your full name."); setLoading(false); return; }
      if (!region) { setError("Please select your region."); setLoading(false); return; }
      const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { full_name: name } } });
      if (error) { setError(error.message); setLoading(false); return; }
      if (data?.user) {
        await supabase.from("user_profiles").upsert({
          id: data.user.id, email, full_name: name, role, region,
          is_active: false, pending_approval: true, created_at: new Date().toISOString(),
        });
        try {
          await fetch("https://okswecmkqegydbxsczjc.supabase.co/functions/v1/notify-admin-signup", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, email, role, region }),
          });
        } catch (_) {}
      }
      setPendingApproval(true);
    } else if (mode === "forgot") {
      // Send a 6-digit OTP code to the user's email. Email scanners can
      // pre-fetch links all they want — they can't type a code into our app,
      // so the code stays valid until the real user enters it.
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { shouldCreateUser: false },
      });
      if (error) setError(error.message);
      else {
        setMessage("Check your inbox for a verification code.");
        setMode("verify");
      }
    } else if (mode === "verify") {
      // User typed the code from their email.
      //
      // Supabase issues the token under different types depending on the
      // account's state: `email`/`magiclink` for a confirmed address, but
      // `signup` for a user who was approved and never confirmed, and
      // `recovery` if the token came from a reset template. Verifying with
      // the wrong type returns the SAME "token has expired or is invalid"
      // error as a genuinely dead code, so a perfectly good code looks
      // rejected. A failed verify does not consume the token, so we walk
      // the types until one succeeds.
      const code = otpCode.trim();
      if (code.length < 6) { setError("Enter the code from your email."); setLoading(false); return; }
      const otpTypes = ["email", "magiclink", "signup", "recovery"];
      let otpSession = null, otpError = null;
      for (const t of otpTypes) {
        const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: t });
        if (!error && data?.session) { otpSession = data.session; otpError = null; break; }
        otpError = error;
      }
      if (!otpSession) {
        const m = (otpError?.message || "").toLowerCase();
        setError(
          m.includes("security purposes") || m.includes("rate limit")
            ? "Too many attempts. Wait 60 seconds and try again."
            : "That code didn't work. Codes are single-use and expire after one hour — if you requested more than one, use the code from the newest email, or tap Resend below."
        );
        setLoading(false);
        return;
      }
      // Manually trigger the password reset UI since verifyOtp doesn't fire
      // the PASSWORD_RECOVERY auth event the way email-link recovery does.
      // We pass control via a top-level trigger — dispatching a custom event
      // the App listens for.
      window.dispatchEvent(new CustomEvent("caretrack:show-password-reset"));
    } else {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) { setError(error.message); setLoading(false); return; }
      const { data: profile } = await supabase.from("user_profiles").select("is_active, pending_approval").eq("email", email).single();
      if (profile?.pending_approval) {
        await supabase.auth.signOut();
        setError("Your account is pending admin approval. You'll receive an email once approved.");
      } else if (profile && profile.is_active === false) {
        await supabase.auth.signOut();
        setError("Your account has been deactivated. Please contact an administrator.");
      } else {
        // Update last login timestamp
        await supabase.from("user_profiles").update({ last_login: new Date().toISOString() }).eq("email", email);
        onLogin(data.user);
      }
    }
    setLoading(false);
  };

  const inp = { width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "11px 14px", fontSize: 14, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif" };
  const sel = { ...inp, cursor: "pointer" };

  if (pendingApproval) {
    return (
      <div style={{ minHeight: "100vh", background: `linear-gradient(135deg, #e8eff1 0%, #f5f3f1 50%, #f3eef1 100%)`, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ width: "100%", maxWidth: 420 }}>
          <div style={{ textAlign: "center", marginBottom: 36 }}>
            <img src="/hovertech-logo.png" alt="HoverTech" style={{ height: 52, objectFit: "contain" }} />
          </div>
          <div style={{ background: C.surface, borderRadius: 16, padding: "36px", boxShadow: "0 4px 32px rgba(79,110,119,0.10)", textAlign: "center" }}>
            <div style={{ width: 56, height: 56, borderRadius: "50%", background: C.amberLight, border: `1px solid ${C.amber}33`, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 20px", fontSize: 24 }}>⏳</div>
            <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.amber, letterSpacing: "0.12em", marginBottom: 12 }}>PENDING APPROVAL</div>
            <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, color: C.ink, marginBottom: 12 }}>Account request submitted</h2>
            <p style={{ fontSize: 13, color: C.inkLight, lineHeight: 1.6, marginBottom: 24 }}>
              Thanks {name.split(" ")[0]}! Your request has been sent to a CareTrack administrator. You'll receive an email at <strong>{email}</strong> once your account is activated.
            </p>
            <div style={{ background: C.bg, borderRadius: 8, padding: "12px 16px", marginBottom: 24, fontSize: 12, color: C.inkLight, textAlign: "left" }}>
              <div style={{ marginBottom: 4 }}><strong style={{ color: C.ink }}>Role:</strong> {role.charAt(0).toUpperCase() + role.slice(1)}</div>
              <div><strong style={{ color: C.ink }}>Region:</strong> {region}</div>
            </div>
            <p style={{ fontSize: 12, color: C.inkFaint }}>Questions? Contact <strong>Elizabeth Doherty</strong><br />
              <a href="mailto:edoherty@hovertechinternational.com" style={{ color: C.primary }}>edoherty@hovertechinternational.com</a>
            </p>
          </div>
          <div style={{ textAlign: "center", marginTop: 20, fontSize: 11, color: C.inkFaint, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>CARETRACK · BEDSIDE PRACTICE AUDITS<div style={{ marginTop: 4, fontFamily: "'IBM Plex Sans', sans-serif", letterSpacing: 0 }}>{"Pressure injury prevention & safe patient handling"}</div></div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: "100vh", background: `linear-gradient(135deg, #e8eff1 0%, #f5f3f1 50%, #f3eef1 100%)`, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
      <div style={{ width: "100%", maxWidth: 420 }}>
        <div style={{ textAlign: "center", marginBottom: 36 }}>
          <img src="/hovertech-logo.png" alt="HoverTech" style={{ height: 52, objectFit: "contain" }} />
        </div>
        <div style={{ background: C.surface, borderRadius: 16, padding: "36px", boxShadow: "0 4px 32px rgba(79,110,119,0.10)" }}>
          <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, color: C.ink, marginBottom: 4 }}>
            {mode === "login" ? "Welcome back" : mode === "signup" ? "Request access" : mode === "verify" ? "Enter code" : "Reset password"}
          </h2>
          <p style={{ fontSize: 13, color: C.inkLight, marginBottom: 28 }}>
            {mode === "login" ? "Sign in to CareTrack"
              : mode === "signup" ? "Submit your details for admin approval"
              : mode === "verify" ? `We sent a verification code to ${email}. Enter it below to reset your password.`
              : "Enter your email and we'll send you a verification code"}
          </p>
          {error && <div style={{ background: C.redLight, border: `1px solid #f0c8c8`, borderRadius: 8, padding: "10px 14px", fontSize: 13, color: C.red, marginBottom: 20 }}>⚠ {error}</div>}
          {message && <div style={{ background: C.greenLight, border: `1px solid #b8dfc9`, borderRadius: 8, padding: "10px 14px", fontSize: 13, color: C.green, marginBottom: 20 }}>✓ {message}</div>}
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {mode === "signup" && (<>
              <div>
                <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>FULL NAME</label>
                <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="Your full name" style={inp} onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} />
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <div>
                  <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>ROLE</label>
                  <select value={role} onChange={e => setRole(e.target.value)} style={sel}>
                    <option value="rep">Sales Rep</option>
                    <option value="kam">KAM</option>
                    <option value="director">Director</option>
                    <option value="vp">VP</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>REGION</label>
                  <select value={region} onChange={e => setRegion(e.target.value)} style={{ ...sel, color: region ? C.ink : C.inkLight }}>
                    <option value="">Select...</option>
                    {REGIONS.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
              </div>
            </>)}
            {mode !== "verify" && (
              <div>
                <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>EMAIL</label>
                <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@hovertechinternational.com" style={inp} onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} onKeyDown={e => e.key === "Enter" && handleSubmit()} />
              </div>
            )}
            {mode === "verify" && (
              <div>
                <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>VERIFICATION CODE</label>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="one-time-code"
                  maxLength={10}
                  value={otpCode}
                  onChange={e => setOtpCode(e.target.value.replace(/\D/g, ""))}
                  placeholder="Enter code"
                  style={{ ...inp, fontSize: 22, letterSpacing: "0.3em", textAlign: "center", fontFamily: "'IBM Plex Mono', monospace" }}
                  onFocus={e => e.target.style.borderColor = C.primary}
                  onBlur={e => e.target.style.borderColor = C.border}
                  onKeyDown={e => e.key === "Enter" && handleSubmit()}
                  autoFocus
                />
              </div>
            )}
            {mode !== "forgot" && mode !== "verify" && (
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <label style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em" }}>PASSWORD</label>
                  {mode === "login" && (
                    <button onClick={() => { setMode("forgot"); setError(""); setMessage(""); }} style={{ background: "none", border: "none", color: C.primary, cursor: "pointer", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>FORGOT PASSWORD?</button>
                  )}
                </div>
                <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••••" style={inp} onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} onKeyDown={e => e.key === "Enter" && handleSubmit()} />
              </div>
            )}
          </div>
          <button onClick={handleSubmit} disabled={loading} style={{ width: "100%", marginTop: 24, background: C.primary, border: "none", borderRadius: 8, padding: "13px", fontSize: 13, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.08em", color: "white", cursor: loading ? "not-allowed" : "pointer", opacity: loading ? 0.7 : 1 }}>
            {loading ? "PLEASE WAIT..."
              : mode === "login" ? "SIGN IN →"
              : mode === "signup" ? "REQUEST ACCESS →"
              : mode === "verify" ? "VERIFY CODE →"
              : "SEND CODE →"}
          </button>
          <div style={{ textAlign: "center", marginTop: 20, fontSize: 13, color: C.inkLight }}>
            {mode === "login" && <span>Need access? <button onClick={() => { setMode("signup"); setError(""); setMessage(""); }} style={{ background: "none", border: "none", color: C.primary, cursor: "pointer", fontSize: 13, fontWeight: 500 }}>Request an account</button></span>}
            {mode === "signup" && <span>Already have an account? <button onClick={() => { setMode("login"); setError(""); setMessage(""); }} style={{ background: "none", border: "none", color: C.primary, cursor: "pointer", fontSize: 13, fontWeight: 500 }}>Sign in</button></span>}
            {mode === "forgot" && <span>Remember it? <button onClick={() => { setMode("login"); setError(""); setMessage(""); }} style={{ background: "none", border: "none", color: C.primary, cursor: "pointer", fontSize: 13, fontWeight: 500 }}>Back to sign in</button></span>}
            {mode === "verify" && <span>Didn't get a code? <button disabled={loading} onClick={async () => {
              // Send a fresh code without leaving the verify screen. Bouncing
              // back to `forgot` made users re-submit and then reach for
              // whichever email sat on top of the inbox, which was often the
              // stale one — each new request invalidates the previous code.
              setLoading(true); setError(""); setMessage("");
              const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
              if (error) setError(error.message);
              else { setOtpCode(""); setMessage("New code sent — use the newest email. Earlier codes no longer work."); }
              setLoading(false);
            }} style={{ background: "none", border: "none", color: C.primary, cursor: loading ? "not-allowed" : "pointer", fontSize: 13, fontWeight: 500, opacity: loading ? 0.6 : 1 }}>Resend</button></span>}
          </div>
        </div>
        <div style={{ textAlign: "center", marginTop: 20, fontSize: 11, color: C.inkFaint, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>CARETRACK · BEDSIDE PRACTICE AUDITS<div style={{ marginTop: 4, fontFamily: "'IBM Plex Sans', sans-serif", letterSpacing: 0 }}>{"Pressure injury prevention & safe patient handling"}</div></div>
      </div>
    </div>
  );
};

const PasswordResetScreen = ({ onComplete }) => {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const handleReset = async () => {
    if (password.length < 6) { setError("Password must be at least 6 characters."); return; }
    if (password !== confirm) { setError("Passwords do not match."); return; }
    setLoading(true); setError("");
    const { error } = await supabase.auth.updateUser({ password });
    setLoading(false);
    if (error) { setError(error.message); return; }
    setDone(true);
    setTimeout(() => onComplete(), 2000);
  };

  const inp = { width: "100%", background: "#ffffff", border: `1px solid #cec9c7`, borderRadius: 8, padding: "11px 14px", fontSize: 14, color: "#2a2624", outline: "none" };

  return (
    <div style={{ minHeight: "100vh", background: `linear-gradient(135deg, #e8eff1 0%, #f5f3f1 50%, #f3eef1 100%)`, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
      <div style={{ width: "100%", maxWidth: 420 }}>
        <div style={{ textAlign: "center", marginBottom: 36 }}>
          <img src="/hovertech-logo.png" alt="HoverTech" style={{ height: 52, objectFit: "contain" }} />
        </div>
        <div style={{ background: "#ffffff", borderRadius: 16, padding: "36px", boxShadow: "0 4px 32px rgba(79,110,119,0.10)" }}>
          <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, color: "#2a2624", marginBottom: 4 }}>Set new password</h2>
          <p style={{ fontSize: 13, color: "#7C7270", marginBottom: 28 }}>Choose a strong password for your CareTrack account.</p>
          {error && <div style={{ background: "#fdf0f0", border: "1px solid #f0c8c8", borderRadius: 8, padding: "10px 14px", fontSize: 13, color: "#9e3a3a", marginBottom: 20 }}>⚠ {error}</div>}
          {done && <div style={{ background: "#e8f4ee", border: "1px solid #b8dfc9", borderRadius: 8, padding: "10px 14px", fontSize: 13, color: "#3a7d5c", marginBottom: 20 }}>✓ Password updated — signing you in...</div>}
          {!done && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div>
                <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "#7C7270", letterSpacing: "0.08em", marginBottom: 6 }}>NEW PASSWORD</label>
                <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="At least 6 characters" style={inp}
                  onFocus={e => e.target.style.borderColor = "#4F6E77"} onBlur={e => e.target.style.borderColor = "#cec9c7"} />
              </div>
              <div>
                <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "#7C7270", letterSpacing: "0.08em", marginBottom: 6 }}>CONFIRM PASSWORD</label>
                <input type="password" value={confirm} onChange={e => setConfirm(e.target.value)} placeholder="Repeat your new password" style={inp}
                  onFocus={e => e.target.style.borderColor = "#4F6E77"} onBlur={e => e.target.style.borderColor = "#cec9c7"}
                  onKeyDown={e => e.key === "Enter" && handleReset()} />
              </div>
              <button onClick={handleReset} disabled={loading} style={{ width: "100%", marginTop: 8, background: "#4F6E77", border: "none", borderRadius: 8, padding: "13px", fontSize: 13, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.08em", color: "white", cursor: loading ? "not-allowed" : "pointer", opacity: loading ? 0.7 : 1 }}>
                {loading ? "SAVING..." : "SET PASSWORD →"}
              </button>
            </div>
          )}
        </div>
        <div style={{ textAlign: "center", marginTop: 20, fontSize: 11, color: "#c0bbb9", fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>CARETRACK · BEDSIDE PRACTICE AUDITS<div style={{ marginTop: 4, fontFamily: "'IBM Plex Sans', sans-serif", letterSpacing: 0 }}>{"Pressure injury prevention & safe patient handling"}</div></div>
      </div>
    </div>
  );
};


// ── Clinical Invite Signup Screen ───────────────────────────────────────────
// Shown when a user lands on /invite/<token>. Validates the invite, lets the
// user create an account, then consumes the invite via the consume_clinical_invite RPC.
const ClinicalInviteScreen = ({ token, currentUser, onComplete }) => {
  const [loading, setLoading] = useState(true);
  const [invite, setInvite] = useState(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [success, setSuccess] = useState(false);

  // Validate the invite on mount
  useEffect(() => {
    (async () => {
      try {
        const { data, error } = await supabase
          .from("clinical_invites")
          .select("*")
          .eq("token", token)
          .maybeSingle();
        if (error) throw error;
        if (!data) {
          setErrorMsg("This invite link is not valid. Please contact your CareTrack administrator for a new invitation.");
        } else if (data.used_at) {
          setErrorMsg("This invite has already been accepted. If you've already created your account, please sign in instead.");
        } else if (new Date(data.expires_at) < new Date()) {
          setErrorMsg("This invite has expired. Please contact your CareTrack administrator for a new invitation.");
        } else {
          setInvite(data);
        }
      } catch (e) {
        setErrorMsg("We couldn't load this invite. Please try again or contact your CareTrack administrator.");
      } finally {
        setLoading(false);
      }
    })();
  }, [token]);

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    // Force a reload so the auth state is fresh
    window.location.reload();
  };

  const handleSignup = async () => {
    setSubmitError("");
    if (password.length < 6) { setSubmitError("Password must be at least 6 characters."); return; }
    if (password !== confirm) { setSubmitError("Passwords do not match."); return; }
    setSubmitting(true);
    try {
      // 1. Create the auth user
      const { data: authData, error: authError } = await supabase.auth.signUp({
        email: invite.email,
        password,
        options: { data: { full_name: invite.name } },
      });
      if (authError) throw authError;
      if (!authData?.user) throw new Error("Account creation failed. Please try again.");

      // 2. Sign in immediately (signUp doesn't always create a session if email confirmation is enabled)
      let userId = authData.user.id;
      if (!authData.session) {
        const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
          email: invite.email,
          password,
        });
        if (signInError) throw signInError;
        userId = signInData.user.id;
      }

      // 3. Ensure a user_profile row exists (for new auth users)
      await supabase.from("user_profiles").upsert([{
        id: userId,
        email: invite.email,
        full_name: invite.name,
        is_active: true,
        pending_approval: false,
      }], { onConflict: "id" });

      // 4. Consume the invite (sets role=clinical, clinical_hospital, clinical_rep_id atomically)
      const { error: rpcError } = await supabase.rpc("consume_clinical_invite", {
        p_token: token,
        p_user_id: userId,
      });
      if (rpcError) throw rpcError;

      setSuccess(true);
      // Brief pause so the user sees the success state, then hard-reload to /
      // — the persisted Supabase session will pick up and render the app
      // for the now-authenticated clinical user.
      setTimeout(() => {
        window.location.href = "/";
      }, 1500);
    } catch (e) {
      setSubmitError(e.message || "Something went wrong. Please try again.");
      setSubmitting(false);
    }
  };

  const inp = { width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "11px 14px", fontSize: 14, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif" };

  // ── Loading state ────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div style={{ minHeight: "100vh", background: `linear-gradient(135deg, #e8eff1 0%, #f5f3f1 50%, #f3eef1 100%)`, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 12, color: "#7C7270" }}>Loading invitation...</div>
      </div>
    );
  }

  // ── Error state (invalid / expired / used) ───────────────────────────────
  if (errorMsg) {
    return (
      <div style={{ minHeight: "100vh", background: `linear-gradient(135deg, #e8eff1 0%, #f5f3f1 50%, #f3eef1 100%)`, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ width: "100%", maxWidth: 420 }}>
          <div style={{ textAlign: "center", marginBottom: 36 }}>
            <img src="/hovertech-logo.png" alt="HoverTech" style={{ height: 52, objectFit: "contain" }} />
          </div>
          <div style={{ background: C.surface, borderRadius: 16, padding: "36px", boxShadow: "0 4px 32px rgba(79,110,119,0.10)", textAlign: "center" }}>
            <div style={{ width: 56, height: 56, borderRadius: "50%", background: C.redLight, border: `1px solid ${C.red}33`, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 20px", fontSize: 24 }}>⚠</div>
            <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.red, letterSpacing: "0.12em", marginBottom: 12 }}>INVITE UNAVAILABLE</div>
            <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, color: C.ink, marginBottom: 12 }}>We can't accept this invite</h2>
            <p style={{ fontSize: 13, color: C.inkLight, lineHeight: 1.6, marginBottom: 24 }}>{errorMsg}</p>
            <a href="/" style={{ display: "inline-block", background: C.primary, color: "white", textDecoration: "none", borderRadius: 8, padding: "11px 24px", fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.06em" }}>GO TO CARETRACK →</a>
          </div>
          <div style={{ textAlign: "center", marginTop: 20, fontSize: 11, color: "#c0bbb9", fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>CARETRACK · BEDSIDE PRACTICE AUDITS<div style={{ marginTop: 4, fontFamily: "'IBM Plex Sans', sans-serif", letterSpacing: 0 }}>{"Pressure injury prevention & safe patient handling"}</div></div>
        </div>
      </div>
    );
  }

  // ── Already-logged-in state ──────────────────────────────────────────────
  if (currentUser && currentUser.email !== invite.email) {
    return (
      <div style={{ minHeight: "100vh", background: `linear-gradient(135deg, #e8eff1 0%, #f5f3f1 50%, #f3eef1 100%)`, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ width: "100%", maxWidth: 440 }}>
          <div style={{ textAlign: "center", marginBottom: 36 }}>
            <img src="/hovertech-logo.png" alt="HoverTech" style={{ height: 52, objectFit: "contain" }} />
          </div>
          <div style={{ background: C.surface, borderRadius: 16, padding: "36px", boxShadow: "0 4px 32px rgba(79,110,119,0.10)" }}>
            <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.amber, letterSpacing: "0.12em", marginBottom: 12 }}>SIGN IN MISMATCH</div>
            <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, color: C.ink, marginBottom: 12 }}>You're already signed in</h2>
            <p style={{ fontSize: 13, color: C.inkLight, lineHeight: 1.6, marginBottom: 20 }}>
              You're currently signed in as <strong style={{ color: C.ink }}>{currentUser.email}</strong>, but this invite is for <strong style={{ color: C.ink }}>{invite.email}</strong>.
            </p>
            <p style={{ fontSize: 13, color: C.inkLight, lineHeight: 1.6, marginBottom: 24 }}>
              To accept this invite, you'll need to sign out of your current account first.
            </p>
            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={handleSignOut} style={{ flex: 1, background: C.primary, color: "white", border: "none", borderRadius: 8, padding: "12px", fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.06em", cursor: "pointer" }}>
                SIGN OUT & CONTINUE
              </button>
              <a href="/" style={{ flex: 1, background: "none", color: C.inkMid, border: `1px solid ${C.border}`, borderRadius: 8, padding: "12px", fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.06em", cursor: "pointer", textDecoration: "none", textAlign: "center" }}>
                CANCEL
              </a>
            </div>
          </div>
          <div style={{ textAlign: "center", marginTop: 20, fontSize: 11, color: "#c0bbb9", fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>CARETRACK · BEDSIDE PRACTICE AUDITS<div style={{ marginTop: 4, fontFamily: "'IBM Plex Sans', sans-serif", letterSpacing: 0 }}>{"Pressure injury prevention & safe patient handling"}</div></div>
        </div>
      </div>
    );
  }

  // ── Success state ────────────────────────────────────────────────────────
  if (success) {
    return (
      <div style={{ minHeight: "100vh", background: `linear-gradient(135deg, #e8eff1 0%, #f5f3f1 50%, #f3eef1 100%)`, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ width: "100%", maxWidth: 420 }}>
          <div style={{ textAlign: "center", marginBottom: 36 }}>
            <img src="/hovertech-logo.png" alt="HoverTech" style={{ height: 52, objectFit: "contain" }} />
          </div>
          <div style={{ background: C.surface, borderRadius: 16, padding: "36px", boxShadow: "0 4px 32px rgba(79,110,119,0.10)", textAlign: "center" }}>
            <div style={{ width: 56, height: 56, borderRadius: "50%", background: C.greenLight, border: `1px solid ${C.green}33`, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 20px", fontSize: 24 }}>✓</div>
            <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.green, letterSpacing: "0.12em", marginBottom: 12 }}>ACCOUNT CREATED</div>
            <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, color: C.ink, marginBottom: 12 }}>Welcome to CareTrack</h2>
            <p style={{ fontSize: 13, color: C.inkLight, lineHeight: 1.6 }}>Loading your dashboard...</p>
          </div>
        </div>
      </div>
    );
  }

  // ── Signup form ──────────────────────────────────────────────────────────
  return (
    <div style={{ minHeight: "100vh", background: `linear-gradient(135deg, #e8eff1 0%, #f5f3f1 50%, #f3eef1 100%)`, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
      <div style={{ width: "100%", maxWidth: 420 }}>
        <div style={{ textAlign: "center", marginBottom: 36 }}>
          <img src="/hovertech-logo.png" alt="HoverTech" style={{ height: 52, objectFit: "contain" }} />
        </div>
        <div style={{ background: C.surface, borderRadius: 16, padding: "36px", boxShadow: "0 4px 32px rgba(79,110,119,0.10)" }}>
          <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.primary, letterSpacing: "0.12em", marginBottom: 12 }}>YOU'VE BEEN INVITED</div>
          <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, color: C.ink, marginBottom: 4 }}>Create your account</h2>
          <p style={{ fontSize: 13, color: C.inkLight, marginBottom: 22, lineHeight: 1.6 }}>
            View bedside practice audit reporting for <strong style={{ color: C.ink }}>{invite.hospital}</strong>.
          </p>
          {submitError && <div style={{ background: C.redLight, border: `1px solid #f0c8c8`, borderRadius: 8, padding: "10px 14px", fontSize: 13, color: C.red, marginBottom: 20 }}>⚠ {submitError}</div>}
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>NAME</label>
              <input type="text" value={invite.name} disabled style={{ ...inp, background: C.bg, color: C.inkMid, cursor: "not-allowed" }} />
            </div>
            <div>
              <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>EMAIL</label>
              <input type="email" value={invite.email} disabled style={{ ...inp, background: C.bg, color: C.inkMid, cursor: "not-allowed" }} />
            </div>
            <div>
              <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>PASSWORD</label>
              <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="At least 6 characters" style={inp}
                onFocus={e => e.target.style.borderColor = C.primary}
                onBlur={e => e.target.style.borderColor = C.border} />
            </div>
            <div>
              <label style={{ display: "block", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>CONFIRM PASSWORD</label>
              <input type="password" value={confirm} onChange={e => setConfirm(e.target.value)} placeholder="Repeat your password" style={inp}
                onFocus={e => e.target.style.borderColor = C.primary}
                onBlur={e => e.target.style.borderColor = C.border}
                onKeyDown={e => e.key === "Enter" && handleSignup()} />
            </div>
          </div>
          <button onClick={handleSignup} disabled={submitting} style={{ width: "100%", marginTop: 24, background: C.primary, border: "none", borderRadius: 8, padding: "13px", fontSize: 13, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.08em", color: "white", cursor: submitting ? "not-allowed" : "pointer", opacity: submitting ? 0.7 : 1 }}>
            {submitting ? "CREATING ACCOUNT..." : "CREATE ACCOUNT →"}
          </button>
          <p style={{ textAlign: "center", marginTop: 18, fontSize: 11, color: C.inkFaint, lineHeight: 1.6 }}>
            By creating an account, you agree to access compliance data for {invite.hospital} only as authorised by HoverTech International.
          </p>
        </div>
        <div style={{ textAlign: "center", marginTop: 20, fontSize: 11, color: "#c0bbb9", fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>CARETRACK · BEDSIDE PRACTICE AUDITS<div style={{ marginTop: 4, fontFamily: "'IBM Plex Sans', sans-serif", letterSpacing: 0 }}>{"Pressure injury prevention & safe patient handling"}</div></div>
      </div>
    </div>
  );
};


const MetricInput = ({ metric, num, den, onChange }) => {
  const isNA = num === "na" && den === "na";
  const p = isNA ? null : pct(num, den);
  return (
    <div style={{ background: isNA ? C.surfaceAlt : C.surface, border: `1px solid ${isNA ? C.border : C.border}`, borderRadius: 10, padding: "16px 18px", display: "flex", flexDirection: "column", gap: 10, opacity: isNA ? 0.6 : 1, transition: "opacity 0.2s" }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between" }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 600, color: C.ink, fontFamily: "'Libre Baskerville', serif" }}>{metric.label}</div>
          <div style={{ fontSize: 11, color: C.inkLight, marginTop: 2 }}>{metric.desc}</div>
        </div>
        <button
          onClick={() => { isNA ? (onChange("num", ""), onChange("den", "")) : (onChange("num", "na"), onChange("den", "na")); }}
          style={{ flexShrink: 0, marginLeft: 12, padding: "3px 10px", borderRadius: 20, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.06em", cursor: "pointer", transition: "all 0.15s", border: `1px solid ${isNA ? C.primary : C.border}`, background: isNA ? C.primary : "none", color: isNA ? "white" : C.inkLight }}>
          N/A
        </button>
      </div>
      {!isNA && (
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ flex: 1 }}>
            <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 4 }}>QUALIFYING</label>
            <input type="number" min="0" value={den} onChange={e => onChange("den", e.target.value)} placeholder="0"
              style={{ width: "100%", background: C.surfaceAlt, border: `1px solid ${C.border}`, borderRadius: 6, padding: "8px 10px", fontSize: 16, fontFamily: "'Libre Baskerville', serif", color: C.ink, outline: "none" }}
              onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} />
          </div>
          <div style={{ paddingTop: 18, color: C.inkFaint, fontSize: 18 }}>÷</div>
          <div style={{ flex: 1 }}>
            <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 4 }}>HAD APPLIED</label>
            <input type="number" min="0" value={num} onChange={e => onChange("num", e.target.value)} placeholder="0"
              style={{ width: "100%", background: C.surfaceAlt, border: `1px solid ${C.border}`, borderRadius: 6, padding: "8px 10px", fontSize: 16, fontFamily: "'Libre Baskerville', serif", color: C.ink, outline: "none" }}
              onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} />
          </div>
          <div style={{ paddingTop: 18 }}>
            <div style={{ background: pctBg(p), border: `1px solid ${p !== null ? pctColor(p) + "44" : C.border}`, borderRadius: 8, padding: "8px 12px", minWidth: 60, textAlign: "center" }}>
              <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 18, fontWeight: 600, color: p !== null ? pctColor(p) : C.inkFaint }}>{p !== null ? `${p}%` : "—"}</div>
            </div>
          </div>
        </div>
      )}
      {isNA && (
        <div style={{ fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.05em" }}>NOT APPLICABLE — excluded from calculations</div>
      )}
    </div>
  );
};

const CustomTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 14px", fontSize: 12, boxShadow: "0 4px 12px rgba(0,0,0,0.08)" }}>
      <div style={{ fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, marginBottom: 6, fontSize: 11 }}>{label}</div>
      {payload.map(p => (<div key={p.name} style={{ color: p.color, marginBottom: 2 }}><span style={{ color: C.inkMid }}>{p.name}: </span><strong>{p.value}%</strong></div>))}
    </div>
  );
};

// ── Bed-Level Grid Input ──────────────────────────────────────────────────────
const METRIC_SHORT = {
  matt_applied: "Matt App", wedges_applied: "Wedges App", turning_criteria: "Turn & Repo",
  matt_proper: "Matt Proper", wedges_in_room: "Wedge Room", wedge_offload: "Wedge Off",
  air_supply: "Air Supply", air_reposition: "Air Repo",
};

const createEmptyBed = (metrics, roomNum) => {
  // audit_rule: 2 marks beds created under the v4.5 rule (untouched = not
  // audited, ALL NO available). backfill_untouched_beds.sql skips sessions
  // carrying it, so re-running the history backfill never rewrites them.
  const bed = { room: roomNum !== undefined && roomNum !== null ? String(roomNum) : "", na: false, audit_rule: 2 };
  metrics.forEach(m => { bed[`${m.id}_q`] = "0"; bed[`${m.id}_a`] = "0"; bed[`${m.id}_na`] = false; bed[`${m.id}_touched`] = false; });
  return bed;
};

const BedGrid = ({ metrics, beds, onChange, onAddBed, onRemoveBed, hospital = "" }) => {
  const [activeBed, setActiveBed] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState(""); // "", "starting", "ready", "reading", "error"
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const canvasRef = useRef(null);

  // Keep activeBed in bounds if beds shrink
  const safeIdx = Math.min(activeBed, beds.length - 1);
  useEffect(() => { if (safeIdx !== activeBed) setActiveBed(safeIdx); }, [beds.length]);

  const updateCell = (field, value) => {
    const updated = beds.map((b, i) => i === safeIdx ? { ...b, [field]: value } : b);
    onChange(updated);
  };

  const goTo = (idx) => setActiveBed(Math.max(0, Math.min(idx, beds.length - 1)));

  const addAndGo = () => { onAddBed(); setActiveBed(beds.length); };

  const toggleNa = () => {
    const updated = beds.map((b, i) => i === safeIdx ? { ...b, na: !b.na } : b);
    onChange(updated);
  };

  // Records an audited bed where nothing was in place. Without this, a bed the
  // rep leaves untapped is treated as not audited and drops out of the totals.
  const markAllNo = () => {
    const updated = beds.map((b, i) => {
      if (i !== safeIdx) return b;
      const next = { ...b };
      metrics.forEach(m => {
        if (next[`${m.id}_na`]) return;
        next[`${m.id}_touched`] = true;
        next[`${m.id}_q`] = "1";
        next[`${m.id}_a`] = "0";
      });
      return next;
    });
    onChange(updated);
  };

  // Per-metric totals — eligible bed count as denominator, YES taps as numerator.
  // Beds with nothing recorded are excluded, like N/A beds (see isBedCounted).
  const totals = {};
  const activeBeds = beds.filter(isBedCounted);
  const notAuditedCount = beds.filter(isBedNotAudited).length;
  metrics.forEach(m => {
    const eligible = activeBeds.filter(b => !b[`${m.id}_na`]);
    totals[`${m.id}_q`] = eligible.length;
    totals[`${m.id}_a`] = eligible.reduce((s, b) => s + (b[`${m.id}_a`] === '1' || b[`${m.id}_a`] === 1 ? 1 : 0), 0);
  });

  const openCamera = async () => {
    setScanning(true);
    setScanStatus("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      streamRef.current = stream;
      setScanStatus("ready");
      // Attach stream to video element after modal renders
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play();
        }
      }, 100);
    } catch (err) {
      setScanStatus("error");
    }
  };

  const closeCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setScanning(false);
    setScanStatus("");
  };

  const captureAndRead = async () => {
    if (!videoRef.current || !canvasRef.current) return;
    setScanStatus("reading");
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0);

    try {
      // Load Tesseract from CDN if not already loaded
      if (!window.Tesseract) {
        await new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
          s.onload = resolve;
          s.onerror = reject;
          document.head.appendChild(s);
        });
      }
      const { data: { text } } = await window.Tesseract.recognize(canvas, "eng", {
        tessedit_char_whitelist: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz- ",
      });
      // Extract the most prominent number/room from OCR result
      const cleaned = text.trim().replace(/\n+/g, " ");
      // Look for patterns like "3997", "Room 12", "3N", "4 South", etc.
      const roomMatch = cleaned.match(/\b(\d{3,4}[A-Za-z]?|[A-Za-z]+[\s-]?\d+|\d+[A-Za-z]{1,2})\b/);
      const result = roomMatch ? roomMatch[1] : cleaned.replace(/[^0-9A-Za-z\s-]/g, "").trim().slice(0, 10);
      if (result) {
        updateCell("room", result);
        closeCamera();
      } else {
        setScanStatus("ready"); // no match — let them try again
      }
    } catch {
      setScanStatus("ready");
    }
  };

  const bed = beds[safeIdx] || {};
  const isNa = !!bed.na;

  // Compliance colour for a pct value
  const pctCol = (p) => p === null ? C.inkFaint : p >= 90 ? C.green : p >= 70 ? C.amber : C.red;
  const pctBg2 = (p) => p === null ? C.surfaceAlt : p >= 90 ? C.greenLight : p >= 70 ? C.amberLight : C.redLight;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>

      {/* ── Navigation bar ── */}
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <button onClick={() => goTo(safeIdx - 1)} disabled={safeIdx === 0}
          style={{ width: 36, height: 36, borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, cursor: safeIdx === 0 ? "not-allowed" : "pointer", color: safeIdx === 0 ? C.inkFaint : C.primary, fontSize: 18, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          ‹
        </button>

        {/* Progress dots */}
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6, flexWrap: "wrap" }}>
          {beds.map((b, i) => (
            <button key={i} onClick={() => goTo(i)}
              style={{ width: i === safeIdx ? 24 : 8, height: 8, borderRadius: 4, border: "none", cursor: "pointer", background: i === safeIdx ? C.primary : b.na ? C.amber : C.border, transition: "all 0.2s", padding: 0, flexShrink: 0 }} />
          ))}
        </div>

        <button onClick={() => goTo(safeIdx + 1)} disabled={safeIdx === beds.length - 1}
          style={{ width: 36, height: 36, borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, cursor: safeIdx === beds.length - 1 ? "not-allowed" : "pointer", color: safeIdx === beds.length - 1 ? C.inkFaint : C.primary, fontSize: 18, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          ›
        </button>
      </div>

      {/* ── Bed card ── */}
      <div style={{ background: C.surface, border: `1px solid ${isNa ? C.border : C.primary + "44"}`, borderRadius: 14, overflow: "hidden", opacity: isNa ? 0.6 : 1, transition: "opacity 0.2s" }}>

        {/* Card header */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "12px 16px", background: C.primaryLight, borderBottom: `1px solid ${C.primary}22` }}>
          {/* Wraps on narrow phones now that ALL NO sits beside N/A. */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", rowGap: 8, minWidth: 0 }}>
            <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, letterSpacing: "0.08em" }}>ROOM / BED</span>
            <input type="text" value={bed.room || ""} placeholder={String(safeIdx + 1)}
              onChange={e => updateCell("room", e.target.value)}
              style={{ width: 80, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 8px", fontSize: 14, fontFamily: "'IBM Plex Mono', monospace", fontWeight: 600, color: C.primary, outline: "none" }}
              onFocus={e => { e.target.style.borderColor = C.primary; if (!bed.room) updateCell("room", String(safeIdx + 1)); }}
              onBlur={e => e.target.style.borderColor = C.border} />
            <button onClick={openCamera} title="Scan room number"
              style={{ width: 30, height: 30, borderRadius: 6, border: `1px solid ${C.border}`, background: C.surface, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, padding: 0, flexShrink: 0 }}>
              📷
            </button>
            <button onClick={toggleNa}
              style={{ padding: "4px 10px", borderRadius: 6, border: `1px solid ${isNa ? C.amber : C.border}`, background: isNa ? C.amberLight : "none", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: isNa ? C.amber : C.inkLight, cursor: "pointer", letterSpacing: "0.05em", fontWeight: isNa ? 700 : 400, transition: "all 0.15s" }}>
              {isNa ? "✓ N/A" : "N/A"}
            </button>
            {!isNa && (
              <button onClick={markAllNo} title="Mark every metric NO for this bed"
                style={{ padding: "4px 10px", borderRadius: 6, border: `1px solid ${C.red}44`, background: "none", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.red, cursor: "pointer", letterSpacing: "0.05em", whiteSpace: "nowrap" }}>
                ALL NO
              </button>
            )}
          </div>
          <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.06em" }}>{safeIdx + 1} of {beds.length}</span>
        </div>

        {/* Metric rows — checkbox mode */}
        <div style={{ padding: "8px 16px 16px" }}>
          {metrics.map((m, mi) => {
            const metricNa = !!bed[`${m.id}_na`];
            const rawA = bed[`${m.id}_a`];
            // Default to NO (compliant === false). _touched is a separate flag that
            // records whether the user has actively tapped — used by the progress bar
            // and auto-sum to distinguish "intentionally NO" from "untouched default".
            const touched = !!bed[`${m.id}_touched`];
            const compliant = rawA === "1" || rawA === 1;

            const toggleCompliant = () => {
              if (metricNa) return;
              const updated = beds.map((b, i) => i === safeIdx ? {
                ...b,
                [`${m.id}_touched`]: true,
                [`${m.id}_q`]: "1",
                [`${m.id}_a`]: compliant ? "0" : "1",
              } : b);
              onChange(updated);
            };

            const btnBg     = metricNa ? C.surfaceAlt : compliant ? C.greenLight : C.redLight;
            const btnBorder = metricNa ? C.border : compliant ? C.green + "66" : C.red + "66";
            const btnColor  = metricNa ? C.inkFaint : compliant ? C.green : C.red;
            const btnIcon   = compliant ? "✓" : "✗";
            const btnLabel  = compliant ? "YES" : "NO";

            return (
              <div key={m.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderBottom: mi < metrics.length - 1 ? `1px solid ${C.border}` : "none", opacity: metricNa ? 0.4 : 1, transition: "opacity 0.15s" }}>
                {/* Metric name */}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: C.ink, lineHeight: 1.3 }}>{m.label}</div>
                  {m.desc && <div style={{ fontSize: 10, color: C.inkLight, marginTop: 1 }}>{m.desc}</div>}
                </div>

                {/* Big tap checkbox button */}
                <button onClick={toggleCompliant} disabled={metricNa}
                  style={{ flexShrink: 0, width: 72, height: 56, borderRadius: 10, border: `2px solid ${btnBorder}`, background: btnBg, cursor: metricNa ? "not-allowed" : "pointer", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, transition: "all 0.15s", WebkitTapHighlightColor: "transparent" }}>
                  <span style={{ fontSize: 22, lineHeight: 1, color: btnColor, fontWeight: 700 }}>{btnIcon}</span>
                  <span style={{ fontSize: 8, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.06em", color: btnColor, fontWeight: 700 }}>{btnLabel}</span>
                </button>

                {/* N/A toggle */}
                <button onClick={() => updateCell(`${m.id}_na`, !metricNa)}
                  style={{ flexShrink: 0, padding: "4px 8px", borderRadius: 6, border: `1px solid ${metricNa ? C.amber : C.border}`, background: metricNa ? C.amberLight : "none", fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, fontWeight: metricNa ? 700 : 400, color: metricNa ? C.amber : C.inkFaint, cursor: "pointer", transition: "all 0.15s", letterSpacing: "0.04em" }}>
                  N/A
                </button>
              </div>
            );
          })}
        </div>

        {/* Card footer — actions */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 16px", borderTop: `1px solid ${C.border}`, background: C.bg }}>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => goTo(safeIdx - 1)} disabled={safeIdx === 0}
              style={{ padding: "7px 16px", borderRadius: 8, border: `1px solid ${C.border}`, background: C.surface, fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: safeIdx === 0 ? C.inkFaint : C.inkMid, cursor: safeIdx === 0 ? "not-allowed" : "pointer", letterSpacing: "0.04em" }}>
              ← PREV
            </button>
            {safeIdx < beds.length - 1 ? (
              <button onClick={() => goTo(safeIdx + 1)}
                style={{ padding: "7px 16px", borderRadius: 8, border: "none", background: C.primary, fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.04em" }}>
                NEXT →
              </button>
            ) : (
              <button onClick={addAndGo}
                style={{ padding: "7px 16px", borderRadius: 8, border: `1px dashed ${C.primary}`, background: C.primaryLight, fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, cursor: "pointer", letterSpacing: "0.04em" }}>
                + ADD BED
              </button>
            )}
          </div>
          {beds.length > 1 && (
            <button onClick={() => {
              if (!window.confirm(`Delete Bed ${safeIdx + 1}${beds[safeIdx]?.room ? ` (${beds[safeIdx].room})` : ""}? This cannot be undone.`)) return;
              onRemoveBed(safeIdx);
              goTo(Math.max(0, safeIdx - 1));
            }}
              style={{ padding: "7px 12px", borderRadius: 8, border: `1px solid ${C.red}44`, background: C.redLight, fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.red, cursor: "pointer", letterSpacing: "0.04em" }}>
              DELETE BED
            </button>
          )}
        </div>
      </div>

      {/* ── Totals summary strip — grouped by bucket ── */}
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "12px 16px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, letterSpacing: "0.1em", fontWeight: 600 }}>ALL BEDS — TOTALS</div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
            {beds.some(b => b.na) && <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.amber, letterSpacing: "0.06em" }}>{beds.filter(b => b.na).length} N/A EXCLUDED</div>}
            {notAuditedCount > 0 && <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.06em" }}>{notAuditedCount} NOT AUDITED — EXCLUDED</div>}
          </div>
        </div>
        {getBuckets(hospital).map(bucket => {
          const bucketMetrics = metrics.filter(m => bucket.ids.includes(m.id));
          if (bucketMetrics.length === 0) return null;
          return (
            <div key={bucket.label} style={{ marginBottom: 10 }}>
              <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>{bucket.label.toUpperCase()}</div>
              <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(bucketMetrics.length, 4)}, 1fr)`, gap: 8 }}>
                {bucketMetrics.map(m => {
                  const q = totals[`${m.id}_q`];
                  const a = totals[`${m.id}_a`];
                  const p = q > 0 ? Math.round((a / q) * 100) : null;
                  return (
                    <div key={m.id} style={{ background: p !== null ? pctBg2(p) : C.bg, border: `1px solid ${p !== null ? pctCol(p) + "33" : C.border}`, borderRadius: 8, padding: "7px 12px" }}>
                      <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, marginBottom: 4, lineHeight: 1.3 }}>{METRIC_SHORT[m.id] || m.label}</div>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
                        <span style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 15, fontWeight: 700, color: p !== null ? pctCol(p) : C.inkFaint }}>
                          {p !== null ? `${p}%` : "—"}
                        </span>
                        {q > 0 && <span style={{ fontSize: 10, color: C.inkLight }}>{a}/{q}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Camera scan modal ── */}
      {scanning && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.85)", zIndex: 1100, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
          <div style={{ width: "100%", maxWidth: 440, background: C.surface, borderRadius: "20px 20px 0 0", position: "absolute", bottom: 0, padding: "20px 20px 36px" }}>

            {/* Header */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 600, color: C.ink }}>Scan Room Number</div>
                <div style={{ fontSize: 12, color: C.inkMid, marginTop: 2 }}>Point camera at the room placard</div>
              </div>
              <button onClick={closeCamera} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 8, width: 32, height: 32, cursor: "pointer", fontSize: 16, color: C.inkLight, display: "flex", alignItems: "center", justifyContent: "center" }}>✕</button>
            </div>

            {/* Viewfinder */}
            <div style={{ position: "relative", borderRadius: 12, overflow: "hidden", background: "#000", aspectRatio: "4/3", marginBottom: 16 }}>
              {scanStatus === "starting" && (
                <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "white", fontSize: 13 }}>Starting camera...</div>
              )}
              {scanStatus === "error" && (
                <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 20 }}>
                  <span style={{ fontSize: 28 }}>🚫</span>
                  <div style={{ color: "white", fontSize: 13, textAlign: "center" }}>Camera access denied. Please allow camera permission in your browser settings.</div>
                </div>
              )}
              <video ref={videoRef} autoPlay playsInline muted
                style={{ width: "100%", height: "100%", objectFit: "cover", display: scanStatus === "error" ? "none" : "block" }} />
              {/* Targeting overlay */}
              {(scanStatus === "ready" || scanStatus === "reading") && (
                <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
                  <div style={{ width: "60%", height: "35%", border: `2px solid ${C.primary}`, borderRadius: 8, boxShadow: `0 0 0 2000px rgba(0,0,0,0.35)` }} />
                </div>
              )}
              {scanStatus === "reading" && (
                <div style={{ position: "absolute", bottom: 12, left: 0, right: 0, textAlign: "center" }}>
                  <span style={{ background: "rgba(0,0,0,0.7)", color: "white", fontSize: 12, padding: "4px 12px", borderRadius: 20, fontFamily: "'IBM Plex Mono', monospace" }}>Reading...</span>
                </div>
              )}
            </div>

            {/* Hidden canvas for OCR */}
            <canvas ref={canvasRef} style={{ display: "none" }} />

            {/* Capture button */}
            {(scanStatus === "ready" || scanStatus === "reading") && (
              <button onClick={captureAndRead} disabled={scanStatus === "reading"}
                style={{ width: "100%", padding: "14px", background: scanStatus === "reading" ? C.surfaceAlt : C.primary, border: "none", borderRadius: 10, fontSize: 13, fontFamily: "'IBM Plex Mono', monospace", color: scanStatus === "reading" ? C.inkLight : "white", cursor: scanStatus === "reading" ? "not-allowed" : "pointer", letterSpacing: "0.08em" }}>
                {scanStatus === "reading" ? "READING ROOM NUMBER..." : "📷  CAPTURE"}
              </button>
            )}

          </div>
        </div>
      )}

    </div>
  );
};

const HospitalInput = ({ value, onChange, hospitals, entries = [] }) => {
  const [open, setOpen] = useState(false);
  const [filtered, setFiltered] = useState([]);
  const ref = useRef(null);
  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const lastVisited = (hospital) => {
    const sessions = entries.filter(e => e.hospital === hospital && e.date);
    if (!sessions.length) return null;
    const latest = sessions.map(e => e.date).sort().reverse()[0];
    const days = Math.floor((new Date() - new Date(latest)) / 86400000);
    return days;
  };

  const dayLabel = (days) => {
    if (days === 0) return { text: "today", color: C.green };
    if (days === 1) return { text: "yesterday", color: C.green };
    if (days <= 19) return { text: `${days}d ago`, color: C.green };
    if (days <= 30) return { text: `${days}d ago`, color: C.amber };
    return { text: `${days}d ago`, color: C.red };
  };

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>HOSPITAL NAME <span style={{ color: C.red }}>*</span></label>
      <div style={{ position: "relative" }}>
        <input type="text" value={value}
          onChange={e => { onChange(e.target.value); setFiltered(hospitals.filter(h => h.toLowerCase().includes(e.target.value.toLowerCase()) && h !== e.target.value)); setOpen(true); }}
          onFocus={() => { setFiltered(hospitals.filter(h => h !== value)); setOpen(hospitals.length > 0); }}
          placeholder="Enter or select hospital..."
          style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 36px 10px 12px", fontSize: 14, color: C.ink, outline: "none" }} />
        {hospitals.length > 0 && <button onClick={() => setOpen(o => !o)} style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", cursor: "pointer", color: C.inkLight, fontSize: 12 }}>▾</button>}
      </div>
      {open && filtered.length > 0 && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, boxShadow: "0 4px 16px rgba(0,0,0,0.08)", zIndex: 100, marginTop: 4, overflow: "hidden" }}>
          {filtered.map(h => {
            const days = lastVisited(h);
            const dl = days !== null ? dayLabel(days) : null;
            return (
              <div key={h} onClick={() => { onChange(h); setOpen(false); }}
                style={{ padding: "10px 14px", fontSize: 14, color: C.ink, cursor: "pointer", borderBottom: `1px solid ${C.border}`, display: "flex", alignItems: "center", justifyContent: "space-between" }}
                onMouseEnter={e => e.currentTarget.style.background = C.surfaceAlt}
                onMouseLeave={e => e.currentTarget.style.background = "none"}>
                <span>{h}</span>
                {dl && <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: dl.color, letterSpacing: "0.05em", flexShrink: 0, marginLeft: 10 }}>{dl.text}</span>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

// ── Unit name normalisation ───────────────────────────────────────────────────
// Unit names were free text: every capitalisation, spacing and stray-space
// variant a rep typed became its own unit, splitting one ward's compliance
// across several buckets. Northwell LIJ alone had 65 spellings of 27 units.
//
// JS trim() does NOT strip \u00A0 (NBSP), \u200B (zero-width) or \uFEFF (BOM),
// so those are translated to spaces explicitly before whitespace is collapsed.
const INVISIBLE_RE = /[\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]/g;
const UNIT_ACRONYMS = ["CTICU", "TSICU", "CVICU", "NSICU", "MICU", "SICU", "NICU", "PICU", "PACU", "CCU", "CSSU", "RCU", "CTI", "ED", "OR"];

const normalizeUnit = (raw) => {
  if (raw === null || raw === undefined) return "";
  const s = String(raw).replace(INVISIBLE_RE, " ").replace(/\s+/g, " ").trim();
  if (!s) return "";

  // Floor units: "8north" / "4 SOUTH" / "9 tower " -> "8 North" / "4 South" / "9 Tower"
  const floor = s.match(/^(\d+)\s*(north|south|east|west|tower)$/i);
  if (floor) {
    const w = floor[2].toLowerCase();
    return `${floor[1]} ${w.charAt(0).toUpperCase()}${w.slice(1)}`;
  }

  // ICU family with optional trailing number: "micu 2" / "MICU2 " -> "MICU2"
  const icu = s.match(/^([A-Za-z]{2,6})\s*(\d*)$/);
  if (icu && UNIT_ACRONYMS.includes(icu[1].toUpperCase())) return icu[1].toUpperCase() + icu[2];

  // Tower shorthand: "t4" -> "T4"
  if (/^t\d+$/i.test(s)) return s.toUpperCase();

  // Anything the rules don't recognise passes through cleaned but uncased.
  // Force-titlecasing arbitrary names would mangle legitimate unit labels;
  // the admin Merge Units panel is the right tool for those.
  return s;
};

// Grouping key — two spellings that share a key are the same unit.
const unitKey = (raw) => normalizeUnit(raw).toLowerCase();

// ── Hospital/Unit localStorage helpers ────────────────────────────────────────
const getHospitalData = () => {
  try { return JSON.parse(localStorage.getItem("caretrack_hospital_data") || "{}"); } catch { return {}; }
};
const saveHospitalData = (data) => {
  localStorage.setItem("caretrack_hospital_data", JSON.stringify(data));
};
const getUnitsForHospital = (hospital) => {
  if (!hospital) return [];
  const data = getHospitalData();
  const raw = data[hospital]?.units || [];
  // Collapse legacy picklist entries saved before normalisation existed, so an
  // existing device doesn't keep offering "4 south" alongside "4 South".
  const seen = new Map();
  raw.forEach(u => {
    const clean = normalizeUnit(u);
    if (clean && !seen.has(unitKey(clean))) seen.set(unitKey(clean), clean);
  });
  return [...seen.values()].sort();
};
const getProtocolForUnit = (hospital, unit) => {
  if (!hospital || !unit) return "";
  const data = getHospitalData();
  return data[hospital]?.protocols?.[unit] || "";
};
const saveHospitalUnit = (hospital, unit, protocol) => {
  const clean = normalizeUnit(unit);
  if (!hospital || !clean) return;
  const data = getHospitalData();
  if (!data[hospital]) data[hospital] = { units: [], protocols: {} };
  // Case-insensitive membership test — includes() alone let "4 south" in
  // alongside "4 South" and is how the picklist accumulated duplicates.
  if (!data[hospital].units.some(u => unitKey(u) === unitKey(clean))) data[hospital].units.push(clean);
  if (protocol) data[hospital].protocols[clean] = protocol;
  saveHospitalData(data);
};
const getBedCount = (hospital, unit) => {
  if (!hospital || !unit) return 0;
  const data = getHospitalData();
  return data[hospital]?.bedCounts?.[unit] || 0;
};
const saveBedCount = (hospital, unit, count) => {
  if (!hospital || !unit) return;
  const data = getHospitalData();
  if (!data[hospital]) data[hospital] = { units: [], protocols: {} };
  if (!data[hospital].bedCounts) data[hospital].bedCounts = {};
  data[hospital].bedCounts[unit] = count;
  saveHospitalData(data);
};
const getBedRooms = (hospital, unit) => {
  if (!hospital || !unit) return [];
  const data = getHospitalData();
  return data[hospital]?.bedRooms?.[unit] || [];
};
const saveBedRooms = (hospital, unit, rooms) => {
  if (!hospital || !unit) return;
  const data = getHospitalData();
  if (!data[hospital]) data[hospital] = { units: [], protocols: {} };
  if (!data[hospital].bedRooms) data[hospital].bedRooms = {};
  data[hospital].bedRooms[unit] = rooms;
  saveHospitalData(data);
};

// ── Unit Input (picklist from saved units for selected hospital) ──────────────
const UnitInput = ({ value, onChange, hospital }) => {
  const [open, setOpen] = useState(false);
  const [units, setUnits] = useState([]);
  const ref = useRef(null);

  useEffect(() => {
    setUnits(getUnitsForHospital(hospital));
  }, [hospital]);

  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const filtered = units.filter(u => u.toLowerCase().includes(value.toLowerCase()) && u !== value);

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>LOCATION / UNIT <span style={{ color: C.red }}>*</span></label>
      <div style={{ position: "relative" }}>
        <input type="text" value={value}
          onChange={e => { onChange(e.target.value); setOpen(true); }}
          placeholder="e.g. 3 North, ICU, 4 South"
          style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 36px 10px 12px", fontSize: 14, color: C.ink, outline: "none" }}
          onFocus={e => { e.target.style.borderColor = C.primary; setOpen(units.length > 0); }}
          onBlur={e => {
            e.target.style.borderColor = C.border;
            // Snap to the spelling already on file when the typed text resolves
            // to the same unit. Without this a rep who types "4 south" and never
            // taps the suggestion creates a second unit.
            const cleaned = normalizeUnit(value);
            const match = units.find(u => unitKey(u) === unitKey(cleaned));
            const next = match || cleaned;
            if (next !== value) onChange(next);
          }}
        />
        {units.length > 0 && <button onClick={() => setOpen(o => !o)} style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", cursor: "pointer", color: C.inkLight, fontSize: 12 }}>▾</button>}
      </div>
      {open && filtered.length > 0 && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, boxShadow: "0 4px 16px rgba(0,0,0,0.08)", zIndex: 100, marginTop: 4, overflow: "hidden" }}>
          {filtered.map(u => (
            <div key={u} onClick={() => { onChange(u); setOpen(false); }}
              style={{ padding: "10px 14px", fontSize: 14, color: C.ink, cursor: "pointer", borderBottom: `1px solid ${C.border}` }}
              onMouseEnter={e => e.currentTarget.style.background = C.surfaceAlt}
              onMouseLeave={e => e.currentTarget.style.background = "none"}>{u}</div>
          ))}
        </div>
      )}
    </div>
  );
};

// ── Unit Manager ─────────────────────────────────────────────────────────────
const UnitManagerBody = ({ onClose, clinicalHospital = null }) => {
  const [data, setData] = useState(getHospitalData());
  const [editKey, setEditKey] = useState(null); // "hospital::unit"
  const [editVal, setEditVal] = useState("");

  // When a clinical hospital is passed, only show units for that hospital
  const hospitals = clinicalHospital
    ? (data[clinicalHospital] ? [clinicalHospital] : [])
    : Object.keys(data).sort();

  const renameUnit = (hospital, oldUnit, newUnit) => {
    if (!newUnit.trim() || newUnit === oldUnit) { setEditKey(null); return; }
    const d = { ...data };
    d[hospital].units = d[hospital].units.map(u => u === oldUnit ? newUnit.trim() : u);
    if (d[hospital].protocols[oldUnit]) {
      d[hospital].protocols[newUnit.trim()] = d[hospital].protocols[oldUnit];
      delete d[hospital].protocols[oldUnit];
    }
    saveHospitalData(d);
    setData(d);
    setEditKey(null);
  };

  const deleteUnit = (hospital, unit) => {
    if (!window.confirm(`Delete "${unit}" from ${hospital}? This only removes it from the picklist.`)) return;
    const d = { ...data };
    d[hospital].units = d[hospital].units.filter(u => u !== unit);
    delete d[hospital].protocols[unit];
    if (d[hospital].units.length === 0) delete d[hospital];
    saveHospitalData(d);
    setData(d);
  };

  if (hospitals.length === 0) return (
    <div style={{ textAlign: "center", padding: "40px 0", color: C.inkLight, fontSize: 13 }}>
      {clinicalHospital
        ? `No saved units for ${clinicalHospital} yet. Units are saved automatically when sessions are logged.`
        : "No saved units yet. Units are saved automatically when you log sessions."}
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {hospitals.map(hospital => (
        <div key={hospital}>
          <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, letterSpacing: "0.08em", marginBottom: 8, fontWeight: 600 }}>{hospital}</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {(data[hospital]?.units || []).map(unit => {
              const key = `${hospital}::${unit}`;
              const isEditing = editKey === key;
              return (
                <div key={unit} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", background: C.bg, borderRadius: 8, border: `1px solid ${C.border}` }}>
                  {isEditing ? (
                    <>
                      <input autoFocus value={editVal} onChange={e => setEditVal(e.target.value)}
                        onKeyDown={e => { if (e.key === "Enter") renameUnit(hospital, unit, editVal); if (e.key === "Escape") setEditKey(null); }}
                        style={{ flex: 1, background: C.surface, border: `1px solid ${C.primary}`, borderRadius: 6, padding: "4px 8px", fontSize: 13, color: C.ink, outline: "none" }} />
                      <button onClick={() => renameUnit(hospital, unit, editVal)} style={{ background: C.primary, border: "none", borderRadius: 6, padding: "4px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer" }}>SAVE</button>
                      <button onClick={() => setEditKey(null)} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer" }}>CANCEL</button>
                    </>
                  ) : (
                    <>
                      <span style={{ flex: 1, fontSize: 13, color: C.ink }}>{unit}</span>
                      <button onClick={() => { setEditKey(key); setEditVal(unit); }} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "3px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, cursor: "pointer" }}>RENAME</button>
                      <button onClick={() => deleteUnit(hospital, unit)} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "3px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.red, cursor: "pointer" }}>DELETE</button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
      <button onClick={onClose} style={{ width: "100%", background: C.primary, border: "none", borderRadius: 8, padding: "12px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.06em", marginTop: 8 }}>DONE</button>
    </div>
  );
};

const FilterBar = ({ value, onChange, label, hospitals, locked = false }) => (
  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }} className="filter-bar">
    <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.08em" }}>{label}</span>
    {locked ? (
      <div style={{ padding: "6px 14px", borderRadius: 20, fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", border: `1px solid ${C.primary}`, background: C.primary, color: "white", minHeight: 36, display: "flex", alignItems: "center", gap: 6, cursor: "default" }}>
        <span>{value}</span>
        <span style={{ fontSize: 10, opacity: 0.75 }}>🔒</span>
      </div>
    ) : ["All", ...hospitals].map(h => (
      <button key={h} onClick={() => onChange(h)}
        style={{ padding: "6px 14px", borderRadius: 20, fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", cursor: "pointer", transition: "all 0.15s", border: `1px solid ${value === h ? C.primary : C.border}`, background: value === h ? C.primary : "none", color: value === h ? "white" : C.inkMid, minHeight: 36 }}>
        {h}
      </button>
    ))}
  </div>
);

// Multi-select variant of FilterBar. `values` is an array; empty array = "All".
const MultiFilterBar = ({ values, onChange, label, options }) => {
  const allOn = values.length === 0;
  const chip = (on) => ({ padding: "6px 14px", borderRadius: 20, fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", cursor: "pointer", transition: "all 0.15s", border: `1px solid ${on ? C.primary : C.border}`, background: on ? C.primary : "none", color: on ? "white" : C.inkMid, minHeight: 36 });
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }} className="filter-bar">
      <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.08em" }}>{label}{values.length > 1 ? ` (${values.length})` : ""}</span>
      <button onClick={() => onChange([])} style={chip(allOn)}>All</button>
      {options.map(o => {
        const on = values.includes(o);
        return (
          <button key={o} aria-pressed={on}
            onClick={() => onChange(on ? values.filter(x => x !== o) : [...values, o])}
            style={chip(on)}>
            {on && values.length > 1 ? "✓ " : ""}{o}
          </button>
        );
      })}
    </div>
  );
};

// ── Email Modal ───────────────────────────────────────────────────────────────

// ── Main App ──────────────────────────────────────────────────────────────────
export default function App() {
  const [user, setUser] = useState(null);
  const [viewAsUser, setViewAsUser] = useState(null); // { email, full_name } when admin is impersonating
  const [authLoading, setAuthLoading] = useState(true);
  const [showPasswordReset, setShowPasswordReset] = useState(false);
  const [tab, setTab] = useState("log");
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [allEntries, setAllEntries] = useState([]); // metric-only, for national avg
  const [networkStats, setNetworkStats] = useState(null); // rounded hospital/unit/audit counts (server-side)
  const [allEntriesFull, setAllEntriesFull] = useState([]); // admin only, full data
  const [dbError, setDbError] = useState(null);

  // Auto-dismiss the DB error banner after 30 seconds. If a real outage persists,
  // the next failed fetch will set it again. This prevents a transient hiccup from
  // showing a permanent red banner until the user hard-refreshes.
  useEffect(() => {
    if (!dbError) return;
    const t = setTimeout(() => setDbError(null), 30000);
    return () => clearTimeout(t);
  }, [dbError]);
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  // ── New-version check (v4.6) ─────────────────────────────────────────────
  // service-worker.js never changes between deploys, so the browser never sees
  // an SW update and a long-open tab or installed app keeps running the old
  // bundle. Instead: compare the main.<hash>.js this page loaded with the one
  // the live index.html references. Different name = new deploy → banner.
  // Never reloads on its own, so an unsaved session is never lost.
  const [updateReady, setUpdateReady] = useState(false);
  useEffect(() => {
    const BUNDLE = /\/static\/js\/main\.[\w]+\.js/;
    const running = [...document.scripts].map(sc => sc.src).find(src => BUNDLE.test(src));
    if (!running) return;                       // dev server: no hashed bundle
    const runningName = running.match(BUNDLE)[0];
    let stopped = false;
    let lastCheck = 0;
    const check = async () => {
      if (stopped || document.visibilityState !== "visible" || !navigator.onLine) return;
      if (Date.now() - lastCheck < 60 * 1000) return; // at most once a minute
      lastCheck = Date.now();
      try {
        const res = await fetch(`/index.html?v=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) return;
        const live = (await res.text()).match(BUNDLE);
        if (live && live[0] !== runningName && !stopped) setUpdateReady(true);
      } catch { /* offline or blocked — try again next time */ }
    };
    const id = setInterval(check, 5 * 60 * 1000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    check();
    return () => {
      stopped = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);
  const [offlineQueue, setOfflineQueue] = useState(() => {
    try { return JSON.parse(localStorage.getItem("caretrack_offline_queue") || "[]"); } catch { return []; }
  });
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState(null);
  const [auditLog, setAuditLog] = useState([]);
  const [userProfiles, setUserProfiles] = useState([]);
  const [adminSection, setAdminSection] = useState("sessions"); // sessions | audit | users | hospitals | auto_reports
  const [reportSchedules, setReportSchedules] = useState([]);
  const [showNewSchedule, setShowNewSchedule] = useState(false);
  const [scheduleForm, setScheduleForm] = useState({ name: "", hospitals: [], recipients: "", frequency: "monthly", dayOfMonth: "1", dayOfWeek: "1", sendHour: "9", period: "30d", attachments: "pdf", metrics: ["matt_applied","wedges_applied","turning_criteria","matt_proper","wedges_in_room","wedge_offload","air_supply"] });
  const [editingScheduleId, setEditingScheduleId] = useState(null);
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [scheduleSending, setScheduleSending] = useState(null);
  const [deletionRequestModal, setDeletionRequestModal] = useState(null); // { session } | null
  const [deletionRequestReason, setDeletionRequestReason] = useState("");
  const [reassignFrom, setReassignFrom] = useState(null);
  const [reassignTo, setReassignTo] = useState("");
  const [hospitalRenameFrom, setHospitalRenameFrom] = useState("");
  const [hospitalRenameTo, setHospitalRenameTo] = useState("");
  const [hospitalRenaming, setHospitalRenaming] = useState(false);
  const [sfSyncing, setSfSyncing] = useState({});
  const [configuringHospital, setConfiguringHospital] = useState(null);
  const [hospitalRenameResult, setHospitalRenameResult] = useState(null);
  const [mergeUnitsHospital, setMergeUnitsHospital] = useState("");
  const [mergeUnitsFrom, setMergeUnitsFrom] = useState("");
  const [mergeUnitsTo, setMergeUnitsTo] = useState("");
  const [mergingUnits, setMergingUnits] = useState(false);
  const [mergeUnitsResult, setMergeUnitsResult] = useState(null);
  const [dismissedDuplicates, setDismissedDuplicates] = useState(() => {
    try { return JSON.parse(localStorage.getItem("caretrack_dismissed_dupes") || "[]"); } catch { return []; }
  });
  const [editingNameId, setEditingNameId] = useState(null);
  const [editingNameValue, setEditingNameValue] = useState("");
  const [editingNameSaving, setEditingNameSaving] = useState(false); // { count, error }

  // PWA install prompt
  const [pwaPrompt, setPwaPrompt] = useState(null); // deferred BeforeInstallPromptEvent
  const [showInstallBanner, setShowInstallBanner] = useState(false);
  const [installDismissed, setInstallDismissed] = useState(() => !!localStorage.getItem("caretrack_install_dismissed"));

  // User invite (admin)
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState("rep");
  const [inviteRegion, setInviteRegion] = useState("");
  const [inviting, setInviting] = useState(false);
  const [inviteResult, setInviteResult] = useState(null); // { ok, message }

  // Onboarding
  const [showOnboarding, setShowOnboarding] = useState(() => !localStorage.getItem("caretrack_onboarded"));
  const [showChecklist, setShowChecklist] = useState(() => !localStorage.getItem("caretrack_checklist_dismissed"));
  const [onboardingStep, setOnboardingStep] = useState(0);
  const [practiceBedGrid, setPracticeBedGrid] = useState(() => {
    try { return [1, 2, 3, 4].map(n => createEmptyBed(METRICS, n)); }
    catch { return []; }
  });
  const [practiceSaving, setPracticeSaving] = useState(false);
  const [practiceError, setPracticeError] = useState(null);
  const [practiceSessionId, setPracticeSessionId] = useState(null);

  // Changelog
  const [darkMode, setDarkMode] = useState(() => {
    const saved = localStorage.getItem("caretrack_dark");
    if (saved !== null) return saved === "true";
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
  });

  // Follow system preference changes unless user has manually overridden
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const handler = (e) => {
      if (localStorage.getItem("caretrack_dark") === null) setDarkMode(e.matches);
    };
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  // Sync global C palette every render so all inline styles pick it up
  Object.assign(C, darkMode ? DARK : LIGHT);

  const [showChangelog, setShowChangelog] = useState(false);
  const [showUnitManager, setShowUnitManager] = useState(false);
  const [printSession, setPrintSession] = useState(null);
  const lastSeenVersion = localStorage.getItem("caretrack_changelog_seen");
  const CURRENT_VERSION = "4.9";
  const [changelogBadge, setChangelogBadge] = useState(lastSeenVersion !== CURRENT_VERSION);

  // White-label
  const [hospitalBranding, setHospitalBranding] = useState({});
  const [showBrandingEditor, setShowBrandingEditor] = useState(false);
  const [expandedBrandingHospital, setExpandedBrandingHospital] = useState(null);
  const [copyBrandingTo, setCopyBrandingTo] = useState(null);
  const [sfSuggestions, setSfSuggestions] = useState({}); // { hospitalName: [{ id, name }] }

  // Clinical invites (admin)
  const [clinicalInvites, setClinicalInvites] = useState([]);
  const [hospitalList, setHospitalList] = useState([]); // from hospital_branding table
  const [inviteForm, setInviteForm] = useState({ hospital: "", rep_id: "", name: "", email: "" });
  const [addingNewHospital, setAddingNewHospital] = useState(false);
  const [sendingInvite, setSendingInvite] = useState(false);
  const [inviteError, setInviteError] = useState(null);
  const [inviteSuccess, setInviteSuccess] = useState(null);
  const [resendingId, setResendingId] = useState(null);
  const [copiedInviteId, setCopiedInviteId] = useState(null);
  const [editingRepInviteId, setEditingRepInviteId] = useState(null); // which accepted invite is currently being edited
  const [editingRepNewId, setEditingRepNewId] = useState(""); // new rep_id chosen in the edit dropdown
  const [savingRepChange, setSavingRepChange] = useState(false);

  // Excel export
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [form, setForm] = useState(defaultForm());
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [savedAt, setSavedAt] = useState(null);
  const [saveError, setSaveError] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [editSaving, setEditSaving] = useState(false);
  const [photos, setPhotos] = useState([]); // files staged for new session
  const [photoUploading, setPhotoUploading] = useState(false);
  const [expandedPhotos, setExpandedPhotos] = useState(null); // lightbox URL or null
  const [editPhotos, setEditPhotos] = useState([]); // files staged for edit

  // Bed-level grid input mode
  const [inputMode, setInputMode] = useState(() => localStorage.getItem("caretrack_input_mode") || "grid"); // "simple" | "grid"
  const [auditHeelBoots, setAuditHeelBoots] = useState(false);
  const [auditTurnClock, setAuditTurnClock] = useState(false);
  const [auditAirSupplyConnected, setAuditAirSupplyConnected] = useState(false);
  const [bedGrid, setBedGrid] = useState([]);
  const [bedCount, setBedCount] = useState(0);
  const lastGridKey = useRef("");
  const [summary, setSummary] = useState("");
  const [summarizing, setSummarizing] = useState(false);
  const [selectedMetrics, setSelectedMetrics] = useState(() => {
    try { const s = JSON.parse(localStorage.getItem("caretrack_chart_metrics")); return s || METRICS.slice(0, 3).map(m => m.id); } catch { return METRICS.slice(0, 3).map(m => m.id); }
  });
  const [hiddenMetrics, setHiddenMetrics] = useState(() => {
    try { return JSON.parse(localStorage.getItem("caretrack_hidden_metrics")) || []; } catch { return []; }
  });
  const toggleHideMetric = (id) => {
    setHiddenMetrics(prev => {
      const next = prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id];
      localStorage.setItem("caretrack_hidden_metrics", JSON.stringify(next));
      return next;
    });
  };
  const [hospitalFilter, setHospitalFilter] = useState("All");
  const [hospitalMultiFilter, setHospitalMultiFilter] = useState([]); // admin/VP-only multi-hospital filter for Dashboard
  const [userSearch, setUserSearch] = useState(""); // admin User Management search box
  const [unitFilters, setUnitFilters] = useState([]); // Dashboard unit multi-select; empty = all units
  const [repFilter, setRepFilter] = useState("All");
  const [regionSortBy, setRegionSortBy] = useState("avg");
  const [regionSortDir, setRegionSortDir] = useState("desc");
  const [regionVPFilter, setRegionVPFilter] = useState("All");
  const [repChartMode, setRepChartMode] = useState("sessions");
  const [repChartPeriod, setRepChartPeriod] = useState("all");
  const [historyHospitalFilter, setHistoryHospitalFilter] = useState("All");
  const [historyUnitFilter, setHistoryUnitFilter] = useState("All");
  const [historySearch, setHistorySearch] = useState("");
  const [expandedNotes, setExpandedNotes] = useState(new Set());
  const [perfPeriod, setPerfPeriod] = useState("all");
  const [performersView, setPerformersView] = useState("rankings"); // "rankings" | "planner"
  const [exporting, setExporting] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  // Date range filter
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const summaryRef = useRef(null);

  const realIsAdmin = user && ADMIN_EMAILS.includes(user.email);
  const isAdmin = realIsAdmin && !viewAsUser;

  // Director role — derived from user_profiles once loaded
  const myProfile = userProfiles.find(p => p.email === user?.email);
  // Every name this account's sessions may be filed under. Sessions store a
  // text name, not a user id, so a profile rename leaves older rows under the
  // previous spelling — match all of them.
  const myNameKeys = useMemo(() => new Set(
    [myProfile?.full_name, user?.user_metadata?.full_name, user?.email]
      .map(n => (n || "").trim().toLowerCase()).filter(Boolean)
  ), [myProfile?.full_name, user?.user_metadata?.full_name, user?.email]);
  const isMySession = (e) => myNameKeys.has((e?.logged_by || "").trim().toLowerCase());

  const isDirector = !isAdmin && myProfile?.role === "director";
  const isVP = !isAdmin && myProfile?.role === "vp";
  // KAM: either explicit role, OR admin with KAM accounts assigned
  // (clinical users are explicitly excluded — they may inherit accounts from a previous role)
  const isKAM = !isAdmin && myProfile?.role !== "clinical" && (myProfile?.role === "kam" || (myProfile?.accounts || []).length > 0);
  // Clinical: hospital-side viewer who only sees one rep's sessions at one hospital
  const isClinical = !isAdmin && myProfile?.role === "clinical";
  const clinicalRep = isClinical ? userProfiles.find(p => p.id === myProfile?.clinical_rep_id) : null;
  const clinicalRepName = clinicalRep ? (clinicalRep.full_name || clinicalRep.email) : null;
  const myRegion = myProfile?.region || "";
  const kamAccounts = myProfile?.accounts || []; // array of hospital names assigned to this KAM
  const regionReps = isVP
    ? userProfiles.filter(p => p.role !== "vp" && p.role !== "director" && p.role !== "clinical" && !ADMIN_EMAILS.includes(p.email) && p.email !== user?.email)
    : userProfiles.filter(p => p.region === myRegion && p.role !== "director" && p.role !== "clinical" && p.email !== user?.email);
  const [regionEntries, setRegionEntries] = useState([]);
  const [regionLoading, setRegionLoading] = useState(false);
  const [kamEntries, setKamEntries] = useState([]);
  // When impersonating, override the display name and filter entries to that user only
  const userName = viewAsUser
    ? (viewAsUser.full_name || viewAsUser.email)
    : ((myProfile?.full_name || "").trim() || user?.user_metadata?.full_name || user?.email || "");

  // Session streak — count consecutive weeks with at least one session logged by this user
  const streak = (() => {
    const myEntries = myNameKeys.size === 0 ? entries : entries.filter(isMySession);
    if (myEntries.length === 0) return 0;
    const getWeekKey = (dateStr) => {
      const d = new Date(dateStr);
      const jan1 = new Date(d.getFullYear(), 0, 1);
      return `${d.getFullYear()}-${Math.ceil(((d - jan1) / 86400000 + jan1.getDay() + 1) / 7)}`;
    };
    const weekSet = new Set(myEntries.map(e => getWeekKey(e.date)));
    let count = 0;
    const now = new Date();
    let check = new Date(now);
    while (true) {
      const key = getWeekKey(check.toISOString().slice(0, 10));
      if (!weekSet.has(key)) break;
      count++;
      check.setDate(check.getDate() - 7);
    }
    return count;
  })();

  useEffect(() => {
    // Handle PKCE password recovery: when Supabase redirects back with a
    // ?code=... param, exchange it for a session before the SDK can race
    // with anything else. This is what makes PKCE flow work end-to-end.
    const url = new URL(window.location.href);
    const code = url.searchParams.get("code");
    if (code) {
      supabase.auth.exchangeCodeForSession(code).then(({ error }) => {
        if (error) {
          console.error("Code exchange failed:", error);
        }
        // Strip the code from the URL so refreshes don't try to redeem a
        // now-consumed code (would error and confuse the user).
        url.searchParams.delete("code");
        window.history.replaceState({}, "", url.toString());
      });
    }

    supabase.auth.getSession().then(({ data: { session } }) => { setUser(session?.user ?? null); setAuthLoading(false); });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") {
        setUser(null);
        setShowPasswordReset(true);
      } else {
        setUser(session?.user ?? null);
        // Update last_login on every sign-in (covers password, magic link, token refresh)
        if (event === "SIGNED_IN" && session?.user?.email) {
          supabase.from("user_profiles")
            .update({ last_login: new Date().toISOString() })
            .eq("email", session.user.email)
            .then(() => {});
        }
      }
    });

    // Listen for the OTP code verification path. verifyOtp doesn't fire a
    // PASSWORD_RECOVERY auth event the way email-link recovery does, so the
    // LoginScreen dispatches this custom event after a successful OTP verify.
    const handleShowPasswordReset = () => {
      setShowPasswordReset(true);
    };
    window.addEventListener("caretrack:show-password-reset", handleShowPasswordReset);

    return () => {
      subscription.unsubscribe();
      window.removeEventListener("caretrack:show-password-reset", handleShowPasswordReset);
    };
  }, []);

  // Active hospital branding
  // Excel export handler
  const handleExportXlsx = async () => {
    setExportingXlsx(true);
    try {
      generateXlsx(filteredDashboard, exportLabel, user?.user_metadata?.full_name || user?.email || "");
    } catch (e) { console.error("Excel export failed:", e); alert(`Excel export failed: ${e?.message || e}`); }
    setExportingXlsx(false);
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handleKey = (e) => {
      if (!user) return;
      // Ignore when typing in inputs
      if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
      // Clinical users get dashboard, history, and log shortcuts
      if (isClinical) {
        if (e.key === "1") setTab("log");
      if (e.key === "a" || e.key === "A") setTab("assessment");
        if (e.key === "2") setTab("dashboard");
        if (e.key === "3") setTab("history");
        if (e.key === "?" ) setShowChangelog(true);
        if (e.key === "Escape") { setShowChangelog(false); setShowOnboarding(false); }
        return;
      }
      if (e.key === "1") setTab("log");
      if (e.key === "2") setTab("dashboard");
      if (e.key === "3") setTab("history");
      if (e.key === "4") setTab("performers");
      if (e.key === "5" && (isDirector || isVP)) setTab("region");
      if ((e.key === "5" && isAdmin) || (e.key === "6" && isAdmin)) setTab("admin");
      if (e.key === "?" ) setShowChangelog(true);
      if (e.key === "Escape") { setShowChangelog(false); setShowOnboarding(false); setShowBrandingEditor(false); }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [user, isAdmin, isClinical, isDirector, isVP]);

  // Clinical users may only land on dashboard, history, or log. Redirect them
  // off any other tab — covers bookmarked URLs, stale state, and the default
  // "log" landing tab. Also lock their hospital filter to their assigned hospital.
  useEffect(() => {
    if (!isClinical) return;
    const allowedTabs = ["dashboard", "history", "log"];
    if (!allowedTabs.includes(tab)) setTab("dashboard");
    if (myProfile?.clinical_hospital) {
      if (hospitalFilter !== myProfile.clinical_hospital) setHospitalFilter(myProfile.clinical_hospital);
      if (historyHospitalFilter !== myProfile.clinical_hospital) setHistoryHospitalFilter(myProfile.clinical_hospital);
      // Pre-fill the log session form with their hospital and prevent edits
      if (form.hospital !== myProfile.clinical_hospital) {
        setForm(f => ({ ...f, hospital: myProfile.clinical_hospital }));
      }
    }
  }, [isClinical, tab, myProfile?.clinical_hospital, hospitalFilter, historyHospitalFilter, form.hospital]);

  // Audit log helper
  const logAudit = async (action, details = {}, targetUser = null, sessionId = null) => {
    const performedBy = user?.user_metadata?.full_name || user?.email || "Unknown";
    try {
      await supabase.from("audit_log").insert([{
        action, performed_by: performedBy, target_user: targetUser,
        session_id: sessionId, details,
      }]);
    } catch (e) { console.warn("Audit log failed:", e); }
  };

  // ── Clinical invite helpers ─────────────────────────────────────────────
  const buildInviteUrl = (token) => `${window.location.origin}/invite/${token}`;

  const inviteStatus = (invite) => {
    if (invite.used_at) return "used";
    if (new Date(invite.expires_at) < new Date()) return "expired";
    return "pending";
  };

  const handleCreateInvite = async () => {
    setInviteError(null);
    setInviteSuccess(null);
    const { hospital, rep_id, name, email } = inviteForm;
    const hospitalTrimmed = (hospital || "").trim();
    if (!hospitalTrimmed || !rep_id || !name.trim() || !email.trim()) {
      setInviteError("All fields are required.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setInviteError("Please enter a valid email address.");
      return;
    }
    setSendingInvite(true);
    try {
      // If this is a brand-new hospital, create a hospital_branding row first.
      // Use case-insensitive match against existing list to avoid dupes from
      // typos like "St. Mary's" vs "St Mary's".
      const isNewHospital = !hospitalList.some(h => h.toLowerCase() === hospitalTrimmed.toLowerCase());
      if (isNewHospital) {
        const { error: hbError } = await supabase
          .from("hospital_branding")
          .insert([{ hospital: hospitalTrimmed, is_trial: true }]);
        if (hbError && hbError.code !== "23505") throw hbError; // 23505 = unique violation, ignore (race condition with another admin)
        setHospitalList(prev => [...prev, hospitalTrimmed].sort((a, b) => a.localeCompare(b)));
        await logAudit("HOSPITAL_CREATED_VIA_INVITE", { hospital: hospitalTrimmed });
      }

      const { data: invite, error } = await supabase
        .from("clinical_invites")
        .insert([{
          email: email.trim().toLowerCase(),
          name: name.trim(),
          hospital: hospitalTrimmed,
          rep_id,
          created_by_email: user.email,
        }])
        .select()
        .single();
      if (error) throw error;

      const { error: fnError } = await supabase.functions.invoke("send-invite-email", {
        body: {
          to: invite.email,
          name: invite.name,
          hospital: invite.hospital,
          inviteUrl: buildInviteUrl(invite.token),
        },
      });
      if (fnError) throw fnError;

      await logAudit("CLINICAL_INVITE_SENT", { hospital: hospitalTrimmed, email: invite.email, rep_id, new_hospital: isNewHospital });
      setClinicalInvites(prev => [invite, ...prev]);
      setInviteForm({ hospital: "", rep_id: "", name: "", email: "" });
      setAddingNewHospital(false);
      setInviteSuccess(isNewHospital
        ? `Invite sent to ${invite.email} · ${hospitalTrimmed} added to hospital list`
        : `Invite sent to ${invite.email}`);
      setTimeout(() => setInviteSuccess(null), 5000);
    } catch (e) {
      setInviteError(e.message || "Failed to send invite.");
    } finally {
      setSendingInvite(false);
    }
  };

  const handleResendInvite = async (invite) => {
    setResendingId(invite.id);
    try {
      const { error: fnError } = await supabase.functions.invoke("send-invite-email", {
        body: {
          to: invite.email,
          name: invite.name,
          hospital: invite.hospital,
          inviteUrl: buildInviteUrl(invite.token),
        },
      });
      if (fnError) throw fnError;
      await logAudit("CLINICAL_INVITE_RESENT", { hospital: invite.hospital, email: invite.email });
      setInviteSuccess(`Invite resent to ${invite.email}`);
      setTimeout(() => setInviteSuccess(null), 4000);
    } catch (e) {
      setInviteError("Failed to resend: " + (e.message || "unknown error"));
      setTimeout(() => setInviteError(null), 4000);
    } finally {
      setResendingId(null);
    }
  };

  const handleCopyInviteLink = async (invite) => {
    try {
      await navigator.clipboard.writeText(buildInviteUrl(invite.token));
      setCopiedInviteId(invite.id);
      setTimeout(() => setCopiedInviteId(null), 2000);
    } catch (e) {
      setInviteError("Failed to copy link.");
      setTimeout(() => setInviteError(null), 3000);
    }
  };

  const handleStartEditRep = (invite) => {
    setEditingRepInviteId(invite.id);
    setEditingRepNewId(invite.rep_id || "");
    setInviteError(null);
    setInviteSuccess(null);
  };

  const handleCancelInvite = async (invite) => {
    if (!window.confirm(`Cancel the invite to ${invite.email}?\n\nThis will permanently delete the pending invite. The recipient will no longer be able to use the invite link.`)) return;
    setInviteError(null);
    try {
      const { error } = await supabase.from("clinical_invites").delete().eq("id", invite.id);
      if (error) throw error;
      await logAudit("CLINICAL_INVITE_CANCELLED", {
        email: invite.email,
        name: invite.name,
        hospital: invite.hospital,
      });
      setClinicalInvites(prev => prev.filter(i => i.id !== invite.id));
      setInviteSuccess(`Invite to ${invite.email} cancelled`);
      setTimeout(() => setInviteSuccess(null), 4000);
    } catch (e) {
      setInviteError("Failed to cancel invite: " + (e.message || "unknown error"));
    }
  };

  const handleCancelEditRep = () => {
    setEditingRepInviteId(null);
    setEditingRepNewId("");
  };

  const handleSaveRepChange = async (invite) => {
    if (!editingRepNewId || editingRepNewId === invite.rep_id) {
      handleCancelEditRep();
      return;
    }
    setSavingRepChange(true);
    setInviteError(null);
    try {
      // Update both the user_profile (so the clinical user's view re-filters) and
      // the clinical_invites row (so the Admin invite list shows the new rep).
      // Match the user_profile by email since clinical_rep_id lives on the clinical user's profile.
      const { error: profileError } = await supabase
        .from("user_profiles")
        .update({ clinical_rep_id: editingRepNewId })
        .eq("email", invite.email)
        .eq("role", "clinical");
      if (profileError) throw profileError;

      const { error: inviteError } = await supabase
        .from("clinical_invites")
        .update({ rep_id: editingRepNewId })
        .eq("id", invite.id);
      if (inviteError) throw inviteError;

      const oldRep = userProfiles.find(p => p.id === invite.rep_id);
      const newRep = userProfiles.find(p => p.id === editingRepNewId);
      await logAudit("CLINICAL_REP_REASSIGNED", {
        clinical_email: invite.email,
        hospital: invite.hospital,
        old_rep: oldRep ? (oldRep.full_name || oldRep.email) : "(unknown)",
        new_rep: newRep ? (newRep.full_name || newRep.email) : "(unknown)",
      });

      setClinicalInvites(prev => prev.map(i => i.id === invite.id ? { ...i, rep_id: editingRepNewId } : i));
      setInviteSuccess(`Rep reassigned to ${newRep ? (newRep.full_name || newRep.email) : "selected user"}`);
      setTimeout(() => setInviteSuccess(null), 4000);
      handleCancelEditRep();
    } catch (e) {
      setInviteError("Failed to update rep: " + (e.message || "unknown error"));
    } finally {
      setSavingRepChange(false);
    }
  };

  // Online/offline detection
  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);

    // Android PWA install prompt
    const handleInstallPrompt = (e) => {
      e.preventDefault();
      setPwaPrompt(e);
    };
    window.addEventListener("beforeinstallprompt", handleInstallPrompt);

    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("beforeinstallprompt", handleInstallPrompt);
    };
  }, []);

  // Auto-sync when coming back online
  useEffect(() => {
    if (!isOnline || !user || offlineQueue.length === 0) return;
    (async () => {
      setSyncing(true);
      // Match the online save path — profile name first, auth metadata as fallback.
  const realUserName = (myProfile?.full_name || "").trim()
    || user?.user_metadata?.full_name || user?.email || "";
      const failed = [];
      let successCount = 0;
      for (const session of offlineQueue) {
        const { queuedAt, tempId, ...payload } = session;
        payload.logged_by = realUserName;
        const { data, error } = await supabase.from("sessions").insert([payload]).select().single();
        if (error) { failed.push(session); }
        else {
          setEntries(prev => [...prev.filter(e => e.id !== tempId), data]);
          successCount++;
        }
      }
      const newQueue = failed;
      setOfflineQueue(newQueue);
      localStorage.setItem("caretrack_offline_queue", JSON.stringify(newQueue));
      setSyncing(false);
      if (successCount > 0) {
        setSyncResult(`✓ Synced ${successCount} offline session${successCount !== 1 ? "s" : ""}`);
        setTimeout(() => setSyncResult(null), 4000);
      }
    })();
  }, [isOnline, user]);

  useEffect(() => {
    if (!user) return;
    (async () => {
      setLoading(true);

      // The canonical display name lives in user_profiles. Auth metadata is set
      // at signup and drifts — a rep invited or self-registered with only a
      // first name keeps that first name in user_metadata forever, so their
      // sessions were attributed to "Kelly" rather than "Kelly Riesinger".
      // Query the profile up front (userProfiles state isn't populated yet) and
      // match sessions against EVERY name this account has been known by, so
      // nobody loses history while records are being reconciled.
      const { data: myProfileRow } = await supabase.from("user_profiles")
        .select("full_name, role, clinical_hospital")
        .eq("email", user.email)
        .maybeSingle();

      const nameCandidates = [...new Set(
        [myProfileRow?.full_name, user?.user_metadata?.full_name, user?.email]
          .map(n => (n || "").trim())
          .filter(Boolean)
      )];
      const userName = nameCandidates[0];
      const isAdminUser = ADMIN_EMAILS.includes(user?.email); // uses real user always

      // Step 1: Fetch user's own sessions to discover which hospitals they've logged for
      const { data: ownData, error } = await fetchAllRows(() => supabase.from("sessions")
        .select("*")
        .in("logged_by", nameCandidates)
        .order("created_at", { ascending: true }));
      if (error) { setDbError("Could not connect to database."); setLoading(false); return; }
      // Successful fetch — clear any prior connection error so the banner doesn't linger.
      setDbError(null);

      // Step 2: Get the unique hospitals this user has logged for
      const userHospitals = [...new Set((ownData || []).map(e => e.hospital).filter(Boolean))];

      // Step 3: Fetch sessions from shared hospitals only (not all hospitals)
      let allHospitalData = ownData || [];
      if (userHospitals.length > 0) {
        // Get branding to check which hospitals are shared
        const { data: brandingData } = await supabase.from("hospital_branding").select("hospital, is_shared");
        const sharedSet = new Set((brandingData || []).filter(b => b.is_shared).map(b => b.hospital));
        const sharedUserHospitals = userHospitals.filter(h => sharedSet.has(h));
        if (sharedUserHospitals.length > 0) {
          const { data: sharedData, error: sharedErr } = await fetchAllRows(() => supabase.from("sessions")
            .select("*")
            .in("hospital", sharedUserHospitals)
            .order("created_at", { ascending: true }));
          if (sharedErr) setDbError("Some session data failed to load — totals may be incomplete. Reload to retry.");
          // Merge own sessions + shared hospital sessions, dedup by id
          const merged = [...(ownData || [])];
          const ownIds = new Set(merged.map(e => e.id));
          (sharedData || []).forEach(e => { if (!ownIds.has(e.id)) merged.push(e); });
          allHospitalData = merged;
        }
      }

      setEntries(allHospitalData);

      // Clinical users: ALSO fetch all sessions visible to them at their assigned
      // hospital (their rep's sessions + their own, courtesy of RLS).
      // The default fetch above only matches by logged_by, which misses the rep.
      // myProfileRow was fetched at the top of this effect.
      if (myProfileRow?.role === "clinical" && myProfileRow?.clinical_hospital) {
        const { data: clinicalData, error: clinicalErr } = await fetchAllRows(() => supabase.from("sessions")
          .select("*")
          .eq("hospital", myProfileRow.clinical_hospital)
          .order("created_at", { ascending: true }));
        if (clinicalErr) setDbError("Some session data failed to load — totals may be incomplete. Reload to retry.");
        if (clinicalData && clinicalData.length > 0) {
          // Merge with any existing entries, dedup by id
          const existingIds = new Set(allHospitalData.map(e => e.id));
          const merged = [...allHospitalData];
          clinicalData.forEach(e => { if (!existingIds.has(e.id)) merged.push(e); });
          setEntries(merged);
        }
      }

      // Seed localStorage hospital/unit data from existing entries (so picklist works immediately)
      allHospitalData.forEach(e => {
        if (e.hospital && e.location) saveHospitalUnit(e.hospital, e.location, e.protocol_for_use || "");
      });

      // Fetch all sessions for national average (metric values only, no PII)
      const { data: allData, error: allErr } = await fetchAllRows(() => supabase.from("sessions")
        .select("matt_applied_num,matt_applied_den,wedges_applied_num,wedges_applied_den,turning_criteria_num,turning_criteria_den,matt_proper_num,matt_proper_den,wedges_in_room_num,wedges_in_room_den,wedge_offload_num,wedge_offload_den,air_supply_num,air_supply_den")
        .order("created_at", { ascending: true }));
      if (allErr) setDbError("Some session data failed to load — totals may be incomplete. Reload to retry.");
      setAllEntries(allData || []);

      // De-identified network size — rounded in the database, exact counts never sent
      try {
        const { data: netData, error: netErr } = await supabase.rpc("network_benchmark");
        if (!netErr && netData && netData.hospitals) setNetworkStats(netData);
      } catch (_) { /* counts are optional — footnote falls back to generic wording */ }

      // Admins get all sessions + audit log + user profiles
      if (isAdminUser) {
        const { data: adminData, error: adminErr } = await fetchAllRows(() => supabase.from("sessions").select("*").order("created_at", { ascending: true }));
        if (adminErr) setDbError("Some session data failed to load — totals may be incomplete. Reload to retry.");
        setAllEntriesFull(adminData || []);
        const { data: auditData } = await supabase.from("audit_log").select("*").order("created_at", { ascending: false }).limit(200);
        setAuditLog(auditData || []);
        const { data: profileData } = await supabase.from("user_profiles").select("*").order("created_at", { ascending: true });
        setUserProfiles(profileData || []);
        const { data: schedData } = await supabase.from("report_schedules").select("*").order("created_at", { ascending: false });
        setReportSchedules(schedData || []);
        const { data: inviteData } = await supabase.from("clinical_invites").select("*").order("created_at", { ascending: false });
        setClinicalInvites(inviteData || []);
        const { data: hospitalData } = await supabase.from("hospital_branding").select("hospital").order("hospital", { ascending: true });
        setHospitalList((hospitalData || []).map(h => h.hospital).filter(Boolean));
      }

      // All users get full user_profiles so director/region info is available
      if (!isAdminUser) {
        const { data: profileData } = await supabase.from("user_profiles").select("*").order("created_at", { ascending: true });
        setUserProfiles(profileData || []);
        // Also fetch hospital_branding list so VPs (and others) have access to the full hospital list.
        // This is small (~50 rows) and harmless for users who don't use it.
        const { data: hospitalData } = await supabase.from("hospital_branding").select("hospital").order("hospital", { ascending: true });
        setHospitalList((hospitalData || []).map(h => h.hospital).filter(Boolean));
      }

      // Register/update user profile on login
      await supabase.from("user_profiles").upsert([{
        email: user.email,
        full_name: user?.user_metadata?.full_name || user.email,
      }], { onConflict: "email", ignoreDuplicates: true });
      setLoading(false);
    })();
  }, [user]);

  // Fetch all sessions for reps in director's region
  useEffect(() => {
    if (!isDirector && !isVP || !regionReps.length) return;
    (async () => {
      setRegionLoading(true);
      const repNames = regionReps.map(r => r.full_name || r.email).filter(Boolean);
      const { data, error: regionErr } = await fetchAllRows(() => supabase.from("sessions").select("*")
        .in("logged_by", repNames)
        .order("created_at", { ascending: true }));
      if (regionErr) setDbError("Some session data failed to load — totals may be incomplete. Reload to retry.");
      setRegionEntries(data || []);
      setRegionLoading(false);
    })();
  }, [isDirector, isVP, myRegion, regionReps.length]);

  // Fetch all sessions for KAM's assigned hospitals
  useEffect(() => {
    if (!isKAM || kamAccounts.length === 0) return;
    (async () => {
      const { data, error: kamErr } = await fetchAllRows(() => supabase.from("sessions").select("*")
        .in("hospital", kamAccounts)
        .order("created_at", { ascending: true }));
      if (kamErr) setDbError("Some session data failed to load — totals may be incomplete. Reload to retry.");
      setKamEntries(data || []);
    })();
  }, [isKAM, kamAccounts.join(",")]); // eslint-disable-line

  // Initialize bed grid when hospital/unit changes (grid mode)
  useEffect(() => {
    if (inputMode !== "grid" || !form.hospital || !form.location) return;
    const key = `${form.hospital}|||${form.location}`;
    if (key === lastGridKey.current) return; // same unit, don't recreate
    lastGridKey.current = key;
    const savedCount = getBedCount(form.hospital, form.location);
    const savedRooms = getBedRooms(form.hospital, form.location);
    if (savedCount > 0) {
      setBedCount(savedCount);
      const activeMetrics = getMetrics(form.hospital);
      const newGrid = [];
      for (let i = 0; i < savedCount; i++) {
        const room = savedRooms[i] || String(i + 1);
        const bed = createEmptyBed(activeMetrics, room);
        bed.room = room;
        newGrid.push(bed);
      }
      setBedGrid(newGrid);
    } else {
      setBedCount(0);
      setBedGrid([]);
    }
  }, [form.hospital, form.location, inputMode]);

  // Auto-sum bed grid values into the form's metric fields
  // Denominator = beds that are NOT marked N/A (entire bed or per-metric).
  // Numerator = beds where the rep tapped YES.
  // Beds with nothing recorded are excluded like N/A beds (v4.5); on an audited
  // bed, an untouched metric still counts as NO. See isBedCounted.
  useEffect(() => {
    if (inputMode !== "grid" || bedGrid.length === 0) return;
    const activeMetrics = getMetrics(form.hospital);
    const activeBeds2 = bedGrid.filter(isBedCounted);
    const updates = {};
    activeMetrics.forEach(m => {
      const eligible = activeBeds2.filter(b => !b[`${m.id}_na`]);
      const totalQ = eligible.length;
      const totalA = eligible.reduce((s, b) => s + (b[`${m.id}_a`] === "1" || b[`${m.id}_a`] === 1 ? 1 : 0), 0);
      updates[`${m.id}_den`] = totalQ > 0 ? String(totalQ) : "";
      updates[`${m.id}_num`] = totalQ > 0 ? String(totalA) : "";
    });
    setForm(f => ({ ...f, ...updates }));
  }, [bedGrid, inputMode, form.hospital]);

  // Fetch hospital branding from Supabase on load
  useEffect(() => {
    if (!user) return;
    (async () => {
      const { data } = await supabase.from("hospital_branding").select("*");
      if (data && data.length > 0) {
        const mapped = {};
        data.forEach(row => {
          mapped[row.hospital] = {
            logoUrl: row.logo_url || "",
            accentColor: row.accent_color || "",
            secondaryColor: row.secondary_color || "",
            tertiaryColor: row.tertiary_color || "",
            textColor: row.text_color || "",
            coverColor: row.cover_color || "",
            isTrial: row.is_trial || false,
            enabledMetrics: row.enabled_metrics || null,
            isShared: row.is_shared || false,
            salesforceAccountId: row.salesforce_account_id || "",
          };
        });
        setHospitalBranding(mapped);
      }
    })();
  }, [user]);

  useEffect(() => {
    if (inputMode !== "grid" || bedGrid.length === 0 || !form.hospital || !form.location) return;
    const rooms = bedGrid.map(b => b.room || "");
    saveBedRooms(form.hospital, form.location, rooms);
  }, [bedGrid, inputMode, form.hospital, form.location]);

  // Handle bed count change — resize the grid
  const handleBedCountChange = (count) => {
    const n = Math.max(0, Math.min(100, parseInt(count) || 0));
    setBedCount(n);
    if (form.hospital && form.location && n > 0) {
      saveBedCount(form.hospital, form.location, n);
    }
    const activeMetrics = getMetrics(form.hospital);
    setBedGrid(prev => {
      if (n === 0) return [];
      const newGrid = [];
      for (let i = 0; i < n; i++) {
        if (i < prev.length) {
          // keep existing bed data, but ensure room is set
          const bed = { ...prev[i] };
          if (!bed.room) bed.room = String(i + 1);
          newGrid.push(bed);
        } else {
          const bed = createEmptyBed(activeMetrics, i + 1);
          bed.room = String(i + 1);
          newGrid.push(bed);
        }
      }
      return newGrid;
    });
  };

  const handleLogout = async () => { await supabase.auth.signOut(); setEntries([]); };
  const updateMetric = (id, field, val) => setForm(f => ({ ...f, [`${id}_${field}`]: val }));

  const handleSave = async () => {
    // Validation
    if (!form.date) { setSaveError("Date is required."); return; }
    if (!form.hospital.trim()) { setSaveError("Hospital name is required."); return; }
    if (!form.location.trim()) { setSaveError("Location / Unit is required."); return; }
    const hasMetric = METRICS.some(m => form[`${m.id}_num`] !== "" && form[`${m.id}_num`] !== "na" && form[`${m.id}_den`] !== "" && form[`${m.id}_den`] !== "na");
    if (!hasMetric) {
      const msg = "⚠️ This session has no metrics filled in. Save anyway?\n\nClick OK to save an empty session (e.g., to record a visit only), or Cancel to go back and add metrics.";
      if (!window.confirm(msg)) {
        setSaveError(null);
        return;
      }
    }


    // Duplicate detection — same date OR logged within last 4 hours for same unit
    const fourHoursAgo = Date.now() - (4 * 60 * 60 * 1000);
    const duplicate = entries.find(e =>
      e.hospital?.toLowerCase().trim() === form.hospital.toLowerCase().trim() &&
      unitKey(e.location) === unitKey(form.location) &&
      (e.date === form.date || (e.created_at && new Date(e.created_at).getTime() > fourHoursAgo))
    );
    if (duplicate) {
      const isRecent = duplicate.created_at && new Date(duplicate.created_at).getTime() > fourHoursAgo && duplicate.date !== form.date;
      const msg = isRecent
        ? `⚠️ A session for ${form.hospital} — ${form.location} was logged ${Math.round((Date.now() - new Date(duplicate.created_at).getTime()) / 60000)} minutes ago. Save another?`
        : `⚠️ A session for ${form.hospital} — ${form.location} on ${form.date} already exists. Save anyway?`;
      const proceed = window.confirm(msg);
      if (!proceed) return;
    }

    setSaving(true); setSaveError(null);
    // Attribution follows user_profiles.full_name, the name admins actually
    // maintain. Auth metadata is only a fallback: it's captured once at signup
    // and never revised, which is how first-name-only attributions appeared.
    const baseUserName = (myProfile?.full_name || "").trim()
      || user?.user_metadata?.full_name || user?.email || "Unknown";
    // Clinical users get a combined "Name (Clinical, Hospital)" attribution so
    // both the rep and the clinical user can see the session in their dashboards.
    const userName = isClinical && myProfile?.clinical_hospital
      ? `${baseUserName} (Clinical, ${myProfile.clinical_hospital})`
      : baseUserName;
    const payload = {
      // location is normalised on the way in so capitalisation and stray spaces
      // can't split one ward across several units. The offline queue below reuses
      // this same payload, so queued sessions get the same treatment.
      date: form.date, hospital: form.hospital || null, location: normalizeUnit(form.location) || null,
      protocol_for_use: form.protocol_for_use || null, notes: form.notes || null, logged_by: userName,
      ...Object.fromEntries(getMetrics(form.hospital).flatMap(m => {
        const rawNum = form[`${m.id}_num`];
        const rawDen = form[`${m.id}_den`];
        // Preserve explicit 0; only treat empty/"na"/non-numeric as null
        const toIntOrNull = (v) => {
          if (v === "" || v === null || v === undefined || v === "na") return null;
          const n = parseInt(v);
          return isNaN(n) ? null : n;
        };
        return [[`${m.id}_num`, toIntOrNull(rawNum)], [`${m.id}_den`, toIntOrNull(rawDen)]];
      })),
      ...(inputMode === "grid" && bedGrid.length > 0 ? { bed_data: bedGrid } : {}),
    };
    // If offline, queue the session locally
    if (!isOnline) {
      const tempId = `offline_${Date.now()}`;
      const offlineSession = { ...payload, id: tempId, created_at: new Date().toISOString(), tempId, queuedAt: Date.now() };
      const newQueue = [...offlineQueue, offlineSession];
      setOfflineQueue(newQueue);
      localStorage.setItem("caretrack_offline_queue", JSON.stringify(newQueue));
      setEntries(prev => [...prev, offlineSession]);
      saveHospitalUnit(form.hospital, form.location, form.protocol_for_use);
      setForm(defaultForm()); setBedGrid([]); setBedCount(0); lastGridKey.current = ""; setSaving(false); setSaved(true);
      setSavedAt(new Date().toISOString());
      setTimeout(() => setSaved(false), 4000);
      return;
    }

    const { data, error } = await supabase.from("sessions").insert([payload]).select().single();
    if (error) { setSaveError("Failed to save. " + error.message); setSaving(false); return; }
    // Upload any staged photos
    let finalData = data;
    if (photos.length > 0) {
      setPhotoUploading(true);
      const urls = await uploadPhotos(photos, data.id);
      if (urls.length > 0) {
        const allUrls = await savePhotoUrls(data.id, urls, []);
        finalData = { ...data, photos: allUrls };
      }
      setPhotoUploading(false);
      setPhotos([]);
    }
    setEntries(prev => [...prev, finalData]);
    saveHospitalUnit(form.hospital, form.location, form.protocol_for_use);
    setForm(defaultForm()); setBedGrid([]); setBedCount(0); lastGridKey.current = ""; setSaving(false); setSaved(true);
    setSavedAt(data.created_at || new Date().toISOString());
    haptic("success"); // haptic on save

    // Send session confirmation email (fire and forget)
    setTimeout(async () => {
      try {
        const { error } = await supabase.functions.invoke("super-api", {
          body: { session: finalData, userEmail: user.email, userName },
        });
        if (error) console.warn("Session confirmation email error:", error);
      } catch (e) { console.warn("Session confirmation email failed:", e); }

      // Notify shared reps if this hospital is a shared account
      try {
        if (hospitalBranding[finalData.hospital]?.isShared) {
          await supabase.functions.invoke("notify-shared-reps", {
            body: { session: finalData, senderEmail: user.email, senderName: userName },
          });
        }
      } catch (e) { console.warn("Shared rep notification failed:", e); }

      // Per-session emails to the assigned rep have been replaced by the
      // weekly-rep-digest Edge Function (sends every Monday at 9 AM ET).

      // Push to Salesforce if hospital is mapped
      try {
        if (hospitalBranding[finalData.hospital]?.salesforceAccountId) {
          const sfRes = await supabase.functions.invoke("salesforce-sync", { body: { session: finalData } });
          if (!sfRes.error) {
            const syncedAt = new Date().toISOString();
            setEntries(prev => prev.map(e => e.id === finalData.id ? { ...e, sf_synced_at: syncedAt } : e));
            setAllEntriesFull(prev => prev.map(e => e.id === finalData.id ? { ...e, sf_synced_at: syncedAt } : e));
          }
        }
      } catch (e) { console.warn("Salesforce sync failed:", e); }
    }, 500);

    setTimeout(() => setSaved(false), 4000);
    // Show PWA install prompt after first session if not dismissed
    if (!installDismissed && (pwaPrompt || isIOS())) {
      setTimeout(() => setShowInstallBanner(true), 1500);
    }
    await logAudit("SESSION_CREATED", { hospital: payload.hospital, location: payload.location, date: payload.date }, null, data.id);
  };

  // Apply all filters
  const applyFilters = (list, hFilter) => list.filter(e => {
    if (hFilter !== "All" && e.hospital !== hFilter) return false;
    if (repFilter !== "All" && e.logged_by !== repFilter) return false;
    if (dateFrom && e.date < dateFrom) return false;
    if (dateTo && e.date > dateTo) return false;
    return true;
  });

  const proxyEntries = viewAsUser
    ? ((isDirector || isVP) ? regionEntries : allEntriesFull).filter(e => e.logged_by === (viewAsUser.full_name || viewAsUser.email))
    : isAdmin && allEntriesFull && allEntriesFull.length > 0
      ? allEntriesFull
      : (isDirector || isVP)
        ? [...entries, ...regionEntries].filter((e, i, arr) => arr.findIndex(x => x.id === e.id) === i)
        : isKAM
          ? kamEntries
          : entries;

  // Trial hospitals — excluded from Dashboard, Performers, Planner but kept in History/exports
  const trialHospitals = new Set(
    Object.entries(hospitalBranding)
      .filter(([, b]) => b.isTrial)
      .map(([h]) => h)
  );
  const isTrialHospital = (h) => trialHospitals.has(h);

  const hospitals = [...new Set(proxyEntries.map(e => e.hospital).filter(Boolean))].sort();
  const users = [...new Set(allEntriesFull.map(e => e.logged_by).filter(Boolean))].sort();
  const regionRepNames = [...new Set([...entries, ...regionEntries].map(e => e.logged_by).filter(Boolean))].sort();
  // Multi-hospital filter (admin/VP only): when selections exist and the single-select is "All",
  // restrict to the selected set instead of showing all hospitals.
  const multiActive = (isAdmin || isVP) && hospitalFilter === "All" && hospitalMultiFilter.length > 0;

  // Label used by exports (filename + report header). Falls back to the single-select hospitalFilter.
  const unitSet = new Set(unitFilters);
  const unitPass = (e) => unitSet.size === 0 || unitSet.has(e.location);
  const unitLabel = unitFilters.length === 0 ? "" : (unitFilters.length === 1 ? unitFilters[0] : `${unitFilters.length} Units`);

  const exportLabel = multiActive
    ? (hospitalMultiFilter.length === 1 ? hospitalMultiFilter[0] : `${hospitalMultiFilter.length} Hospitals`)
    : (hospitalFilter !== "All" && unitLabel ? `${hospitalFilter} - ${unitLabel}` : hospitalFilter);

  const filteredDashboard = (() => {
    if (multiActive) {
      // Admins and VPs both have access to allEntriesFull (admins via the admin fetch,
      // VPs via the All Regions tab fetch). Fall back to proxyEntries if not yet loaded.
      const source = (allEntriesFull && allEntriesFull.length > 0) ? allEntriesFull : proxyEntries;
      const selected = new Set(hospitalMultiFilter);
      return applyFilters(source, "All").filter(e => selected.has(e.hospital) && unitPass(e));
    }
    return applyFilters(proxyEntries, hospitalFilter).filter(e => unitPass(e) && (hospitalFilter !== "All" ? true : !isTrialHospital(e.hospital)));
  })();

  // Use branding for the selected hospital, or auto-detect if only one hospital in view
  const activeBranding = (() => {
    if (hospitalFilter !== "All" && hospitalBranding[hospitalFilter]) return hospitalBranding[hospitalFilter];
    const visibleHospitals = [...new Set(filteredDashboard.map(e => e.hospital).filter(Boolean))];
    if (visibleHospitals.length === 1 && hospitalBranding[visibleHospitals[0]]) return hospitalBranding[visibleHospitals[0]];
    return null;
  })();
  const filteredHistory = applyFilters(proxyEntries, historyHospitalFilter).filter(e => {
    if (historyUnitFilter !== "All" && e.location !== historyUnitFilter) return false;
    if ((isDirector || isVP) && repFilter !== "All" && e.logged_by !== repFilter) return false;
    if (!historySearch.trim()) return true;
    const q = historySearch.toLowerCase();
    return (e.notes || "").toLowerCase().includes(q)
      || (e.hospital || "").toLowerCase().includes(q)
      || (e.location || "").toLowerCase().includes(q);
  });

  const chartData = filteredDashboard.map(e => {
    const row = { date: e.date?.slice(5) };
    METRICS.forEach(m => { row[m.label] = pct(e[`${m.id}_num`], e[`${m.id}_den`]); });
    return row;
  });

  // National avg is constant per metric — rendered as flat reference lines
  const nationalAvgByMetric = METRICS.reduce((acc, m) => {
    acc[m.label] = pooledRate(allEntries, m.id);
    return acc;
  }, {});

  const chartDataWithNational = chartData.map(row => {
    const enriched = { ...row };
    METRICS.forEach(m => {
      if (selectedMetrics.includes(m.id)) {
        enriched[`${m.label} (Network avg)`] = nationalAvgByMetric[m.label];
      }
    });
    return enriched;
  });

  // Month-over-month / period-over-period calculation.
  // No date filter → current calendar month vs previous calendar month (original behavior).
  // Date filter active → the selected range vs the equal-length period immediately before it,
  // pulling the comparison period from date-unfiltered entries (same hospital/unit/rep filters).
  const momData = (() => {
    const avg = (arr) => {
      return pooledOverall(arr, METRICS);
    };
    const metricAvg = (arr, m) => {
      return pooledRate(arr, m.id);
    };
    const buildResult = (curEntries, prevEntries, curLabel, prevLabel, isRange) => {
      const thisAvg = avg(curEntries);
      const lastAvg = avg(prevEntries);
      const metricDeltas = METRICS.map(m => {
        const t = metricAvg(curEntries, m);
        const l = metricAvg(prevEntries, m);
        return { ...m, this: t, last: l, delta: t !== null && l !== null ? t - l : null };
      });
      return {
        thisMonth: curLabel,
        lastMonth: prevLabel,
        thisAvg, lastAvg,
        delta: thisAvg !== null && lastAvg !== null ? thisAvg - lastAvg : null,
        thisSessions: curEntries.length,
        lastSessions: prevEntries.length,
        metricDeltas,
        hasData: curEntries.length > 0 || prevEntries.length > 0,
        isRange,
      };
    };

    // Date-string helpers (local-time safe; all dates are ISO YYYY-MM-DD)
    const toDate = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); };
    const toIso = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    const addDays = (iso, n) => { const dt = toDate(iso); dt.setDate(dt.getDate() + n); return toIso(dt); };
    const inRange = (e, from, to) => !!e.date && e.date >= from && e.date <= to;
    const isWholeMonth = (from, to) => {
      const f = toDate(from), t = toDate(to);
      if (f.getDate() !== 1) return false;
      if (f.getFullYear() !== t.getFullYear() || f.getMonth() !== t.getMonth()) return false;
      return t.getDate() === new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
    };
    const monthLabel = (iso) => toDate(iso).toLocaleDateString("en-US", { month: "long", year: "numeric" });
    const rangeLabel = (from, to) => {
      if (isWholeMonth(from, to)) return monthLabel(from);
      const f = toDate(from), t = toDate(to);
      const fStr = f.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(f.getFullYear() !== t.getFullYear() ? { year: "numeric" } : {}) });
      const tStr = t.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
      return `${fStr} – ${tStr}`;
    };

    if (dateFrom) {
      // ── Range mode ──
      const effFrom = dateFrom;
      const effTo = dateTo || toIso(new Date());
      // Comparison entries must come from date-UNFILTERED data with the same
      // hospital/unit/rep filters, since the prior period lies outside the range.
      const source = multiActive
        ? ((allEntriesFull && allEntriesFull.length > 0) ? allEntriesFull : proxyEntries)
        : proxyEntries;
      const selectedSet = multiActive ? new Set(hospitalMultiFilter) : null;
      const baseEntries = source.filter(e => {
        if (multiActive) { if (!selectedSet.has(e.hospital)) return false; }
        else {
          if (hospitalFilter !== "All" && e.hospital !== hospitalFilter) return false;
          if (hospitalFilter === "All" && isTrialHospital(e.hospital)) return false;
        }
        if (!unitPass(e)) return false;
        if (repFilter !== "All" && e.logged_by !== repFilter) return false;
        return true;
      });

      let prevFrom, prevTo;
      if (isWholeMonth(effFrom, effTo)) {
        // Whole calendar month selected → compare against the previous calendar month
        const f = toDate(effFrom);
        const pf = new Date(f.getFullYear(), f.getMonth() - 1, 1);
        const pt = new Date(f.getFullYear(), f.getMonth(), 0);
        prevFrom = toIso(pf); prevTo = toIso(pt);
      } else {
        // Equal-length period immediately before the selected range
        const days = Math.round((toDate(effTo) - toDate(effFrom)) / 86400000) + 1;
        prevTo = addDays(effFrom, -1);
        prevFrom = addDays(prevTo, -(days - 1));
      }

      const curEntries = baseEntries.filter(e => inRange(e, effFrom, effTo));
      const prevEntries = baseEntries.filter(e => inRange(e, prevFrom, prevTo));
      return buildResult(curEntries, prevEntries, rangeLabel(effFrom, effTo), rangeLabel(prevFrom, prevTo), true);
    }

    // ── Calendar-month mode (no date filter) ──
    const now = new Date();
    const thisMonth = now.getMonth();
    const thisYear = now.getFullYear();
    const lastMonth = thisMonth === 0 ? 11 : thisMonth - 1;
    const lastMonthYear = thisMonth === 0 ? thisYear - 1 : thisYear;

    const thisMonthEntries = filteredDashboard.filter(e => {
      if (!e.date) return false;
      const [y, m] = e.date.split("-").map(Number);
      return m - 1 === thisMonth && y === thisYear;
    });
    const lastMonthEntries = filteredDashboard.filter(e => {
      if (!e.date) return false;
      const [y, m] = e.date.split("-").map(Number);
      return m - 1 === lastMonth && y === lastMonthYear;
    });

    const monthName = (m, y) => new Date(y, m, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
    return buildResult(thisMonthEntries, lastMonthEntries, monthName(thisMonth, thisYear), monthName(lastMonth, lastMonthYear), false);
  })();

  const avgByMetric = METRICS.map(m => {
    return {
      ...m,
      avg: pooledRate(filteredDashboard, m.id),
      national: pooledRate(allEntries, m.id),
    };
  });

  // Rewrites one or more unit spellings to a single canonical name for one
  // hospital, across sessions and bed_layouts. Scoped to a hospital on purpose:
  // "CCU" at one facility is not necessarily "CCU" at another.
  const mergeUnitsInto = async (hospital, fromUnits, toUnit) => {
    const targets = fromUnits.filter(u => u !== toUnit);
    if (!hospital || !toUnit || targets.length === 0) return { count: 0 };

    const { data, error } = await supabase
      .from("sessions")
      .update({ location: toUnit })
      .eq("hospital", hospital)
      .in("location", targets)
      .select("id");
    if (error) return { error: error.message };

    // bed_layouts is keyed by (hospital, unit) but the column name has varied;
    // a failure here must not roll back the session rewrite, which is the part
    // that actually drives the dashboards.
    try {
      await supabase.from("bed_layouts").update({ location: toUnit })
        .eq("hospital", hospital).in("location", targets);
    } catch (e) { console.warn("bed_layouts unit merge skipped:", e); }

    const rewrite = (arr) => arr.map(e =>
      e.hospital === hospital && targets.includes(e.location) ? { ...e, location: toUnit } : e);
    setAllEntriesFull(rewrite);
    setEntries(rewrite);

    // Collapse the local picklist too, or the merged spellings come straight back.
    const hd = getHospitalData();
    if (hd[hospital]) {
      hd[hospital].units = [...new Set((hd[hospital].units || [])
        .map(u => targets.includes(u) ? toUnit : u))];
      targets.forEach(t => {
        if (hd[hospital].protocols?.[t] && !hd[hospital].protocols[toUnit]) hd[hospital].protocols[toUnit] = hd[hospital].protocols[t];
        if (hd[hospital].protocols) delete hd[hospital].protocols[t];
        if (hd[hospital].bedCounts?.[t] && !hd[hospital].bedCounts[toUnit]) hd[hospital].bedCounts[toUnit] = hd[hospital].bedCounts[t];
        if (hd[hospital].bedCounts) delete hd[hospital].bedCounts[t];
        if (hd[hospital].bedRooms?.[t] && !hd[hospital].bedRooms[toUnit]) hd[hospital].bedRooms[toUnit] = hd[hospital].bedRooms[t];
        if (hd[hospital].bedRooms) delete hd[hospital].bedRooms[t];
      });
      saveHospitalData(hd);
    }

    await logAudit("UNITS_MERGED", { hospital, from: targets, into: toUnit, count: (data || []).length });
    return { count: (data || []).length };
  };

  const startEdit = (e) => {
    setEditingId(e.id);
    setEditForm({ ...e });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditForm({});
  };

  const saveEdit = async () => {
    setEditSaving(true);
    const payload = {
      date: editForm.date,
      hospital: editForm.hospital || null,
      location: normalizeUnit(editForm.location) || null,
      protocol_for_use: editForm.protocol_for_use || null,
      notes: editForm.notes || null,
      ...Object.fromEntries(METRICS.flatMap(m => {
        const rawNum = editForm[`${m.id}_num`];
        const rawDen = editForm[`${m.id}_den`];
        const toIntOrNull = (v) => {
          if (v === "" || v === null || v === undefined || v === "na") return null;
          const n = parseInt(v);
          return isNaN(n) ? null : n;
        };
        return [[`${m.id}_num`, toIntOrNull(rawNum)], [`${m.id}_den`, toIntOrNull(rawDen)]];
      })),
    };
    const { data, error } = await supabase.from("sessions").update(payload).eq("id", editingId).select().single();
    if (error) { alert("Failed to save: " + error.message); setEditSaving(false); return; }

    // Upload any new photos staged during edit
    let finalData = data;
    if (editPhotos.length > 0) {
      const urls = await uploadPhotos(editPhotos, editingId);
      if (urls.length > 0) {
        const allUrls = await savePhotoUrls(editingId, urls, editForm.photos || []);
        finalData = { ...data, photos: allUrls };
      }
      setEditPhotos([]);
    }

    // Build diff of what changed
    const original = entries.find(e => e.id === editingId) || {};
    const changed = {};
    ["date","hospital","location","protocol_for_use","notes",...METRICS.flatMap(m=>[`${m.id}_num`,`${m.id}_den`])].forEach(k => {
      if (String(original[k]||"") !== String(finalData[k]||"")) changed[k] = { from: original[k], to: finalData[k] };
    });

    setEntries(prev => prev.map(e => e.id === editingId ? finalData : e));
    setAllEntriesFull(prev => prev.map(e => e.id === editingId ? finalData : e));
    await logAudit("SESSION_EDITED", { changed, hospital: finalData.hospital, date: finalData.date }, null, editingId);
    const { data: freshAudit } = await supabase.from("audit_log").select("*").order("created_at", { ascending: false }).limit(200);
    if (freshAudit) setAuditLog(freshAudit);

    // Sync edited session to Salesforce if hospital is mapped
    try {
      if (finalData.hospital && hospitalBranding[finalData.hospital]?.salesforceAccountId) {
        const sfRes = await supabase.functions.invoke("salesforce-sync", { body: { session: finalData } });
        if (!sfRes.error) {
          const syncedAt = new Date().toISOString();
          setEntries(prev => prev.map(e => e.id === finalData.id ? { ...e, sf_synced_at: syncedAt } : e));
          setAllEntriesFull(prev => prev.map(e => e.id === finalData.id ? { ...e, sf_synced_at: syncedAt } : e));
        }
      }
    } catch (e) { console.warn("Salesforce sync on edit failed:", e); }

    setEditingId(null);
    setEditForm({});
    setEditSaving(false);
  };

  // Upload photos to Supabase Storage and return public URLs
  const compressPhoto = (file) => new Promise((resolve) => {
    const MAX = 1200;
    const QUALITY = 0.82;
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, MAX / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      canvas.getContext("2d").drawImage(img, 0, 0, w, h);
      canvas.toBlob(blob => resolve(blob || file), "image/jpeg", QUALITY);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });

  const uploadPhotos = async (files, sessionId) => {
    const urls = [];
    for (const file of files) {
      const compressed = await compressPhoto(file);
      const path = `${sessionId}/${Date.now()}_${Math.random().toString(36).slice(2)}.jpg`;
      const { error } = await supabase.storage.from("session-photos").upload(path, compressed, { upsert: false, contentType: "image/jpeg" });
      if (!error) {
        const { data } = supabase.storage.from("session-photos").getPublicUrl(path);
        urls.push(data.publicUrl);
      }
    }
    return urls;
  };

  // Save photo URLs array back to session record
  const savePhotoUrls = async (sessionId, newUrls, existingUrls = []) => {
    const all = [...(existingUrls || []), ...newUrls];
    await supabase.from("sessions").update({ photos: all }).eq("id", sessionId);
    return all;
  };

  const handleRequestDeletion = async (sessionId, reason) => {
    const { error } = await supabase.from("sessions")
      .update({ deletion_requested: true, deletion_reason: reason || null })
      .eq("id", sessionId);
    if (error) { alert("Failed to submit request: " + error.message); return; }
    const session = entries.find(e => e.id === sessionId);
    setEntries(prev => prev.map(e => e.id === sessionId ? { ...e, deletion_requested: true, deletion_reason: reason || null } : e));
    setAllEntriesFull(prev => prev.map(e => e.id === sessionId ? { ...e, deletion_requested: true, deletion_reason: reason || null } : e));
    await logAudit("DELETION_REQUESTED", { hospital: session?.hospital, location: session?.location, date: session?.date, reason: reason || null }, session?.logged_by, sessionId);
    setDeletionRequestModal(null);
    setDeletionRequestReason("");
  };

  const handleApproveDeletion = async (id) => {
    const session = allEntriesFull.find(e => e.id === id);
    const { error } = await supabase.from("sessions").delete().eq("id", id);
    if (error) { alert("Failed to delete session: " + error.message); return; }
    setEntries(prev => prev.filter(e => e.id !== id));
    setAllEntriesFull(prev => prev.filter(e => e.id !== id));
    await logAudit("DELETION_APPROVED", { hospital: session?.hospital, location: session?.location, date: session?.date, logged_by: session?.logged_by }, session?.logged_by, id);
    // Delete from Salesforce if hospital is mapped
    try {
      if (session?.hospital && hospitalBranding[session.hospital]?.salesforceAccountId) {
        await supabase.functions.invoke("salesforce-sync", { body: { action: "delete", sessionId: id } });
      }
    } catch (e) { console.warn("SF delete failed:", e); }
  };

  const handleDenyDeletion = async (id) => {
    const { error } = await supabase.from("sessions")
      .update({ deletion_requested: false, deletion_reason: null })
      .eq("id", id);
    if (error) { alert("Failed to deny request: " + error.message); return; }
    const session = allEntriesFull.find(e => e.id === id);
    setEntries(prev => prev.map(e => e.id === id ? { ...e, deletion_requested: false, deletion_reason: null } : e));
    setAllEntriesFull(prev => prev.map(e => e.id === id ? { ...e, deletion_requested: false, deletion_reason: null } : e));
    await logAudit("DELETION_DENIED", { hospital: session?.hospital, location: session?.location, date: session?.date }, session?.logged_by, id);
  };

  const handleDelete = async (id) => {
    if (!window.confirm("Delete this session? This cannot be undone.")) return;
    const session = allEntriesFull.find(e => e.id === id) || entries.find(e => e.id === id);
    const { error } = await supabase.from("sessions").delete().eq("id", id);
    if (error) { alert("Failed to delete session: " + error.message); return; }
    setAllEntriesFull(prev => prev.filter(e => e.id !== id));
    setEntries(prev => prev.filter(e => e.id !== id));
    await logAudit("SESSION_DELETED", { hospital: session?.hospital, location: session?.location, date: session?.date, logged_by: session?.logged_by }, session?.logged_by, id);
    const { data: freshAudit } = await supabase.from("audit_log").select("*").order("created_at", { ascending: false }).limit(200);
    if (freshAudit) setAuditLog(freshAudit);
    // Delete from Salesforce if hospital is mapped
    try {
      if (session?.hospital && hospitalBranding[session.hospital]?.salesforceAccountId) {
        await supabase.functions.invoke("salesforce-sync", { body: { action: "delete", sessionId: id } });
      }
    } catch (e) { console.warn("SF delete failed:", e); }
  };

  const handleExport = async () => {
    setExporting(true);
    try { await generatePptx(filteredDashboard, summary, exportLabel, user?.user_metadata?.full_name || user?.email || "", activeBranding, chartData, momData); localStorage.setItem("caretrack_exported", "true"); } catch (e) { console.error("PowerPoint export failed:", e); alert(`PowerPoint export failed: ${e?.message || e}`); }
    setExporting(false);
  };

  const handlePdfExport = async () => {
    setExportingPdf(true);
    try {
      // Fetch logo as base64 so jsPDF can embed it
      let brandingWithLogo = activeBranding ? { ...activeBranding } : null;
      if (activeBranding?.logoUrl) {
        try {
          const resp = await fetch(activeBranding.logoUrl);
          const blob = await resp.blob();
          const mime = blob.type.split("/")[1] || "png";
          const b64 = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result.split(",")[1]); r.readAsDataURL(blob); });
          // Measure natural dimensions for proportional scaling in PDF
          const { w: logoW, h: logoH } = await new Promise(res => {
            const img = new Image();
            img.onload = () => res({ w: img.naturalWidth, h: img.naturalHeight });
            img.onerror = () => res({ w: 300, h: 100 });
            img.src = URL.createObjectURL(blob);
          });
          brandingWithLogo = { ...brandingWithLogo, logoBase64: b64, logoMime: mime, logoWidth: logoW, logoHeight: logoH };
        } catch { /* logo fetch failed, continue without it */ }
      }
      // For per-hospital MoM in the PDF, pass an unfiltered source — admins/VPs get
      // the broadest set, everyone else uses their proxyEntries.
      const fullSourceForMom = (isAdmin || isVP) && allEntriesFull && allEntriesFull.length > 0
        ? allEntriesFull
        : proxyEntries;
      // 12-month trend: every session for the hospitals (and units) in this report,
      // ignoring the Dashboard date filter
      const trendHospitals = new Set(filteredDashboard.map(e => e.hospital).filter(Boolean));
      const trendEntries = fullSourceForMom.filter(e => trendHospitals.has(e.hospital) && unitPass(e));
      await generatePdf(filteredDashboard, summary, false, exportLabel, user?.user_metadata?.full_name || user?.email || "", brandingWithLogo, chartData, momData, allEntries, fullSourceForMom, networkStats, trendEntries);
      localStorage.setItem("caretrack_exported", "true");
    } catch (e) { console.error("PDF export failed:", e); alert(`PDF export failed: ${e?.message || e}`); }
    setExportingPdf(false);
  };


  const handleSummarize = async () => {
    if (!filteredDashboard.length) return;
    setSummarizing(true); setSummary("");
    try {
      const rows = filteredDashboard.map(e => {
        const mStr = METRICS.map(m => `${m.label}: ${pct(e[`${m.id}_num`], e[`${m.id}_den`]) ?? "N/A"}%`).join(", ");
        return `Date: ${e.date} | Hospital: ${e.hospital || "N/A"} | Location: ${e.location || "N/A"} | ${mStr}${e.notes ? ` | Notes: ${e.notes}` : ""}`;
      }).join("\n");
      // Routed through /api/ai-summary so the Anthropic key stays server-side.
      // The prompt and model pin live in api/ai-summary.js.
      const res = await fetch("/api/ai-summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        console.error("AI summary failed:", res.status, data);
        setSummary(`Unable to generate summary — ${data.error || `HTTP ${res.status}`}`);
      } else {
        setSummary(data.summary || "Unable to generate summary — empty response.");
      }
      setTimeout(() => summaryRef.current?.scrollIntoView({ behavior: "smooth" }), 100);
    } catch (err) {
      console.error("AI summary error:", err);
      setSummary(`Error generating summary — ${err?.message || "check API connectivity"}`);
    }
    setSummarizing(false);
  };

  // Mobile UX
  const [historyPage, setHistoryPage] = useState(20); // virtualised history — show N at a time
  const [pulling, setPulling] = useState(false);       // pull-to-refresh indicator
  const touchStartX = useRef(null);
  const touchStartY = useRef(null);
  const mainContentRef = useRef(null);

  // Cross-platform haptic feedback — navigator.vibrate on Android, AudioContext click on iOS
  const haptic = (type = "light") => {
    if (navigator.vibrate) {
      navigator.vibrate(type === "success" ? [40, 30, 40] : type === "heavy" ? 60 : 15);
    } else {
      // iOS fallback: tiny AudioContext click simulates haptic feel
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const buf = ctx.createBuffer(1, ctx.sampleRate * 0.01, ctx.sampleRate);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start();
        setTimeout(() => ctx.close(), 100);
      } catch {}
    }
  };
  const handleTouchStart = (e) => {
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
  };
  const handleTouchEnd = async (e) => {
    if (touchStartY.current === null) return;
    const dy = e.changedTouches[0].clientY - touchStartY.current;
    const dx = Math.abs(e.changedTouches[0].clientX - touchStartX.current);
    const scrollTop = mainContentRef.current?.scrollTop ?? window.scrollY;
    // Pull down ≥80px, mostly vertical, at top of scroll
    if (dy > 80 && dx < 40 && scrollTop < 10 && (tab === "dashboard" || tab === "history")) {
      setPulling(true);
      haptic("light");
      // Refetch sessions
      // Match every name this account's sessions may be stored under.
      const uNames = [...new Set(
        [myProfile?.full_name, user?.user_metadata?.full_name, user?.email]
          .map(n => (n || "").trim()).filter(Boolean)
      )];
      const { data, error: refreshErr } = await fetchAllRows(() => supabase.from("sessions").select("*").in("logged_by", uNames).order("created_at", { ascending: true }));
      // On a partial fetch, keep the existing full dataset rather than replacing it with a truncated one.
      if (refreshErr) setDbError("Refresh failed partway — showing previously loaded data. Pull again or reload to retry.");
      else if (data) setEntries(data);
      setPulling(false);
    }
    // Swipe left/right to change tab
    const tabs = isClinical
      ? ["log", "dashboard", "history"]
      : ["log", "dashboard", "history", "performers", "planner", ...((isDirector || isVP) ? ["region"] : []), ...(isAdmin ? ["admin"] : [])];
    const swipeX = e.changedTouches[0].clientX - touchStartX.current;
    const swipeY = Math.abs(e.changedTouches[0].clientY - touchStartY.current);
    if (Math.abs(swipeX) > 60 && swipeY < 40) {
      const cur = tabs.indexOf(tab);
      if (swipeX < 0 && cur < tabs.length - 1) { setTab(tabs[cur + 1]); haptic("light"); }
      if (swipeX > 0 && cur > 0) { setTab(tabs[cur - 1]); haptic("light"); }
    }
    touchStartX.current = null;
    touchStartY.current = null;
  };

  const Tab = ({ id, label, badge }) => (
    <button onClick={() => setTab(id)} style={{ padding: "10px 22px", background: "none", border: "none", cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, letterSpacing: "0.08em", color: tab === id ? C.primary : C.inkLight, borderBottom: tab === id ? `2px solid ${C.primary}` : "2px solid transparent", transition: "all 0.15s", position: "relative" }}>
      {label}
      {badge != null && <span style={{ marginLeft: 6, background: tab === id ? C.primary : C.surfaceAlt, color: tab === id ? "white" : C.inkMid, fontSize: 9, padding: "1px 6px", borderRadius: 10, fontFamily: "'IBM Plex Mono', monospace" }}>{badge}</span>}
    </button>
  );

  const DateRangeFilter = () => {
    const presets = [
      { label: "30D", days: 30 }, { label: "90D", days: 90 },
      { label: "YTD", ytd: true }, { label: "1Y", days: 365 },
    ];
    const applyPreset = (p) => {
      const to = new Date().toISOString().slice(0, 10);
      let from;
      if (p.ytd) { from = new Date(new Date().getFullYear(), 0, 1).toISOString().slice(0, 10); }
      else { const d = new Date(); d.setDate(d.getDate() - p.days); from = d.toISOString().slice(0, 10); }
      setDateFrom(from); setDateTo(to);
    };
    const isActive = (p) => {
      if (!dateFrom || !dateTo) return false;
      const to = new Date().toISOString().slice(0, 10);
      if (dateTo !== to) return false;
      if (p.ytd) return dateFrom === new Date(new Date().getFullYear(), 0, 1).toISOString().slice(0, 10);
      const d = new Date(); d.setDate(d.getDate() - p.days);
      return dateFrom === d.toISOString().slice(0, 10);
    };
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }} className="date-filter">
        <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.08em" }}>DATE</span>
        <div style={{ display: "flex", gap: 4 }}>
          {presets.map(p => (
            <button key={p.label} onClick={() => isActive(p) ? (setDateFrom(""), setDateTo("")) : applyPreset(p)}
              style={{ padding: "3px 8px", borderRadius: 5, border: `1px solid ${isActive(p) ? C.primary : C.border}`, background: isActive(p) ? C.primaryLight : "none", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: isActive(p) ? C.primary : C.inkLight, cursor: "pointer", letterSpacing: "0.04em" }}>
              {p.label}
            </button>
          ))}
        </div>
        <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}
          style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 8px", fontSize: 11, color: C.ink, outline: "none" }} />
        <span style={{ fontSize: 11, color: C.inkLight }}>to</span>
        <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}
          style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 8px", fontSize: 11, color: C.ink, outline: "none" }} />
        {(dateFrom || dateTo) && (
          <button onClick={() => { setDateFrom(""); setDateTo(""); }}
            style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 10px", fontSize: 10, color: C.inkLight, cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace" }}>CLEAR</button>
        )}
      </div>
    );
  };

  // Handle Supabase auth error redirects (e.g. expired magic link)
  const authErrorParams = (() => {
    const hash = window.location.hash.slice(1);
    const params = new URLSearchParams(hash);
    return {
      error: params.get("error"),
      code: params.get("error_code"),
      description: params.get("error_description"),
    };
  })();

  if (authErrorParams.error) {
    const isExpired = authErrorParams.code === "otp_expired";
    return (
      <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
        <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 16, padding: "40px 36px", maxWidth: 420, width: "100%", textAlign: "center" }}>
          <div style={{ width: 56, height: 56, borderRadius: "50%", background: C.redLight, border: `1px solid ${C.red}33`, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 20px", fontSize: 24 }}>⚠</div>
          <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.red, letterSpacing: "0.12em", marginBottom: 12 }}>
            {isExpired ? "LINK EXPIRED" : "ACCESS DENIED"}
          </div>
          <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, color: C.ink, marginBottom: 12 }}>
            {isExpired ? "This link has expired" : "Something went wrong"}
          </h2>
          <p style={{ fontSize: 13, color: C.inkLight, lineHeight: 1.6, marginBottom: 28 }}>
            {isExpired
              ? "Email sign-in links expire after 1 hour. Please return to the login page and request a new link or sign in with your password."
              : (authErrorParams.description?.replace(/\+/g, " ") || "An authentication error occurred.")}
          </p>
          <button
            onClick={() => { window.location.href = "/"; }}
            style={{ background: C.primary, color: "white", border: "none", borderRadius: 8, padding: "12px 28px", fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.08em", cursor: "pointer" }}>
            BACK TO LOGIN →
          </button>
          <div style={{ marginTop: 20, fontSize: 11, color: C.inkFaint }}>
            Need help? Contact Elizabeth Doherty — HoverTech CareTrack Administrator
          </div>
        </div>
      </div>
    );
  }

  // Password reset screen — shown when user clicks reset link from email
  if (showPasswordReset) {
    return <PasswordResetScreen onComplete={() => { setShowPasswordReset(false); }} />;
  }

  // Clinical invite signup — shown when user lands on /invite/<token>
  // Match runs before the auth gate so both logged-in and logged-out users hit it.
  const inviteMatch = typeof window !== "undefined" && window.location.pathname.match(/^\/invite\/([0-9a-f-]{36})\/?$/i);
  if (inviteMatch) {
    if (authLoading) {
      return <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center" }}><div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 12, color: C.inkLight }}>Loading...</div></div>;
    }
    return <ClinicalInviteScreen
      token={inviteMatch[1]}
      currentUser={user}
      onComplete={() => { /* URL is cleared by the screen; auth state change reloads the app naturally */ }}
    />;
  }

  if (authLoading) return <div style={{ minHeight: "100vh", background: C.bg, display: "flex", alignItems: "center", justifyContent: "center" }}><div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 12, color: C.inkLight }}>Loading...</div></div>;
  if (!user) return <LoginScreen onLogin={setUser} />;

  return (
    <>
    <div style={{ background: C.bg, minHeight: "100vh", color: C.ink, fontFamily: "'IBM Plex Sans', sans-serif" }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Libre+Baskerville:ital,wght@0,400;0,700;1,400&family=IBM+Plex+Mono:wght@300;400;500&family=IBM+Plex+Sans:wght@300;400;500;600&display=swap');
        * { box-sizing: border-box; margin: 0; padding: 0; }
        /* ── Mobile touch optimisations (global) ── */
        button, [role="button"], a {
          -webkit-tap-highlight-color: transparent;
          touch-action: manipulation;
        }
        /* Prevent accidental text selection during swipe gestures */
        .bottom-nav, .nav-tabs, .filter-bar, .metric-card-hover,
        .history-card-top, .history-actions, .admin-sub-nav {
          user-select: none;
          -webkit-user-select: none;
        }
        /* Minimum tap target 44×44px for all interactive elements */
        button { min-height: 36px; }
        input, textarea { -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
        input,textarea { font-family: 'IBM Plex Sans', sans-serif; outline: none; }
        input[type=number]::-webkit-inner-spin-button { -webkit-appearance: none; }
        ::-webkit-scrollbar { width: 5px; } ::-webkit-scrollbar-thumb { background: ${C.borderDark}; border-radius: 3px; }
        .savebtn:hover { background: ${C.primary} !important; color: white !important; border-color: ${C.primary} !important; }
        @keyframes savePulse {
          0%   { transform: scale(1); box-shadow: 0 0 0 0 ${C.green}66; }
          40%  { transform: scale(1.03); box-shadow: 0 0 0 8px ${C.green}00; }
          100% { transform: scale(1); box-shadow: 0 0 0 0 ${C.green}00; }
        }
        .savebtn-success { animation: savePulse 0.45s ease-out forwards; }
        .summarize:hover { background: ${C.primaryLight} !important; }
        .export-btn:hover { opacity: 0.85 !important; }
        .signout:hover { color: ${C.accent} !important; }
        .metric-card-hover:hover .hide-metric-btn { opacity: 1 !important; }
        .metric-card-hover:hover .hide-metric-btn:hover { background: ${C.surfaceAlt} !important; color: ${C.inkMid} !important; }
        .metric-card-hover { touch-action: manipulation; user-select: none; -webkit-user-select: none; cursor: default; }
        @media (max-width: 640px) {
          .metric-card-hover:active { opacity: 0.85; transform: scale(0.98); transition: transform 0.1s, opacity 0.1s; }
        }
        @media (max-width: 640px) {
          .admin-stats-grid { grid-template-columns: 1fr 1fr !important; gap: 10px !important; }
          .admin-user-card { flex-direction: column !important; }
          .admin-user-actions { flex-direction: row !important; width: 100% !important; margin-top: 10px; }
          .admin-user-actions button { flex: 1 !important; }
          .admin-sub-nav { overflow-x: auto !important; -webkit-overflow-scrolling: touch; }
          .admin-sub-nav button { white-space: nowrap !important; flex-shrink: 0 !important; }
        }
        /* Mobile optimisation */
        @media (max-width: 640px) {
          /* Hide top nav tabs — replaced by bottom nav */
          .nav-tabs { display: none !important; }

          /* Layout */
          .mobile-pad { padding: 16px 16px 100px !important; }
          .mobile-full { max-width: 100% !important; padding: 0 !important; }

          /* Header */
          .header-wrap { padding-top: env(safe-area-inset-top, 0px) !important; }
          .header-whats-new { display: none !important; }
          .header-signout { display: none !important; }
          .header-secondary-strip { display: flex !important; }
          .header-outer { padding: 0 16px !important; }
          .header-subtitle { display: none !important; }
          .header-meta { display: none !important; }
          .header-session-count { display: none !important; }
          .header-status { display: none !important; }
          .header-divider { display: none !important; }
          .header-user-name { display: none !important; }
          .header-right { gap: 8px !important; }

          /* Inputs */
          input, textarea, select { font-size: 16px !important; }

          /* Sticky save button — log tab only */
          .savebtn {
            position: fixed !important;
            bottom: calc(64px + env(safe-area-inset-bottom, 0px)) !important;
            left: 12px !important;
            right: 12px !important;
            width: auto !important;
            padding: 16px !important;
            font-size: 13px !important;
            z-index: 90 !important;
            border-radius: 12px !important;
            box-shadow: 0 -2px 20px rgba(0,0,0,0.18) !important;
          }

          /* Extra bottom padding on log tab so content isn't hidden behind sticky save */
          .log-form-bottom { padding-bottom: 100px !important; }

          /* Dashboard */
          .dashboard-header { flex-direction: column !important; align-items: flex-start !important; gap: 12px !important; }
          .dashboard-filters { align-items: flex-start !important; width: 100% !important; }
          .dashboard-title { font-size: 20px !important; }
          .metric-grid { grid-template-columns: repeat(2, 1fr) !important; gap: 10px !important; }
          .export-row { flex-direction: column !important; gap: 8px !important; }
          .export-row button { width: 100% !important; justify-content: center !important; }
          .mom-grid { grid-template-columns: 1fr !important; }
          .chart-container { overflow-x: auto; -webkit-overflow-scrolling: touch; }
          .mom-metric-row { font-size: 11px !important; }
          .mom-delta { min-width: 36px !important; }

          /* Filter bar */
          .filter-bar { flex-wrap: wrap !important; }
          .date-filter { flex-wrap: wrap !important; gap: 6px !important; }
          .date-filter input[type=date] { flex: 1 !important; min-width: 120px !important; }

          /* History */
          .history-card-top { flex-direction: column !important; gap: 12px !important; }
          .history-actions { flex-wrap: wrap !important; gap: 6px !important; justify-content: flex-start !important; }
          .history-actions button, .history-actions span { flex: 1 1 auto !important; text-align: center !important; justify-content: center !important; min-width: 80px !important; }
          .history-metric-grid { grid-template-columns: repeat(3, 1fr) !important; gap: 6px !important; }
          .history-notes { max-width: 100% !important; text-align: left !important; }

          /* Admin */
          .admin-stats-grid { grid-template-columns: 1fr 1fr !important; gap: 10px !important; }
          .admin-sub-nav { overflow-x: auto !important; -webkit-overflow-scrolling: touch; }
          .admin-sub-nav button { white-space: nowrap !important; flex-shrink: 0 !important; }
          .admin-user-card { flex-direction: column !important; }
          .admin-user-actions { flex-direction: row !important; width: 100% !important; margin-top: 10px; }
          .admin-user-actions button { flex: 1 !important; }
          .user-card-row { flex-wrap: wrap !important; }
          .user-actions { flex-direction: row !important; width: 100% !important; margin-top: 10px; }
          .user-actions button { flex: 1; }

          /* Bottom nav */
          .bottom-nav { display: flex !important; }
        }
        /* Print styles */
        @media print {
          body * { visibility: hidden; }
          .print-modal-overlay { visibility: visible !important; position: fixed !important; inset: 0 !important; background: white !important; display: flex !important; align-items: flex-start !important; justify-content: center !important; padding: 32px !important; z-index: 9999 !important; }
          .print-modal-overlay * { visibility: visible !important; }
          .print-modal-content { box-shadow: none !important; border-radius: 0 !important; max-height: none !important; overflow: visible !important; width: 100% !important; max-width: 700px !important; }
          .no-print { display: none !important; }
        }
      `}</style>


      {/* ── IMPERSONATION BANNER ── */}
      {viewAsUser && (
        <div style={{ background: C.amber, padding: "10px 32px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 16 }}>👁</span>
            <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, fontWeight: 700, color: "white", letterSpacing: "0.06em" }}>
              VIEWING AS: {viewAsUser.full_name || viewAsUser.email}
            </span>
            <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: "rgba(255,255,255,0.8)" }}>
              — read-only view of their data
            </span>
          </div>
          <button onClick={() => { setViewAsUser(null); setTab(realIsAdmin ? "admin" : "region"); }}
            style={{ background: "white", border: "none", borderRadius: 6, padding: "5px 16px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.amber, fontWeight: 700, cursor: "pointer", letterSpacing: "0.06em" }}>
            EXIT VIEW ✕
          </button>
        </div>
      )}
      {(isDirector || isVP) && repFilter !== "All" && !viewAsUser && (
        <div style={{ background: C.primaryLight, borderBottom: `1px solid ${C.primary}33`, padding: "8px 32px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, color: C.primary, letterSpacing: "0.06em" }}>
            FILTERED: {repFilter}
          </span>
          <button onClick={() => setRepFilter("All")} style={{ background: "none", border: `1px solid ${C.primary}44`, borderRadius: 6, padding: "3px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, cursor: "pointer", letterSpacing: "0.05em" }}>
            CLEAR FILTER ✕
          </button>
        </div>
      )}

      {/* Header */}
      <div className="header-wrap" style={{ background: C.surface, borderBottom: `1px solid ${C.border}`, boxShadow: "0 1px 4px rgba(79,110,119,0.06)" }}>
        <div style={{ maxWidth: 1120, margin: "0 auto", padding: "0 32px" }} className="header-outer">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 0 0" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
              <img src="/hovertech-logo.png" alt="HoverTech" style={{ height: 36, objectFit: "contain" }} />
              <div style={{ width: 1, height: 28, background: C.border }} />
              <div>
                <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.15em" }}>CARETRACK</div>
                <div className="header-subtitle" style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color: C.inkFaint, letterSpacing: "0.1em" }}>BEDSIDE PRACTICE AUDITS</div>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 16 }} className="header-right">
              <span className="header-status">{!isOnline
                ? <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.amber }}>● OFFLINE{offlineQueue.length > 0 ? ` · ${offlineQueue.length} QUEUED` : ""}</span>
                : syncing
                  ? <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.primary }}>● SYNCING...</span>
                  : !loading && !dbError
                    ? <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.green }}>● CONNECTED</span>
                    : dbError
                      ? <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.red }}>● DB ERROR</span>
                      : null
              }</span>
              {syncResult && <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.green }}>{syncResult}</span>}
              <button className="header-whats-new" onClick={() => { setShowChangelog(true); setChangelogBadge(false); localStorage.setItem("caretrack_changelog_seen", CURRENT_VERSION); }}
                style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "3px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer", position: "relative" }}>
                WHAT'S NEW {changelogBadge && <span style={{ position: "absolute", top: -4, right: -4, width: 8, height: 8, borderRadius: "50%", background: C.red }} />}
              </button>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }} className="header-meta">
                <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight }} className="header-session-count">{entries.length} SESSIONS{offlineQueue.length > 0 ? ` (${offlineQueue.length} pending)` : ""}</div>
                {streak > 0 && (
                  <div title={`${streak} consecutive week${streak !== 1 ? "s" : ""} with sessions logged`}
                    style={{ display: "flex", alignItems: "center", gap: 4, background: streak >= 4 ? C.amberLight : C.surfaceAlt, border: `1px solid ${streak >= 4 ? C.amber : C.border}`, borderRadius: 12, padding: "2px 8px" }}>
                    <span style={{ fontSize: 12 }}>{streak >= 8 ? "🔥" : streak >= 4 ? "⚡" : "✦"}</span>
                    <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color: streak >= 4 ? C.amber : C.inkLight, letterSpacing: "0.05em" }}>{streak}W STREAK</span>
                  </div>
                )}
              </div>
              <div style={{ width: 1, height: 20, background: C.border }} className="header-divider" />
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <div style={{ width: 28, height: 28, borderRadius: "50%", background: isAdmin ? C.accentLight : isClinical ? C.greenLight : C.primaryLight, border: `1px solid ${(isAdmin ? C.accent : isClinical ? C.green : C.primary)}33`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 600, color: isAdmin ? C.accent : isClinical ? C.green : C.primary }}>
                  {userName.charAt(0).toUpperCase()}
                </div>
                <div className="header-user-name">
                  <div style={{ fontSize: 12, fontWeight: 500, color: C.ink, lineHeight: 1.2 }}>{userName}</div>
                  {isAdmin && <div style={{ fontSize: 9, color: C.accent, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>ADMIN</div>}
                  {isClinical && <div style={{ fontSize: 9, color: C.green, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>CLINICAL USER</div>}
                </div>
                <button onClick={() => {
                    const next = !darkMode;
                    setDarkMode(next);
                    const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
                    if (next === systemDark) localStorage.removeItem("caretrack_dark");
                    else localStorage.setItem("caretrack_dark", next);
                  }}
                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 20, cursor: "pointer", fontSize: 14, padding: "3px 10px", color: C.inkLight, transition: "all 0.2s", lineHeight: 1 }}
                  title={darkMode ? "Switch to light mode" : "Switch to dark mode"}>
                  {darkMode ? "☀️" : "🌙"}
                </button>
                <button className="signout header-signout" onClick={handleLogout} style={{ background: "none", border: "none", cursor: "pointer", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.05em", transition: "color 0.15s" }}>SIGN OUT</button>
              </div>
            </div>
          </div>
          <div style={{ display: "flex", marginTop: 4 }} className="nav-tabs">
            <Tab id="log" label="LOG AUDIT" />
            {!isClinical && <Tab id="assessment" label="ASSESSMENT" />}
            <Tab id="dashboard" label="DASHBOARD" />
            <Tab id="history" label="HISTORY" badge={entries.length > 0 ? entries.length : null} />
            {!isClinical && <Tab id="performers" label="PERFORMERS" />}
            {!isClinical && <Tab id="planner" label="PLANNER" />}
            {(isDirector || isVP || isAdmin) && <Tab id="region" label={isVP || isAdmin ? "ALL REGIONS" : "MY REGION"} />}
            {isAdmin && <Tab id="admin" label="ADMIN" badge="ADMIN" />}
          </div>

          {/* Secondary strip — mobile only, shows items hidden from main header row */}
          <div className="header-secondary-strip" style={{ display: "none", alignItems: "center", justifyContent: "space-between", padding: "4px 0 6px", borderTop: `0.5px solid ${C.border}` }}>
            <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color: C.inkLight }}>
              {entries.length} SESSIONS{offlineQueue.length > 0 ? ` · ${offlineQueue.length} PENDING` : ""}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <button onClick={() => { setShowChangelog(true); setChangelogBadge(false); localStorage.setItem("caretrack_changelog_seen", CURRENT_VERSION); }}
                style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "2px 8px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer", position: "relative", whiteSpace: "nowrap" }}>
                WHAT'S NEW {changelogBadge && <span style={{ position: "absolute", top: -3, right: -3, width: 6, height: 6, borderRadius: "50%", background: C.red }} />}
              </button>
              <button className="signout" onClick={handleLogout} style={{ background: "none", border: "none", cursor: "pointer", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.05em" }}>SIGN OUT</button>
            </div>
          </div>
        </div>
      </div>

      {dbError && <div onClick={() => setDbError(null)} style={{ background: C.redLight, borderBottom: `1px solid #f0c8c8`, padding: "12px 32px", cursor: "pointer" }} title="Click to dismiss"><div style={{ maxWidth: 1120, margin: "0 auto", fontSize: 13, color: C.red, display: "flex", justifyContent: "space-between", alignItems: "center" }}><span>⚠ {dbError}</span><span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, opacity: 0.6 }}>DISMISS ✕</span></div></div>}
      {updateReady && (
        <div role="status" style={{ background: C.primaryLight, borderBottom: `1px solid ${C.primary}44`, padding: "10px 16px" }}>
          <div style={{ maxWidth: 1120, margin: "0 auto", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div style={{ fontSize: 13, color: C.ink, flex: "1 1 220px" }}>
              <strong>A new version of CareTrack is available.</strong>
              {tab === "log" && (form.hospital || form.location)
                ? " Save your session first, then reload."
                : " Reload to get the latest fixes."}
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              <button onClick={() => setUpdateReady(false)}
                style={{ padding: "8px 12px", borderRadius: 6, border: `1px solid ${C.border}`, background: "none", color: C.inkMid, fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em", cursor: "pointer" }}>
                LATER
              </button>
              <button onClick={() => window.location.reload()}
                style={{ padding: "8px 14px", borderRadius: 6, border: "none", background: C.primary, color: "#fff", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em", fontWeight: 600, cursor: "pointer" }}>
                RELOAD
              </button>
            </div>
          </div>
        </div>
      )}
      {!isOnline && (
        <div style={{ background: "#fdf6e8", borderBottom: `1px solid #e8d4a0`, padding: "10px 32px" }}>
          <div style={{ maxWidth: 1120, margin: "0 auto", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ fontSize: 13, color: C.amber }}>
              ⚠ You're offline — sessions will be saved locally and synced automatically when you reconnect.
              {offlineQueue.length > 0 && <strong> {offlineQueue.length} session{offlineQueue.length !== 1 ? "s" : ""} pending sync.</strong>}
            </div>
          </div>
        </div>
      )}

      <div ref={mainContentRef} onTouchStart={handleTouchStart} onTouchEnd={handleTouchEnd} style={{ maxWidth: 1120, margin: "0 auto", padding: "32px 32px 120px" }} className="mobile-pad">

        {/* Pull-to-refresh indicator */}
        {pulling && (
          <div style={{ textAlign: "center", padding: "8px 0 16px", fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.primary, letterSpacing: "0.08em" }}>
            ↻ REFRESHING...
          </div>
        )}

        {/* ── LOG SESSION ── */}
        {tab === "log" && (
          <div style={{ maxWidth: 720 }} className="mobile-full log-form-bottom">
            <div style={{ marginBottom: 20 }}>
              <h1 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 26, fontWeight: 400 }}>Log Audit</h1>
              {isClinical ? (
                <p style={{ color: C.inkMid, fontSize: 13, marginTop: 4 }}>
                  Logging as <strong>{userName}</strong> for <strong>{myProfile?.clinical_hospital}</strong>
                </p>
              ) : (
                <p style={{ color: C.inkMid, fontSize: 13, marginTop: 4 }}>Logging as <strong>{userName}</strong>{viewAsUser && <span style={{ color: C.amber, marginLeft: 6 }}>(viewing as {userName})</span>}</p>
              )}
            </div>

            {/* Monthly summary strip */}
            {(() => {
              const now = new Date();
              const thisMonth = now.getMonth();
              const thisYear = now.getFullYear();
              const lastMonth = thisMonth === 0 ? 11 : thisMonth - 1;
              const lastMonthYear = thisMonth === 0 ? thisYear - 1 : thisYear;
              const myEntries = isKAM ? kamEntries : entries.filter(isMySession);
              const thisMonthSessions = myEntries.filter(e => {
                if (!e.date) return false;
                const [y, m] = e.date.split("-").map(Number);
                return m - 1 === thisMonth && y === thisYear;
              });
              const lastMonthSessions = myEntries.filter(e => {
                if (!e.date) return false;
                const [y, m] = e.date.split("-").map(Number);
                return m - 1 === lastMonth && y === lastMonthYear;
              });
              const thisMonthHospitals = new Set(thisMonthSessions.map(e => e.hospital).filter(Boolean)).size;
              const delta = thisMonthSessions.length - lastMonthSessions.length;
              const monthName = now.toLocaleString("en-US", { month: "long" });
              const avgCompliance = (() => {
                return pooledOverall(thisMonthSessions, METRICS);
              })();
              return (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10, marginBottom: 24 }}>
                  {[
                    {
                      label: `${monthName} Sessions`,
                      value: thisMonthSessions.length,
                      sub: delta === 0 ? "same as last month" : `${delta > 0 ? "+" : ""}${delta} vs last month`,
                      subColor: delta > 0 ? C.green : delta < 0 ? C.red : C.inkLight,
                    },
                    {
                      label: "Hospitals",
                      value: thisMonthHospitals,
                      sub: `this month`,
                      subColor: C.inkLight,
                    },
                    {
                      label: "Avg Compliance",
                      value: avgCompliance !== null ? `${avgCompliance}%` : "—",
                      sub: "this month",
                      subColor: avgCompliance !== null ? pctColor(avgCompliance) : C.inkLight,
                      valueColor: avgCompliance !== null ? pctColor(avgCompliance) : C.inkFaint,
                    },
                  ].map(({ label, value, sub, subColor, valueColor }) => (
                    <div key={label} style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "12px 14px" }}>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 8, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 6 }}>{label.toUpperCase()}</div>
                      <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 700, color: valueColor || C.ink, lineHeight: 1 }}>{value}</div>
                      <div style={{ fontSize: 10, color: subColor, marginTop: 4 }}>{sub}</div>
                    </div>
                  ))}
                </div>
              );
            })()}
            <div style={{ marginBottom: 16 }}>
              <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>DATE <span style={{ color: C.red }}>*</span></label>
              <input type="date" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))}
                style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px", fontSize: 14, color: C.ink }}
                onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} />
            </div>
            <div style={{ marginBottom: 16 }}>
              {isClinical ? (
                <>
                  <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>HOSPITAL NAME</label>
                  <div style={{ width: "100%", background: C.surfaceAlt, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 36px 10px 12px", fontSize: 14, color: C.inkMid, display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "not-allowed" }}>
                    <span>{form.hospital || myProfile?.clinical_hospital || "—"}</span>
                    <span style={{ fontSize: 11, opacity: 0.6 }}>🔒</span>
                  </div>
                </>
              ) : (
                <HospitalInput value={form.hospital} onChange={val => { setForm(f => ({ ...f, hospital: val, location: "", protocol_for_use: "" })); setAuditHeelBoots(false); setAuditTurnClock(false); setAuditAirSupplyConnected(false); }} hospitals={isKAM ? kamAccounts : hospitals} entries={isKAM ? kamEntries : entries} />
              )}
            </div>
            <div style={{ marginBottom: 16 }}>
              <UnitInput
                value={form.location}
                hospital={form.hospital}
                onChange={val => {
                  const savedProtocol = getProtocolForUnit(form.hospital, val);
                  setForm(f => ({ ...f, location: val, ...(savedProtocol ? { protocol_for_use: savedProtocol } : {}) }));
                }}
              />
            </div>
            <div style={{ marginBottom: 24 }}>
              <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>PROTOCOL FOR USE</label>
              <textarea value={form.protocol_for_use} onChange={e => setForm(f => ({ ...f, protocol_for_use: e.target.value }))} placeholder="Describe the protocol or intended use for this audit..."
                rows={3} style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px", fontSize: 14, color: C.ink, resize: "vertical", lineHeight: 1.6 }}
                onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, marginBottom: 20 }}>
              {/* Input mode toggle */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <label style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em" }}>COMPLIANCE METRICS</label>
                <div style={{ display: "flex", background: C.surfaceAlt, borderRadius: 20, border: `1px solid ${C.border}`, overflow: "hidden" }}>
                  {[["simple", "Simple"], ["grid", "Per Bed"]].map(([mode, label]) => (
                    <button key={mode} onClick={() => { setInputMode(mode); localStorage.setItem("caretrack_input_mode", mode); }}
                      style={{ padding: "5px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.04em", cursor: "pointer", border: "none", transition: "all 0.15s",
                        background: inputMode === mode ? C.primary : "transparent", color: inputMode === mode ? "white" : C.inkLight }}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {isKaiser(form.hospital) && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ background: auditHeelBoots ? C.amberLight : C.surfaceAlt, border: `1px solid ${auditHeelBoots ? C.amber : C.border}`, borderRadius: 10, padding: "12px 16px" }}>
                    <label style={{ display: "flex", alignItems: "flex-start", gap: 12, cursor: "pointer" }}>
                      <div style={{ marginTop: 2, flexShrink: 0 }}>
                        <input type="checkbox" checked={auditHeelBoots} onChange={e => setAuditHeelBoots(e.target.checked)}
                          style={{ width: 18, height: 18, accentColor: C.amber, cursor: "pointer" }} />
                      </div>
                      <div>
                        <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", fontWeight: 700, color: auditHeelBoots ? C.amber : C.inkLight, letterSpacing: "0.06em", marginBottom: 3 }}>👢  AUDIT HEEL BOOTS</div>
                        <div style={{ fontSize: 13, color: C.inkMid, lineHeight: 1.5 }}>Check this box to include the <strong>Heel Boots On</strong> compliance metric for this session.</div>
                      </div>
                    </label>
                  </div>
                  <div style={{ background: auditTurnClock ? C.amberLight : C.surfaceAlt, border: `1px solid ${auditTurnClock ? C.amber : C.border}`, borderRadius: 10, padding: "12px 16px" }}>
                    <label style={{ display: "flex", alignItems: "flex-start", gap: 12, cursor: "pointer" }}>
                      <div style={{ marginTop: 2, flexShrink: 0 }}>
                        <input type="checkbox" checked={auditTurnClock} onChange={e => setAuditTurnClock(e.target.checked)}
                          style={{ width: 18, height: 18, accentColor: C.amber, cursor: "pointer" }} />
                      </div>
                      <div>
                        <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", fontWeight: 700, color: auditTurnClock ? C.amber : C.inkLight, letterSpacing: "0.06em", marginBottom: 3 }}>🕐  AUDIT TURN CLOCK</div>
                        <div style={{ fontSize: 13, color: C.inkMid, lineHeight: 1.5 }}>Check this box to include the <strong>Turn Clock</strong> compliance metric for this session.</div>
                      </div>
                    </label>
                  </div>
                  {isKaiserSouthSac(form.hospital) && (
                    <div style={{ background: auditAirSupplyConnected ? C.amberLight : C.surfaceAlt, border: `1px solid ${auditAirSupplyConnected ? C.amber : C.border}`, borderRadius: 10, padding: "12px 16px" }}>
                      <label style={{ display: "flex", alignItems: "flex-start", gap: 12, cursor: "pointer" }}>
                        <div style={{ marginTop: 2, flexShrink: 0 }}>
                          <input type="checkbox" checked={auditAirSupplyConnected} onChange={e => setAuditAirSupplyConnected(e.target.checked)}
                            style={{ width: 18, height: 18, accentColor: C.amber, cursor: "pointer" }} />
                        </div>
                        <div>
                          <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", fontWeight: 700, color: auditAirSupplyConnected ? C.amber : C.inkLight, letterSpacing: "0.06em", marginBottom: 3 }}>🔌  AUDIT AIR SUPPLY CONNECTED</div>
                          <div style={{ fontSize: 13, color: C.inkMid, lineHeight: 1.5 }}>Check this box to include the <strong>Air Supply Connected</strong> compliance metric for this session. <span style={{ color: C.inkLight }}>(Kaiser South Sacramento)</span></div>
                        </div>
                      </label>
                    </div>
                  )}
                </div>
              )}
              {inputMode === "simple" ? (
                getMetrics(form.hospital).filter(m => (m.id !== "heel_boots" || auditHeelBoots) && (m.id !== "turn_clock" || auditTurnClock) && (m.id !== "air_supply_connected" || auditAirSupplyConnected)).map(m => <MetricInput key={m.id} metric={m} num={form[`${m.id}_num`]} den={form[`${m.id}_den`]} onChange={(field, val) => updateMetric(m.id, field, val)} />)
              ) : (
                <>
                  {/* Bed count input */}
                  {form.hospital && form.location ? (
                    <>
                      {/* Early duplicate warning */}
                      {(() => {
                        const earlyDup = form.date && entries.find(e =>
                          e.date === form.date &&
                          e.hospital?.toLowerCase().trim() === form.hospital.toLowerCase().trim() &&
                          unitKey(e.location) === unitKey(form.location)
                        );
                        return earlyDup ? (
                          <div style={{ background: C.amberLight, border: `1px solid ${C.amber}44`, borderRadius: 10, padding: "12px 16px", display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 4 }}>
                            <span style={{ fontSize: 16, flexShrink: 0 }}>⚠️</span>
                            <div>
                              <div style={{ fontSize: 12, fontWeight: 600, color: C.amber, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.04em", marginBottom: 3 }}>DUPLICATE SESSION</div>
                              <div style={{ fontSize: 12, color: C.inkMid, lineHeight: 1.5 }}>
                                A session for <strong>{form.hospital} — {form.location}</strong> on <strong>{form.date}</strong> already exists. You can still save, but check if this is intentional.
                              </div>
                            </div>
                          </div>
                        ) : null;
                      })()}
                      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <div style={{ flex: "0 0 auto" }}>
                          <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 4 }}>NUMBER OF BEDS</label>
                          <input type="number" min="1" max="100" value={bedCount || ""} placeholder="0"
                            onChange={e => {
                              const n = Math.max(0, Math.min(100, parseInt(e.target.value) || 0));
                              setBedCount(n); // update display immediately
                            }}
                            onBlur={e => handleBedCountChange(e.target.value)}
                            onKeyDown={e => { if (e.key === "Enter") { e.target.blur(); handleBedCountChange(e.target.value); } }}
                            style={{ width: 80, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 10px", fontSize: 16, fontFamily: "'Libre Baskerville', serif", color: C.ink, textAlign: "center" }}
                            onFocus={e => e.target.style.borderColor = C.primary} />
                        </div>
                        {bedCount > 0 && (
                          <div style={{ fontSize: 11, color: C.inkLight, fontFamily: "'IBM Plex Mono', monospace", paddingTop: 16, display: "flex", alignItems: "center", gap: 6 }}>
                            {form.location} · {bedCount} bed{bedCount !== 1 ? "s" : ""}
                            {getBedCount(form.hospital, form.location) > 0 && (
                              <span style={{ background: C.primaryLight, color: C.primary, border: `1px solid ${C.primary}33`, borderRadius: 10, padding: "1px 7px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>SAVED</span>
                            )}
                          </div>
                        )}
                      </div>
                      {bedCount > 0 && bedGrid.length > 0 && (
                        <BedGrid
                          metrics={getMetrics(form.hospital).filter(m => (m.id !== "heel_boots" || auditHeelBoots) && (m.id !== "turn_clock" || auditTurnClock) && (m.id !== "air_supply_connected" || auditAirSupplyConnected))}
                          hospital={form.hospital}
                          beds={bedGrid}
                          onChange={setBedGrid}
                          onAddBed={() => {
                            const activeMetrics = getMetrics(form.hospital);
                            const newCount = bedCount + 1;
                            setBedCount(newCount);
                            saveBedCount(form.hospital, form.location, newCount);
                            const newBed = createEmptyBed(activeMetrics, newCount);
                            newBed.room = String(newCount);
                            setBedGrid(prev => [...prev, newBed]);
                          }}
                          onRemoveBed={(idx) => {
                            const newCount = Math.max(1, bedCount - 1);
                            setBedCount(newCount);
                            saveBedCount(form.hospital, form.location, newCount);
                            setBedGrid(prev => prev.filter((_, i) => i !== idx));
                          }}
                        />
                      )}
                    </>
                  ) : (
                    <div style={{ padding: "24px 0", textAlign: "center", color: C.inkLight, fontSize: 12, fontFamily: "'IBM Plex Mono', monospace" }}>
                      Select a hospital and unit above to enter bed-level data.
                    </div>
                  )}
                </>
              )}
            </div>
            <div style={{ marginBottom: 24 }}>
              <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>NOTES (OPTIONAL)</label>
              <textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Observations, context, follow-up actions..."
                rows={3} style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px", fontSize: 14, color: C.ink, resize: "vertical", lineHeight: 1.6 }}
                onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} />
            </div>
            {/* Photo Upload */}
            <div style={{ marginBottom: 24 }}>
              <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 8 }}>ATTACH PHOTOS (UP TO 3)</label>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                {photos.map((f, i) => (
                  <div key={i} style={{ position: "relative" }}>
                    <img src={URL.createObjectURL(f)} alt="" style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8, border: `1px solid ${C.border}` }} />
                    <button onClick={() => setPhotos(prev => prev.filter((_, j) => j !== i))}
                      style={{ position: "absolute", top: -6, right: -6, width: 18, height: 18, borderRadius: "50%", background: C.red, border: "none", color: "white", fontSize: 10, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>✕</button>
                  </div>
                ))}
                {photos.length < 3 && (
                  <label style={{ width: 72, height: 72, border: `2px dashed ${C.border}`, borderRadius: 8, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", cursor: "pointer", color: C.inkLight, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", gap: 4 }}>
                    <span style={{ fontSize: 20 }}>+</span>
                    <span>PHOTO</span>
                    <input type="file" accept="image/*" style={{ display: "none" }} onChange={ev => { const f = ev.target.files[0]; if (f) setPhotos(prev => [...prev, f]); ev.target.value = ""; }} />
                  </label>
                )}
              </div>
              {photoUploading && <div style={{ marginTop: 8, fontSize: 11, color: C.inkMid, fontFamily: "'IBM Plex Mono', monospace" }}>Uploading photos...</div>}
            </div>

            {saveError && <div style={{ marginBottom: 16, padding: "10px 14px", background: C.redLight, border: `1px solid #f0c8c8`, borderRadius: 8, fontSize: 13, color: C.red }}>⚠ {saveError}</div>}
            <button className={`savebtn${saved ? " savebtn-success" : ""}`} onClick={handleSave} disabled={saving || !!dbError}
              style={{ background: saved ? C.green : !isOnline ? C.amberLight : C.surfaceAlt, border: `1px solid ${saved ? C.green : !isOnline ? C.amber : C.borderDark}`, borderRadius: 8, padding: "12px 28px", fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.08em", color: saved ? "white" : !isOnline ? C.amber : C.ink, cursor: saving ? "not-allowed" : "pointer", transition: "background 0.2s, color 0.2s, border-color 0.2s", opacity: saving ? 0.6 : 1 }}>
              {saved ? `✓ SAVED · ${savedAt ? new Date(savedAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }) : ""}` : saving ? "SAVING..." : !isOnline ? "SAVE OFFLINE →" : "SAVE SESSION →"}
            </button>
          </div>
        )}

        {/* ── DELETION REQUEST MODAL ── */}
      {deletionRequestModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
          <div style={{ background: C.surface, borderRadius: 16, padding: 32, width: "100%", maxWidth: 460, boxShadow: "0 8px 40px rgba(0,0,0,0.18)" }}>
            <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.red, letterSpacing: "0.08em", marginBottom: 8 }}>REQUEST SESSION DELETION</div>
            <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 18, color: C.ink, marginBottom: 4 }}>{deletionRequestModal.session.hospital}</div>
            <div style={{ fontSize: 13, color: C.inkMid, marginBottom: 20 }}>{deletionRequestModal.session.date}{deletionRequestModal.session.location ? ` · ${deletionRequestModal.session.location}` : ""}</div>
            <div style={{ fontSize: 13, color: C.inkMid, marginBottom: 16, lineHeight: 1.6 }}>This will notify an admin to review and delete this session. You can add an optional reason below.</div>
            <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>REASON (OPTIONAL)</label>
            <textarea value={deletionRequestReason} onChange={e => setDeletionRequestReason(e.target.value)}
              placeholder="e.g. Entered incorrect data, duplicate session..."
              rows={3} style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px", fontSize: 13, color: C.ink, resize: "vertical", lineHeight: 1.5, marginBottom: 20, boxSizing: "border-box" }}
              onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} />
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button onClick={() => { setDeletionRequestModal(null); setDeletionRequestReason(""); }}
                style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 20px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, cursor: "pointer" }}>CANCEL</button>
              <button onClick={() => handleRequestDeletion(deletionRequestModal.session.id, deletionRequestReason)}
                style={{ background: C.red, border: "none", borderRadius: 8, padding: "9px 20px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.05em" }}>SUBMIT REQUEST</button>
            </div>
          </div>
        </div>
      )}

      {/* ── ASSESSMENT ── */}
        {tab === "assessment" && (
          <AssessmentTab
            C={C}
            userName={userName}
            hospitals={isKAM ? kamAccounts : hospitals}
            entries={isKAM ? kamEntries : entries}
            HospitalInput={HospitalInput}
            UnitInput={UnitInput}
          />
        )}

      {/* ── DASHBOARD ── */}
        {tab === "dashboard" && (
          <div>
            {/* Hospital branding banner */}
            {activeBranding && (
              <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 20, padding: "14px 20px", background: activeBranding.accentColor ? activeBranding.accentColor + "18" : C.primaryLight, border: `1px solid ${activeBranding.accentColor || C.primary}33`, borderRadius: 10 }}>
                {activeBranding.logoUrl && (
                  <img src={activeBranding.logoUrl} alt={hospitalFilter} style={{ height: 40, maxWidth: 140, objectFit: "contain" }} onError={e => e.target.style.display = "none"} />
                )}
                <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 16, fontWeight: 700, color: activeBranding.accentColor || C.primary }}>{hospitalFilter}</div>
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 20, flexWrap: "wrap", gap: 12 }} className="dashboard-header">
              <div>
                <h1 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 26, fontWeight: 400, marginBottom: 4, color: activeBranding?.accentColor || C.ink }} className="dashboard-title">Compliance Dashboard</h1>
                {isClinical ? (
                  <p style={{ color: C.inkMid, fontSize: 13 }}>
                    Compliance for <strong style={{ color: C.ink }}>{myProfile?.clinical_hospital}</strong>
                    {clinicalRepName && <> · Reporting from <strong style={{ color: C.ink }}>{clinicalRepName}</strong></>}
                    {!loading && <> · {filteredDashboard.length} session{filteredDashboard.length !== 1 ? "s" : ""}</>}
                  </p>
                ) : (
                  <p style={{ color: C.inkMid, fontSize: 13 }}>{loading ? "Loading..." : `${filteredDashboard.length} session${filteredDashboard.length !== 1 ? "s" : ""}${multiActive ? ` · ${hospitalMultiFilter.length} hospitals` : (hospitalFilter !== "All" ? ` · ${hospitalFilter}` : "")}${unitLabel ? ` · ${unitLabel}` : ""}${repFilter !== "All" ? ` · ${repFilter.split(" ")[0]}` : ""}${dateFrom || dateTo ? ` · filtered` : ""}`}</p>
                )}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-end" }} className="dashboard-filters">
                {isClinical
                  ? <FilterBar value={hospitalFilter} onChange={() => {}} label="HOSPITAL" hospitals={[]} locked={true} />
                  : (() => {
                      // Admins/VPs see the full hospital_branding list so they can pick hospitals
                      // that don't yet have any sessions logged.
                      const list = (isAdmin || isVP) && hospitalList.length > 0 ? hospitalList : hospitals;
                      return list.length > 0 && <FilterBar value={hospitalFilter} onChange={v => { setHospitalFilter(v); setUnitFilters([]); setHospitalMultiFilter([]); }} label="HOSPITAL" hospitals={list} />;
                    })()
                }
                {/* Admin/VP multi-hospital selector — only useful when single-select is "All" */}
                {(isAdmin || isVP) && hospitalFilter === "All" && (() => {
                  // Admins/VPs use the full hospital list from hospital_branding so they can pick
                  // hospitals that don't yet have any sessions logged.
                  const fullList = hospitalList.length > 0 ? hospitalList : hospitals;
                  if (fullList.length <= 1) return null;
                  return (
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 8, flexWrap: "wrap", maxWidth: 680, justifyContent: "flex-end" }} className="filter-bar">
                    <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.08em", whiteSpace: "nowrap", paddingTop: 9 }}>MULTI</span>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "flex-end" }}>
                      {fullList.map(h => {
                        const selected = hospitalMultiFilter.includes(h);
                        return (
                          <button key={h}
                            onClick={() => setHospitalMultiFilter(prev => selected ? prev.filter(x => x !== h) : [...prev, h])}
                            style={{ padding: "5px 11px", borderRadius: 14, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", cursor: "pointer", transition: "all 0.15s", border: `1px solid ${selected ? C.primary : C.border}`, background: selected ? C.primary : "none", color: selected ? "white" : C.inkMid, letterSpacing: "0.04em" }}>
                            {h}
                          </button>
                        );
                      })}
                      {hospitalMultiFilter.length > 0 && (
                        <button onClick={() => setHospitalMultiFilter([])}
                          style={{ padding: "5px 11px", borderRadius: 14, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", cursor: "pointer", border: `1px solid ${C.red}33`, background: "none", color: C.red, letterSpacing: "0.04em" }}>
                          CLEAR ({hospitalMultiFilter.length})
                        </button>
                      )}
                    </div>
                  </div>
                  );
                })()}
                {hospitalFilter !== "All" && (() => {
                  const units = [...new Set(proxyEntries.filter(e => e.hospital === hospitalFilter && e.location).map(e => e.location))].sort();
                  if (units.length <= 1) return null;
                  return <MultiFilterBar values={unitFilters} onChange={setUnitFilters} label="UNIT" options={units} />;
                })()}
                {(isDirector || isVP) && regionRepNames.length > 0 && (
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }} className="filter-bar">
                    <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.08em", whiteSpace: "nowrap" }}>REP</span>
                    <select value={repFilter} onChange={e => setRepFilter(e.target.value)}
                      style={{ background: repFilter !== "All" ? C.primary : C.surface, border: `1px solid ${repFilter !== "All" ? C.primary : C.border}`, borderRadius: 20, padding: "6px 14px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: repFilter !== "All" ? "white" : C.inkMid, cursor: "pointer", outline: "none", minHeight: 36 }}>
                      <option value="All">All Reps</option>
                      {regionRepNames.map(r => <option key={r} value={r}>{r}</option>)}
                    </select>
                    {repFilter !== "All" && (
                      <button onClick={() => setRepFilter("All")} style={{ background: "none", border: "none", cursor: "pointer", fontSize: 14, color: C.inkLight, padding: "0 4px" }}>✕</button>
                    )}
                  </div>
                )}
                <DateRangeFilter />
              </div>
            </div>
            {loading ? (
              <div style={{ padding: "60px 0", textAlign: "center", color: C.inkLight, fontFamily: "'IBM Plex Mono', monospace", fontSize: 12 }}>Loading data...</div>
            ) : (
              <>
                {/* ── Export buttons — top of dashboard ── */}
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 20 }} className="export-row">
                  <button className="export-btn" onClick={handleExport} disabled={exporting || filteredDashboard.length === 0}
                    style={{ display: "flex", alignItems: "center", gap: 8, background: C.primary, border: `1px solid ${C.primary}`, borderRadius: 8, padding: "11px 18px", color: "white", cursor: filteredDashboard.length === 0 ? "not-allowed" : "pointer", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.08em", opacity: filteredDashboard.length === 0 ? 0.5 : 1 }}>
                    ↓ {exporting ? "GENERATING..." : "EXPORT PPTX"}
                  </button>
                  <button className="export-btn" onClick={handlePdfExport} disabled={exportingPdf || filteredDashboard.length === 0}
                    style={{ display: "flex", alignItems: "center", gap: 8, background: C.accent, border: `1px solid ${C.accent}`, borderRadius: 8, padding: "11px 18px", color: "white", cursor: filteredDashboard.length === 0 ? "not-allowed" : "pointer", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.08em", opacity: filteredDashboard.length === 0 ? 0.5 : 1 }}>
                    ↓ {exportingPdf ? "GENERATING..." : "EXPORT PDF"}
                  </button>
                  <button className="export-btn" onClick={handleExportXlsx} disabled={exportingXlsx || filteredDashboard.length === 0}
                    style={{ display: "flex", alignItems: "center", gap: 8, background: "#217346", border: "1px solid #1a5c38", borderRadius: 8, padding: "11px 18px", color: "white", cursor: filteredDashboard.length === 0 ? "not-allowed" : "pointer", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.08em", opacity: filteredDashboard.length === 0 ? 0.5 : 1 }}>
                    ↓ {exportingXlsx ? "GENERATING..." : "EXPORT XLSX"}
                  </button>
                  <button className="summarize" onClick={handleSummarize} disabled={summarizing || filteredDashboard.length === 0}
                    style={{ display: "flex", alignItems: "center", gap: 8, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "11px 18px", color: C.ink, cursor: filteredDashboard.length === 0 ? "not-allowed" : "pointer", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.08em", opacity: summarizing || filteredDashboard.length === 0 ? 0.5 : 1 }}>
                    <span style={{ color: C.primary }}>✦</span> {summarizing ? "ANALYZING..." : "AI SUMMARY"}
                  </button>
                </div>
                {/* ── Last Session Card ── */}
                {(() => {
                  const mySessions = (isDirector || isVP) ? proxyEntries : proxyEntries.filter(isMySession);
                  const last = [...mySessions].sort((a, b) => (b.created_at || b.date || "").localeCompare(a.created_at || a.date || ""))[0];
                  if (!last) return null;
                  const metrics = getMetrics(last.hospital);
                  const overall = pooledOverall([last], metrics);
                  const days = last.date ? Math.floor((new Date() - (() => { const [y,m,d] = last.date.split("-").map(Number); return new Date(y,m-1,d); })()) / 86400000) : null;
                  const daysLabel = days === null ? "" : days === 0 ? "today" : days === 1 ? "yesterday" : `${days}d ago`;
                  const metricRows = metrics.slice(0, 4).map(m => ({ label: m.label, val: pct(last[`${m.id}_num`], last[`${m.id}_den`]) }));
                  return (
                    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderLeft: `3px solid ${overall !== null ? pctColor(overall) : C.border}`, borderRadius: "0 12px 12px 0", padding: "16px 18px", marginBottom: 20 }}>
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 12 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 4 }}>LAST SESSION</div>
                          <div style={{ fontSize: 14, fontWeight: 500, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{last.hospital || "—"}</div>
                          <div style={{ fontSize: 11, color: C.inkLight, marginTop: 2 }}>
                            {last.location && `${last.location} · `}{last.date}{daysLabel && <span style={{ marginLeft: 6, color: days === 0 ? C.green : days <= 7 ? C.green : C.inkLight }}>{daysLabel}</span>}
                          </div>
                        </div>
                        <div style={{ textAlign: "right", flexShrink: 0, marginLeft: 16 }}>
                          <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 28, fontWeight: 700, color: overall !== null ? pctColor(overall) : C.inkFaint, lineHeight: 1 }}>{overall !== null ? `${overall}%` : "—"}</div>
                          <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color: C.inkLight, marginTop: 2 }}>OVERALL</div>
                        </div>
                      </div>
                      {/* Mini metric bars */}
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "5px 16px", marginBottom: 12 }}>
                        {metricRows.map(({ label, val }) => (
                          <div key={label}>
                            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 2 }}>
                              <span style={{ fontSize: 10, color: C.inkLight, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "75%" }}>{label}</span>
                              <span style={{ fontSize: 10, fontWeight: 500, color: val !== null ? pctColor(val) : C.inkFaint, flexShrink: 0 }}>{val !== null ? `${val}%` : "—"}</span>
                            </div>
                            <div style={{ height: 3, background: C.surfaceAlt, borderRadius: 2, overflow: "hidden" }}>
                              <div style={{ height: "100%", width: `${val ?? 0}%`, background: val !== null ? pctColor(val) : C.surfaceAlt, borderRadius: 2 }} />
                            </div>
                          </div>
                        ))}
                      </div>
                      {/* Footer */}
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingTop: 10, borderTop: `0.5px solid ${C.border}` }}>
                        <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight }}>
                          LOGGED BY {(last.logged_by || "").toUpperCase()}
                        </div>
                        <button onClick={() => setTab("history")} style={{ background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 6, padding: "3px 10px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, cursor: "pointer", letterSpacing: "0.05em" }}>
                          VIEW IN HISTORY →
                        </button>
                      </div>
                    </div>
                  );
                })()}
                {/* ── Getting Started Checklist ── */}
                {showChecklist && !isAdmin && !isDirector && !isVP && (() => {
                  const mySessions = entries.filter(e => isMySession(e) && e.hospital !== "Practice Hospital");
                  const hasLoggedSession = mySessions.length > 0;
                  const hasAddedHospital = mySessions.some(e => e.hospital);
                  const hasUsedPerBed = mySessions.some(e => e.bed_data && e.bed_data.length > 0);
                  const hasExported = !!localStorage.getItem("caretrack_exported");
                  const hasPWA = window.matchMedia("(display-mode: standalone)").matches || !!window.navigator.standalone;

                  const steps = [
                    { label: "Log your first session", sub: "Tap Log Audit and record a compliance visit", done: hasLoggedSession },
                    { label: "Add your first hospital", sub: "Type a hospital name on the Log Audit form", done: hasAddedHospital },
                    { label: "Try Per Bed mode", sub: "Switch to Per Bed on the Log form and enter room-by-room data", done: hasUsedPerBed },
                    { label: "Export a report", sub: "From Dashboard, tap PDF or PowerPoint to download", done: hasExported },
                    { label: "Install on your phone", sub: "Tap Share → Add to Home Screen in Safari for offline access", done: hasPWA },
                  ];
                  const doneCount = steps.filter(s => s.done).length;
                  const allDone = doneCount === steps.length;
                  const progress = Math.round((doneCount / steps.length) * 100);

                  return (
                    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "18px 20px", marginBottom: 20 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                        <div>
                          <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color: C.primary, letterSpacing: "0.1em", marginBottom: 3 }}>GETTING STARTED</div>
                          <div style={{ fontSize: 14, fontWeight: 500, color: C.ink }}>{allDone ? "You're all set!" : `${doneCount} of ${steps.length} complete`}</div>
                        </div>
                        <button onClick={() => { setShowChecklist(false); localStorage.setItem("caretrack_checklist_dismissed", "true"); }}
                          style={{ background: "none", border: "none", cursor: "pointer", fontSize: 16, color: C.inkLight, padding: "4px 8px" }}>✕</button>
                      </div>
                      <div style={{ height: 4, background: C.surfaceAlt, borderRadius: 2, overflow: "hidden", marginBottom: 14 }}>
                        <div style={{ height: "100%", width: `${progress}%`, background: allDone ? C.green : C.primary, borderRadius: 2, transition: "width 0.4s ease" }} />
                      </div>
                      <div style={{ display: "flex", flexDirection: "column" }}>
                        {steps.map((step, i) => (
                          <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "9px 0", borderBottom: i < steps.length - 1 ? `0.5px solid ${C.border}` : "none" }}>
                            <div style={{ width: 20, height: 20, borderRadius: "50%", border: `2px solid ${step.done ? C.green : C.border}`, background: step.done ? C.green : "none", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, marginTop: 1 }}>
                              {step.done && <span style={{ color: "white", fontSize: 11, lineHeight: 1 }}>✓</span>}
                            </div>
                            <div style={{ flex: 1 }}>
                              <div style={{ fontSize: 13, color: step.done ? C.inkLight : C.ink, textDecoration: step.done ? "line-through" : "none" }}>{step.label}</div>
                              {!step.done && <div style={{ fontSize: 11, color: C.inkLight, marginTop: 2 }}>{step.sub}</div>}
                            </div>
                          </div>
                        ))}
                      </div>
                      {allDone && (
                        <button onClick={() => { setShowChecklist(false); localStorage.setItem("caretrack_checklist_dismissed", "true"); }}
                          style={{ width: "100%", marginTop: 14, background: C.primary, border: "none", borderRadius: 8, padding: "11px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.08em" }}>
                          ALL DONE — DISMISS →
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* ── YTD Summary Card ── */}
                {(() => {
                  const now = new Date();
                  const jan1 = new Date(now.getFullYear(), 0, 1).toISOString().slice(0, 10);
                  const ytdEntries = filteredDashboard.filter(e => e.date >= jan1);
                  if (ytdEntries.length === 0) return null;
                  const ytdHospitals = new Set(ytdEntries.map(e => e.hospital).filter(Boolean)).size;
                  const ytdAvg = pooledOverall(ytdEntries, METRICS);
                  const ytdBeds = ytdEntries.reduce((sum, e) => {
                    if (e.bed_data && e.bed_data.length > 0) return sum + countedBeds(e.bed_data);
                    return sum + (parseInt(e.matt_applied_den) || 0);
                  }, 0);
                  return (
                    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "16px 20px", marginBottom: 20 }}>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 12 }}>YEAR TO DATE · {now.getFullYear()}</div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }} className="metric-grid">
                        {[
                          { label: "Sessions", value: ytdEntries.length, color: C.primary },
                          { label: "Hospitals", value: ytdHospitals, color: C.primary },
                          { label: "Pt Beds Audited", value: ytdBeds, color: C.primary },
                          { label: "Avg Compliance", value: ytdAvg !== null ? `${ytdAvg}%` : "—", color: ytdAvg !== null ? pctColor(ytdAvg) : C.inkFaint },
                        ].map(s => (
                          <div key={s.label} style={{ background: C.bg, borderRadius: 8, padding: "12px 14px" }}>
                            <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.06em", marginBottom: 6 }}>{s.label.toUpperCase()}</div>
                            <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 700, color: s.color }}>{s.value}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {METRIC_BUCKETS.map(bucket => {
                  const bucketMetrics = avgByMetric.filter(m => bucket.ids.includes(m.id) && !hiddenMetrics.includes(m.id));
                  if (bucketMetrics.length === 0) return null;
                  return (
                    <div key={bucket.label} style={{ marginBottom: 20 }}>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 8, paddingLeft: 2 }}>{bucket.label.toUpperCase()}</div>
                      <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(bucketMetrics.length, 4)}, 1fr)`, gap: 12 }} className="metric-grid">
                        {bucketMetrics.map(m => {
                    const diff = m.avg !== null && m.national !== null ? m.avg - m.national : null;
                    const showNational = hospitalFilter !== "All" && m.national !== null;
                    return (
                    <div key={m.id} style={{ background: C.surface, border: `1px solid ${m.avg !== null ? pctColor(m.avg) + "44" : C.border}`, borderLeft: `4px solid ${m.avg !== null ? pctColor(m.avg) : C.border}`, borderRadius: 10, padding: "16px 18px", position: "relative" }} className="metric-card-hover">
                      <button onClick={() => toggleHideMetric(m.id)} title="Hide this metric" style={{ position: "absolute", top: 8, right: 8, background: "none", border: "none", cursor: "pointer", fontSize: 10, color: C.inkFaint, opacity: 0, transition: "opacity 0.15s", padding: "2px 4px", borderRadius: 4, lineHeight: 1 }} className="hide-metric-btn">✕</button>
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 10 }}>
                        <div style={{ fontSize: 11, color: C.inkLight, lineHeight: 1.4, flex: 1, paddingRight: 8 }}>{m.label}</div>
                        <MetricIcon id={m.id} size={52} color={m.avg !== null ? pctColor(m.avg) : C.inkFaint} />
                      </div>
                      <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 28, fontWeight: 700, color: m.avg !== null ? pctColor(m.avg) : C.inkFaint }}>{m.avg !== null ? `${m.avg}%` : "—"}</div>
                      <div style={{ marginTop: 8, height: 4, background: C.surfaceAlt, borderRadius: 2, overflow: "hidden", position: "relative" }}>
                        <div style={{ height: "100%", width: `${m.avg ?? 0}%`, background: m.avg !== null ? pctColor(m.avg) : C.inkFaint, borderRadius: 2, transition: "width 0.6s ease" }} />
                        {showNational && <div style={{ position: "absolute", top: -2, left: `${m.national}%`, width: 2, height: 8, background: C.inkLight, borderRadius: 1, transform: "translateX(-50%)" }} />}
                      </div>
                      {showNational && (
                        <div style={{ marginTop: 8, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight }}>
                            Network avg: <span style={{ color: C.ink }}>{m.national}%</span>
                          </div>
                          {diff !== null && (
                            <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", fontWeight: 600, color: diff >= 0 ? C.green : C.red }}>
                              {diff >= 0 ? "▲" : "▼"} {Math.abs(diff)}%
                            </div>
                          )}
                        </div>
                      )}
                      {!showNational && m.national !== null && (
                        <div style={{ marginTop: 8, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkFaint }}>
                          Network avg: {m.national}%
                        </div>
                      )}
                    </div>
                  )})}
                      </div>
                    </div>
                  );
                })}
                {avgByMetric.some(m => m.national !== null) && (
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 8, margin: "-6px 0 20px", padding: "0 2px", fontSize: 11, color: C.inkLight, lineHeight: 1.5 }}>
                    <div style={{ width: 2, height: 10, background: C.inkLight, borderRadius: 1, marginTop: 4, flexShrink: 0 }} />
                    <div>{networkFootnote(networkStats)}</div>
                  </div>
                )}
                {/* Hidden metrics restore bar */}
                {hiddenMetrics.length > 0 && (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 20, padding: "8px 14px", background: C.surfaceAlt, borderRadius: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.06em" }}>HIDDEN:</span>
                    {hiddenMetrics.map(id => {
                      const m = METRICS.find(x => x.id === id);
                      return m ? (
                        <button key={id} onClick={() => toggleHideMetric(id)}
                          style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "3px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, cursor: "pointer", display: "flex", alignItems: "center", gap: 5 }}>
                          + {m.label}
                        </button>
                      ) : null;
                    })}
                    <button onClick={() => { setHiddenMetrics([]); localStorage.removeItem("caretrack_hidden_metrics"); }}
                      style={{ background: "none", border: "none", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer", marginLeft: "auto" }}>
                      RESTORE ALL
                    </button>
                  </div>
                )}
                {/* Month-over-month card */}
                {momData.hasData && (
                  <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px", marginBottom: 20 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 20, flexWrap: "wrap", gap: 12 }}>
                      <div>
                        <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 4 }}>{momData.isRange ? "PERIOD-OVER-PERIOD" : "MONTH-OVER-MONTH"}</div>
                        <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 20, fontWeight: 400 }}>
                          {momData.thisMonth} vs {momData.lastMonth}
                        </div>
                      </div>
                      {momData.delta !== null && (
                        <div style={{ textAlign: "right" }}>
                          <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 36, fontWeight: 700, color: momData.delta >= 0 ? C.green : C.red, lineHeight: 1 }}>
                            {momData.delta >= 0 ? "+" : ""}{momData.delta}%
                          </div>
                          <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, marginTop: 4 }}>overall change</div>
                        </div>
                      )}
                    </div>

                    {/* This month vs last month summary row */}
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 20 }} className="mom-grid">
                      {[
                        { label: momData.thisMonth, avg: momData.thisAvg, sessions: momData.thisSessions, isCurrent: true },
                        { label: momData.lastMonth, avg: momData.lastAvg, sessions: momData.lastSessions, isCurrent: false },
                      ].map(m => (
                        <div key={m.label} style={{ background: m.isCurrent ? C.primaryLight : C.bg, border: `1px solid ${m.isCurrent ? C.primary + "33" : C.border}`, borderRadius: 10, padding: "14px 18px" }}>
                          <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: m.isCurrent ? C.primary : C.inkLight, marginBottom: 6 }}>
                            {m.isCurrent ? "▶ " : ""}{m.label}
                          </div>
                          <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 28, fontWeight: 700, color: m.avg !== null ? pctColor(m.avg) : C.inkFaint }}>
                            {m.avg !== null ? `${m.avg}%` : "—"}
                          </div>
                          <div style={{ fontSize: 11, color: C.inkLight, marginTop: 4 }}>{m.sessions} session{m.sessions !== 1 ? "s" : ""}</div>
                        </div>
                      ))}
                    </div>

                    {/* Per-metric breakdown — card rows for mobile readability */}
                    <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.08em", marginBottom: 10 }}>BY METRIC</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {momData.metricDeltas.filter(m => m.this !== null || m.last !== null).map(m => (
                        <div key={m.id} style={{ background: C.bg, borderRadius: 8, padding: "10px 12px", borderLeft: `3px solid ${m.delta !== null ? (m.delta > 0 ? C.green : m.delta < 0 ? C.red : C.border) : C.border}` }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                            <div style={{ fontSize: 12, color: C.ink, fontWeight: 500 }}>{m.label}</div>
                            {m.delta !== null ? (
                              <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", fontWeight: 700, color: m.delta > 0 ? C.green : m.delta < 0 ? C.red : C.inkLight }}>
                                {m.delta > 0 ? "▲ +" : m.delta < 0 ? "▼ " : "– "}{m.delta !== 0 ? `${Math.abs(m.delta)}%` : "no change"}
                              </div>
                            ) : (
                              <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkFaint }}>new</div>
                            )}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight }}>{momData.lastMonth}: <span style={{ color: m.last !== null ? pctColor(m.last) : C.inkFaint }}>{m.last !== null ? `${m.last}%` : "—"}</span></div>
                            <div style={{ fontSize: 10, color: C.inkFaint }}>→</div>
                            <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: m.this !== null ? pctColor(m.this) : C.inkFaint, fontWeight: 600 }}>{momData.thisMonth}: <span>{m.this !== null ? `${m.this}%` : "—"}</span></div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px", marginBottom: 20 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 20, flexWrap: "wrap", gap: 12 }}>
                    <div>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 4 }}>COMPLIANCE TRENDS OVER TIME</div>
                      <div style={{ fontSize: 12, color: C.inkMid }}>Select metrics to display</div>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {METRICS.map((m, i) => { const active = selectedMetrics.includes(m.id); return (
                        <button key={m.id} className="metric-toggle" onClick={() => setSelectedMetrics(prev => { const next = active ? prev.filter(x => x !== m.id) : [...prev, m.id]; localStorage.setItem("caretrack_chart_metrics", JSON.stringify(next)); return next; })}
                          style={{ padding: "4px 10px", borderRadius: 20, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", cursor: "pointer", transition: "all 0.15s", border: `1px solid ${active ? LINE_COLORS[i] : C.border}`, background: active ? LINE_COLORS[i] + "22" : "none", color: active ? LINE_COLORS[i] : C.inkLight }}>
                          {m.label}
                        </button>
                      ); })}
                    </div>
                  </div>
                  {filteredDashboard.length === 0 ? (
                    <div style={{ padding: "40px 0", textAlign: "center", color: C.inkLight, fontSize: 13 }}>No sessions for this filter.</div>
                  ) : tab === "dashboard" ? (
                    <div className="chart-container">
                      <ResponsiveContainer width="100%" height={260}>
                        <LineChart data={chartDataWithNational} margin={{ top: 5, right: 20, bottom: 5, left: -15 }}>
                          <CartesianGrid stroke={C.border} strokeDasharray="3 3" vertical={false} />
                          <XAxis dataKey="date" tick={{ fill: C.inkLight, fontSize: 11, fontFamily: "IBM Plex Mono" }} axisLine={false} tickLine={false} />
                          <YAxis domain={[0, 100]} tick={{ fill: C.inkLight, fontSize: 11, fontFamily: "IBM Plex Mono" }} axisLine={false} tickLine={false} tickFormatter={v => `${v}%`} />
                          <Tooltip content={<CustomTooltip />} />
                          {METRICS.map((m, i) => selectedMetrics.includes(m.id) && <Line key={m.id} type="monotone" dataKey={m.label} stroke={LINE_COLORS[i]} strokeWidth={2} dot={{ fill: LINE_COLORS[i], r: 3 }} activeDot={{ r: 5 }} connectNulls />)}
                          {METRICS.map((m, i) => selectedMetrics.includes(m.id) && nationalAvgByMetric[m.label] !== null && (
                            <Line key={`${m.id}-national`} type="monotone" dataKey={`${m.label} (Network avg)`} stroke={LINE_COLORS[i]} strokeWidth={1.5} strokeDasharray="5 4" dot={false} activeDot={false} connectNulls legendType="none" />
                          ))}
                        </LineChart>
                      </ResponsiveContainer>
                      <div style={{ display: "flex", alignItems: "center", gap: 16, marginTop: 10, paddingLeft: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <svg width="24" height="10"><line x1="0" y1="5" x2="24" y2="5" stroke={C.inkLight} strokeWidth="2" /></svg>
                          <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight }}>Selected hospital</span>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <svg width="24" height="10"><line x1="0" y1="5" x2="24" y2="5" stroke={C.inkLight} strokeWidth="1.5" strokeDasharray="5 4" /></svg>
                          <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight }}>{NETWORK_LABEL}{networkStats?.hospitals ? ` (${networkStats.hospitals} hospitals)` : ""}</span>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
                {/* Action buttons removed from here — moved to top of dashboard */}
                {(summary || summarizing) && (
                  <div ref={summaryRef} style={{ background: C.surface, border: `1px solid ${C.border}`, borderLeft: `3px solid ${C.primary}`, borderRadius: "0 10px 10px 0", padding: "20px 24px" }}>
                    <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.primary, letterSpacing: "0.1em", marginBottom: 12 }}>✦ AI CLINICAL ANALYSIS</div>
                    {summarizing
                      ? <div style={{ display: "flex", gap: 5 }}>{[0,1,2].map(i => <div key={i} style={{ width: 6, height: 6, borderRadius: "50%", background: C.primary, animation: `pulse 1.2s ${i*0.2}s ease-in-out infinite` }} />)}<style>{`@keyframes pulse{0%,100%{opacity:.2}50%{opacity:1}}`}</style></div>
                      : <p style={{ fontSize: 14, lineHeight: 1.8, color: C.inkMid, whiteSpace: "pre-wrap" }}>{summary}</p>}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ── HISTORY ── */}
        {tab === "history" && (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 24, flexWrap: "wrap", gap: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <h1 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 26, fontWeight: 400 }}>Session History</h1>
                <button onClick={() => setShowUnitManager(true)} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, cursor: "pointer", letterSpacing: "0.05em" }}>MANAGE UNITS</button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-end" }}>
                {isClinical
                  ? <FilterBar value={historyHospitalFilter !== "All" ? historyHospitalFilter : (myProfile?.clinical_hospital || "")} onChange={() => {}} label="HOSPITAL" hospitals={[]} locked={true} />
                  : (hospitals.length > 0 && <FilterBar value={historyHospitalFilter} onChange={v => { setHistoryHospitalFilter(v); setHistoryUnitFilter("All"); setHistoryPage(20); }} label="HOSPITAL" hospitals={hospitals} />)
                }
                {historyHospitalFilter !== "All" && (() => {
                  const units = [...new Set(proxyEntries.filter(e => e.hospital === historyHospitalFilter && e.location).map(e => e.location))].sort();
                  if (units.length <= 1) return null;
                  return <FilterBar value={historyUnitFilter} onChange={v => { setHistoryUnitFilter(v); setHistoryPage(20); }} label="UNIT" hospitals={units} />;
                })()}
                {(isDirector || isVP) && regionRepNames.length > 0 && (
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.08em", whiteSpace: "nowrap" }}>REP</span>
                    <select value={repFilter} onChange={e => { setRepFilter(e.target.value); setHistoryPage(20); }}
                      style={{ background: repFilter !== "All" ? C.primary : C.surface, border: `1px solid ${repFilter !== "All" ? C.primary : C.border}`, borderRadius: 20, padding: "6px 14px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: repFilter !== "All" ? "white" : C.inkMid, cursor: "pointer", outline: "none", minHeight: 36 }}>
                      <option value="All">All Reps</option>
                      {regionRepNames.map(r => <option key={r} value={r}>{r}</option>)}
                    </select>
                    {repFilter !== "All" && (
                      <button onClick={() => setRepFilter("All")} style={{ background: "none", border: "none", cursor: "pointer", fontSize: 14, color: C.inkLight, padding: "0 4px" }}>✕</button>
                    )}
                  </div>
                )}
                <DateRangeFilter />
                <div style={{ position: "relative", width: "100%" }}>
                  <input
                    type="text"
                    value={historySearch}
                    onChange={e => { setHistorySearch(e.target.value); setHistoryPage(20); }}
                    placeholder="Search notes, hospital, unit..."
                    style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 32px 8px 12px", fontSize: 13, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif" }}
                    onFocus={e => e.target.style.borderColor = C.primary}
                    onBlur={e => e.target.style.borderColor = C.border}
                  />
                  {historySearch
                    ? <button onClick={() => setHistorySearch("")} style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", cursor: "pointer", color: C.inkLight, fontSize: 14, lineHeight: 1 }}>✕</button>
                    : <span style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", color: C.inkFaint, fontSize: 13, pointerEvents: "none" }}>⌕</span>
                  }
                </div>
              </div>
            </div>
            {loading ? (
              <div style={{ padding: "60px 0", textAlign: "center", color: C.inkLight, fontFamily: "'IBM Plex Mono', monospace", fontSize: 12 }}>Loading...</div>
            ) : filteredHistory.length === 0 ? (
              <div style={{ padding: "60px 0", textAlign: "center", color: C.inkLight, fontSize: 13 }}>No sessions found for this filter.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {[...filteredHistory].reverse().slice(0, historyPage).map(e => {
                  const isOfflinePending = e.id && String(e.id).startsWith("offline_");
                  const isEditing = editingId === e.id;
                  const ef = isEditing ? editForm : e;
                  const metrics = getMetrics(ef.hospital).map(m => ({ label: m.label, p: pct(ef[`${m.id}_num`], ef[`${m.id}_den`]), num: ef[`${m.id}_num`], den: ef[`${m.id}_den`] }));
                  const inpStyle = { background: C.bg, border: `1px solid ${C.primary}`, borderRadius: 6, padding: "4px 8px", fontSize: 13, color: C.ink, width: "100%", outline: "none" };
                  return (
                    <div key={e.id} style={{ background: C.surface, border: `1px solid ${isEditing ? C.primary : C.border}`, borderRadius: 12, padding: "18px 20px", transition: "border-color 0.2s" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 14 }} className="history-card-top">
                        <div style={{ flex: 1, marginRight: 16 }}>
                          {isEditing ? (
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
                              <div>
                                <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em" }}>DATE</label>
                                <input type="date" value={ef.date || ""} onChange={ev => setEditForm(f => ({ ...f, date: ev.target.value }))} style={inpStyle} />
                              </div>
                              <div>
                                <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em" }}>HOSPITAL</label>
                                <input type="text" value={ef.hospital || ""} onChange={ev => setEditForm(f => ({ ...f, hospital: ev.target.value }))} style={inpStyle} />
                              </div>
                              <div>
                                <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em" }}>LOCATION</label>
                                <input type="text" value={ef.location || ""} onChange={ev => setEditForm(f => ({ ...f, location: ev.target.value }))} style={inpStyle} />
                              </div>
                              <div>
                                <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em" }}>PROTOCOL</label>
                                <input type="text" value={ef.protocol_for_use || ""} onChange={ev => setEditForm(f => ({ ...f, protocol_for_use: ev.target.value }))} style={inpStyle} />
                              </div>
                              <div style={{ gridColumn: "span 2" }}>
                                <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em" }}>NOTES</label>
                                <input type="text" value={ef.notes || ""} onChange={ev => setEditForm(f => ({ ...f, notes: ev.target.value }))} style={inpStyle} />
                              </div>
                            </div>
                          ) : (
                            <>
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 16, fontWeight: 700 }}>{e.date}</div>
                            {isOfflinePending && <span style={{ background: "#fdf6e8", border: `1px solid ${C.amber}44`, borderRadius: 10, padding: "1px 8px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.amber, letterSpacing: "0.05em" }}>PENDING SYNC</span>}
                          </div>
                              {e.created_at && (
                                <div style={{ display: "inline-flex", alignItems: "center", gap: 5, marginTop: 5, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 6, padding: "3px 10px" }}>
                                  <span style={{ fontSize: 9, color: C.inkLight }}>🕐</span>
                                  <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkMid, letterSpacing: "0.03em" }}>
                                    {new Date(e.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                                    {" · "}
                                    {new Date(e.created_at).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}
                                  </span>
                                </div>
                              )}
                              {e.hospital && <div style={{ fontSize: 13, color: C.primary, marginTop: 4, fontWeight: 500 }}>{e.hospital}</div>}
                              {e.location && <div style={{ fontSize: 12, color: C.inkMid, marginTop: 2 }}>{e.location}</div>}
                              {e.protocol_for_use && <div style={{ fontSize: 12, color: C.inkMid, marginTop: 4, fontStyle: "italic" }}>Protocol: {e.protocol_for_use}</div>}
                              {e.logged_by && (
                                <div style={{ display: "inline-flex", alignItems: "center", gap: 5, marginTop: 6, background: C.primaryLight, border: `1px solid ${C.primary}22`, borderRadius: 20, padding: "2px 10px" }}>
                                  <div style={{ width: 14, height: 14, borderRadius: "50%", background: C.primary, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 8, color: "white", fontWeight: 700 }}>{e.logged_by.charAt(0).toUpperCase()}</div>
                                  <span style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.primary }}>{e.logged_by}</span>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8 }}>
                          {!isEditing && e.notes && (() => {
                            const isLong = e.notes.length > 120;
                            const isExpanded = expandedNotes.has(e.id);
                            return (
                              <div style={{ maxWidth: 280, textAlign: "right" }}>
                                <div style={{ fontSize: 12, color: C.inkMid, lineHeight: 1.5, fontStyle: "italic" }} className="history-notes">
                                  {isLong && !isExpanded ? e.notes.slice(0, 120) + "…" : e.notes}
                                </div>
                                {isLong && (
                                  <button onClick={() => setExpandedNotes(prev => { const next = new Set(prev); isExpanded ? next.delete(e.id) : next.add(e.id); return next; })}
                                    style={{ background: "none", border: "none", cursor: "pointer", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, padding: "2px 0", letterSpacing: "0.04em" }}>
                                    {isExpanded ? "SHOW LESS ▲" : "SHOW MORE ▼"}
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                          <div style={{ display: "flex", gap: 6 }} className="history-actions">
                            {isEditing ? (
                              <>
                                <button onClick={saveEdit} disabled={editSaving}
                                  style={{ background: C.primary, border: "none", borderRadius: 6, padding: "5px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.05em" }}>
                                  {editSaving ? "SAVING..." : "SAVE"}
                                </button>
                                <button onClick={cancelEdit}
                                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer" }}>
                                  CANCEL
                                </button>
                              </>
                            ) : (
                              <>
                                <button onClick={() => startEdit(e)}
                                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, cursor: "pointer", letterSpacing: "0.05em" }}>
                                  EDIT
                                </button>
                                <button onClick={() => setPrintSession(e)}
                                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, cursor: "pointer", letterSpacing: "0.05em" }}>
                                  PRINT
                                </button>
                                {!isOfflinePending && (
                                  e.deletion_requested
                                    ? <span style={{ display: "inline-flex", alignItems: "center", gap: 4, background: C.redLight, border: `1px solid ${C.red}44`, borderRadius: 6, padding: "5px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.red, letterSpacing: "0.04em" }}>⏳ DELETION PENDING</span>
                                    : <button onClick={() => { setDeletionRequestModal({ session: e }); setDeletionRequestReason(""); }}
                                        style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.red, cursor: "pointer", letterSpacing: "0.05em" }}>
                                        REQUEST DELETION
                                      </button>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      {isEditing ? (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 8 }} className="history-metric-grid history-metric-grid-edit">
                          {getMetrics(e.hospital).map(m => (
                            <div key={m.id} style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 10px" }}>
                              <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, marginBottom: 4, lineHeight: 1.3 }}>{m.label}</div>
                              <input type="number" min="0" placeholder="num" value={editForm[`${m.id}_num`] ?? ""} onChange={ev => setEditForm(f => ({ ...f, [`${m.id}_num`]: ev.target.value }))}
                                style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 4, padding: "3px 6px", fontSize: 12, color: C.ink, marginBottom: 4, outline: "none" }} />
                              <input type="number" min="0" placeholder="den" value={editForm[`${m.id}_den`] ?? ""} onChange={ev => setEditForm(f => ({ ...f, [`${m.id}_den`]: ev.target.value }))}
                                style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 4, padding: "3px 6px", fontSize: 12, color: C.ink, outline: "none" }} />
                              <div style={{ fontSize: 11, fontWeight: 700, color: pctColor(pct(editForm[`${m.id}_num`], editForm[`${m.id}_den`])), textAlign: "center", marginTop: 4 }}>
                                {pct(editForm[`${m.id}_num`], editForm[`${m.id}_den`]) !== null ? `${pct(editForm[`${m.id}_num`], editForm[`${m.id}_den`])}%` : "—"}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 8 }} className="history-metric-grid">
                          {metrics.map(m => (
                            <div key={m.label} style={{ background: pctBg(m.p), border: `1px solid ${m.p !== null ? pctColor(m.p) + "33" : C.border}`, borderRadius: 8, padding: "8px 10px", textAlign: "center" }}>
                              <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, marginBottom: 4, lineHeight: 1.3 }}>{m.label}</div>
                              <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 18, fontWeight: 700, color: m.p !== null ? pctColor(m.p) : C.inkFaint }}>{m.p !== null ? `${m.p}%` : "—"}</div>
                              <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, marginTop: 2 }}>{m.num}/{m.den}</div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Photo section — edit mode upload + view mode thumbnails */}
                      {isEditing && (
                        <div style={{ marginTop: 14, paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
                          <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 8 }}>PHOTOS ({((e.photos || []).length + editPhotos.length)}/3)</div>
                          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                            {(e.photos || []).map((url, i) => (
                              <div key={i} style={{ position: "relative" }}>
                                <img src={url} alt="" style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8, border: `1px solid ${C.border}` }} />
                              </div>
                            ))}
                            {editPhotos.map((f, i) => (
                              <div key={`new-${i}`} style={{ position: "relative" }}>
                                <img src={URL.createObjectURL(f)} alt="" style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8, border: `2px solid ${C.primary}` }} />
                                <button onClick={() => setEditPhotos(prev => prev.filter((_, j) => j !== i))}
                                  style={{ position: "absolute", top: -6, right: -6, width: 18, height: 18, borderRadius: "50%", background: C.red, border: "none", color: "white", fontSize: 10, cursor: "pointer" }}>✕</button>
                              </div>
                            ))}
                            {((e.photos || []).length + editPhotos.length) < 3 && (
                              <label style={{ width: 72, height: 72, border: `2px dashed ${C.border}`, borderRadius: 8, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", cursor: "pointer", color: C.inkLight, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", gap: 4 }}>
                                <span style={{ fontSize: 20 }}>+</span>
                                <span>PHOTO</span>
                                <input type="file" accept="image/*" style={{ display: "none" }} onChange={ev => { const f = ev.target.files[0]; if (f) setEditPhotos(prev => [...prev, f]); ev.target.value = ""; }} />
                              </label>
                            )}
                          </div>
                        </div>
                      )}

                      {/* View mode: inline thumbnails */}
                      {!isEditing && e.photos && e.photos.length > 0 && (
                        <div style={{ marginTop: 12 }}>
                          <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>
                            PHOTOS · {e.photos.length}
                          </div>
                          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            {e.photos.map((url, i) => (
                              <div key={i} onClick={() => setExpandedPhotos(url)}
                                style={{ position: "relative", width: 72, height: 72, borderRadius: 8, overflow: "hidden", border: `1px solid ${C.border}`, cursor: "pointer", flexShrink: 0 }}>
                                <img src={url} alt={`Photo ${i + 1}`}
                                  style={{ width: "100%", height: "100%", objectFit: "cover", transition: "transform 0.15s" }}
                                  onMouseEnter={el => el.target.style.transform = "scale(1.06)"}
                                  onMouseLeave={el => el.target.style.transform = "scale(1)"} />
                                {e.photos.length > 1 && i === e.photos.length - 1 && (
                                  <div style={{ position: "absolute", inset: 0, background: "rgba(42,38,36,0.45)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                                    <span style={{ color: "white", fontSize: 13, fontWeight: 600, fontFamily: "'IBM Plex Mono', monospace" }}>+{e.photos.length}</span>
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                {filteredHistory.length > historyPage && (
                  <button
                    onClick={() => { setHistoryPage(p => p + 20); haptic("light"); }}
                    style={{ width: "100%", padding: "14px", background: "none", border: `1px solid ${C.border}`, borderRadius: 10, fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, cursor: "pointer", letterSpacing: "0.06em" }}>
                    LOAD MORE ({filteredHistory.length - historyPage} remaining)
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── ADMIN ── */}
        {tab === "performers" && (
          <div>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 28, flexWrap: "wrap", gap: 12 }}>
              <div>
                <h1 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 26, fontWeight: 400, marginBottom: 4 }}>Performers</h1>
                <p style={{ color: C.inkMid, fontSize: 13 }}>Ranked by overall average compliance across all metrics.</p>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                {[["all","ALL"],["month","MTH"],["90d","90D"]].map(([val, label]) => (
                  <button key={val} onClick={() => setPerfPeriod(val)}
                    style={{ background: perfPeriod === val ? C.primary : "none", border: `1px solid ${perfPeriod === val ? C.primary : C.border}`, borderRadius: 6, padding: "6px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: perfPeriod === val ? "white" : C.inkLight, cursor: "pointer", letterSpacing: "0.05em" }}>
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* ── RANKINGS VIEW ── */}
            {(() => {
              const now = new Date();
              const filterByPerfPeriod = (entries) => {
                if (perfPeriod === "all") return entries;
                return entries.filter(e => {
                  if (!e.date) return false;
                  const [y, m, d] = e.date.split("-").map(Number);
                  if (perfPeriod === "month") return m - 1 === now.getMonth() && y === now.getFullYear();
                  if (perfPeriod === "90d") { const cutoff = new Date(now); cutoff.setDate(cutoff.getDate() - 90); return new Date(y, m-1, d) >= cutoff; }
                  return true;
                });
              };
              // Build hospital rankings — use proxyEntries so director sees all region reps
              const perfEntries = filterByPerfPeriod(((isDirector || isVP) ? [...entries, ...regionEntries].filter((e, i, arr) => arr.findIndex(x => x.id === e.id) === i) : isKAM ? kamEntries : entries)
                .filter(e => (isDirector || isVP) && repFilter !== "All" ? e.logged_by === repFilter : true));              const hospitalMap = {};
              perfEntries.forEach(e => {
                if (!e.hospital || isTrialHospital(e.hospital)) return;
                if (!hospitalMap[e.hospital]) hospitalMap[e.hospital] = [];
                hospitalMap[e.hospital].push(e);
              });
              const hospitalRankings = Object.entries(hospitalMap).map(([hospital, sessions]) => {
                const avg = pooledOverall(sessions, METRICS);
                // Trend: compare last 3 sessions vs previous 3
                const sorted = [...sessions].sort((a, b) => (a.created_at || a.date) > (b.created_at || b.date) ? 1 : -1);
                const recent = sorted.slice(-3);
                const previous = sorted.slice(-6, -3);
                const recentAvg = recent.length ? pooledOverall(recent, METRICS) : null;
                const prevAvg = previous.length ? pooledOverall(previous, METRICS) : null;
                const trend = (recentAvg !== null && prevAvg !== null) ? recentAvg - prevAvg : null;
                return { name: hospital, avg, sessions: sessions.length, trend };
              }).filter(h => h.avg !== null).sort((a, b) => b.avg - a.avg);

              // Build location rankings
              const locationMap = {};
              perfEntries.forEach(e => {
                if (!e.location) return;
                const key = e.hospital ? `${e.location} · ${e.hospital}` : e.location;
                if (!locationMap[key]) locationMap[key] = [];
                locationMap[key].push(e);
              });
              const locationRankings = Object.entries(locationMap).map(([location, sessions]) => {
                const avg = pooledOverall(sessions, METRICS);
                const sorted = [...sessions].sort((a, b) => (a.created_at || a.date) > (b.created_at || b.date) ? 1 : -1);
                const recent = sorted.slice(-3);
                const previous = sorted.slice(-6, -3);
                const recentVals = METRICS.flatMap(m => recent.map(e => pct(e[`${m.id}_num`], e[`${m.id}_den`])).filter(v => v !== null));
                const prevVals = METRICS.flatMap(m => previous.map(e => pct(e[`${m.id}_num`], e[`${m.id}_den`])).filter(v => v !== null));
                const recentAvg = recentVals.length ? Math.round(recentVals.reduce((a,b) => a+b,0) / recentVals.length) : null;
                const prevAvg = prevVals.length ? Math.round(prevVals.reduce((a,b) => a+b,0) / prevVals.length) : null;
                const trend = (recentAvg !== null && prevAvg !== null) ? recentAvg - prevAvg : null;
                return { name: location, avg, sessions: sessions.length, trend };
              }).filter(l => l.avg !== null).sort((a, b) => b.avg - a.avg);

              const RankingTable = ({ title, icon, rankings }) => {
                if (rankings.length === 0) return (
                  <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: 24 }}>
                    <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 8 }}>{icon} {title}</div>
                    <div style={{ fontSize: 13, color: C.inkLight }}>No data yet — log sessions with {title.toLowerCase()} to see rankings.</div>
                  </div>
                );
                const top = rankings.slice(0, 3);
                const bottom = rankings.length > 3 ? rankings.slice(-3).reverse() : [];
                const medals = ["🥇", "🥈", "🥉"];

                const Row = ({ item, rank, showMedal }) => {
                  const trendColor = item.trend === null ? C.inkFaint : item.trend > 0 ? C.green : item.trend < 0 ? C.red : C.inkLight;
                  const trendIcon = item.trend === null ? "" : item.trend > 0 ? "▲" : item.trend < 0 ? "▼" : "–";
                  return (
                    <div style={{ background: C.bg, borderRadius: 8, marginBottom: 6, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 7 }}>
                      {/* Top row: medal + name + score */}
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <div style={{ fontSize: 18, width: 28, textAlign: "center", flexShrink: 0 }}>{showMedal ? medals[rank] : <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, color: C.inkFaint }}>#{rankings.length - rank}</span>}</div>
                        <div style={{ flex: 1, fontSize: 13, fontWeight: 500, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{item.name}</div>
                        <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 20, fontWeight: 700, color: pctColor(item.avg), flexShrink: 0 }}>{item.avg}%</div>
                      </div>
                      {/* Bottom row: sessions + trend + bar */}
                      <div style={{ display: "flex", alignItems: "center", gap: 8, paddingLeft: 38 }}>
                        <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, flexShrink: 0 }}>{item.sessions} session{item.sessions !== 1 ? "s" : ""}</div>
                        {item.trend !== null && (
                          <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: trendColor, fontWeight: 600, flexShrink: 0 }}>
                            {trendIcon} {Math.abs(item.trend)}%
                          </div>
                        )}
                        <div style={{ flex: 1, height: 5, background: C.surfaceAlt, borderRadius: 3, overflow: "hidden" }}>
                          <div style={{ height: "100%", width: `${item.avg}%`, background: pctColor(item.avg), borderRadius: 3, transition: "width 0.6s ease" }} />
                        </div>
                      </div>
                    </div>
                  );
                };

                return (
                  <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: 24 }}>
                    <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 16 }}>{icon} {title} · {rankings.length} TOTAL</div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                      <div>
                        <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.green, letterSpacing: "0.08em", marginBottom: 10 }}>TOP PERFORMERS</div>
                        {top.map((item, i) => <Row key={item.name} item={item} rank={i} showMedal={true} />)}
                      </div>
                      {bottom.length > 0 && (
                        <div>
                          <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.red, letterSpacing: "0.08em", marginBottom: 10 }}>NEEDS ATTENTION</div>
                          {bottom.map((item, i) => <Row key={item.name} item={item} rank={i} showMedal={false} />)}
                        </div>
                      )}
                    </div>
                    {rankings.length > 1 && (
                      <div style={{ marginTop: 16, paddingTop: 16, borderTop: `1px solid ${C.border}`, display: "flex", alignItems: "center", gap: 16 }}>
                        <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight }}>SPREAD</div>
                        <div style={{ flex: 1, height: 6, background: C.surfaceAlt, borderRadius: 3, position: "relative" }}>
                          <div style={{ position: "absolute", left: `${rankings[rankings.length-1].avg}%`, right: `${100 - rankings[0].avg}%`, top: 0, height: "100%", background: `linear-gradient(90deg, ${C.red}, ${C.green})`, borderRadius: 3 }} />
                        </div>
                        <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight }}>
                          <span style={{ color: C.red }}>{rankings[rankings.length-1].avg}%</span>
                          <span style={{ margin: "0 6px" }}>→</span>
                          <span style={{ color: C.green }}>{rankings[0].avg}%</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              };

              return (
                <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>

                  {/* Territory Overview card */}
                  {hospitalRankings.length > 0 && (
                    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: 20 }}>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 16 }}>🗺  TERRITORY OVERVIEW</div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 20 }}>
                        {[
                          { label: "Hospitals", value: hospitalRankings.length, color: C.primary },
                          { label: "Total Sessions", value: entries.length, color: C.primary },
                          { label: "Territory Avg", value: (() => { const all = hospitalRankings.map(h => h.avg); return all.length ? Math.round(all.reduce((a,b) => a+b,0)/all.length) : null; })(), suffix: "%", color: (() => { const all = hospitalRankings.map(h => h.avg); const avg = all.length ? Math.round(all.reduce((a,b)=>a+b,0)/all.length) : null; return pctColor(avg); })() },
                          { label: "On Target", value: hospitalRankings.filter(h => h.avg >= 90).length, suffix: ` of ${hospitalRankings.length}`, color: C.green },
                        ].map(({ label, value, suffix = "", color }) => (
                          <div key={label} style={{ background: C.bg, borderRadius: 8, padding: "12px 14px", textAlign: "center" }}>
                            <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, marginBottom: 6, letterSpacing: "0.06em" }}>{label.toUpperCase()}</div>
                            <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 700, color }}>{value !== null ? `${value}${suffix}` : "—"}</div>
                          </div>
                        ))}
                      </div>
                      {/* Hospital rows — compact card style */}
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {hospitalRankings.map((h, i) => (
                          <div key={h.name} onClick={() => { setHospitalFilter(h.name); setUnitFilters([]); setTab("dashboard"); }}
                            style={{ background: C.bg, borderRadius: 8, padding: "12px 14px", cursor: "pointer", display: "flex", flexDirection: "column", gap: 8 }}>
                            {/* Top row: rank + name + score */}
                            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                              <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkFaint, flexShrink: 0, width: 22 }}>#{i+1}</div>
                              <div style={{ flex: 1, fontSize: 13, fontWeight: 600, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.name}</div>
                              <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 20, fontWeight: 700, color: pctColor(h.avg), flexShrink: 0 }}>{h.avg}%</div>
                            </div>
                            {/* Bottom row: sessions + trend + bar */}
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, flexShrink: 0 }}>{h.sessions} session{h.sessions !== 1 ? "s" : ""}</div>
                              {h.trend !== null && (
                                <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: h.trend > 0 ? C.green : h.trend < 0 ? C.red : C.inkLight, fontWeight: 600, flexShrink: 0 }}>
                                  {h.trend > 0 ? "▲" : h.trend < 0 ? "▼" : "–"} {Math.abs(h.trend)}%
                                </div>
                              )}
                              <div style={{ flex: 1, height: 5, background: C.surfaceAlt, borderRadius: 3, overflow: "hidden" }}>
                                <div style={{ height: "100%", width: `${h.avg}%`, background: pctColor(h.avg), borderRadius: 3 }} />
                              </div>
                              <div style={{ fontSize: 10, color: C.inkFaint, flexShrink: 0 }}>→</div>
                            </div>
                          </div>
                        ))}
                      </div>
                      <div style={{ marginTop: 12, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkFaint }}>Tap any hospital to open its dashboard</div>
                    </div>
                  )}

                  {/* Legend */}
                  <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 16px", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, flexShrink: 0 }}>TREND:</span>
                    <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.green }}>▲ Improving</span>
                    <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.red }}>▼ Declining</span>
                    <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkFaint }}>– Insufficient data</span>
                  </div>
                  <RankingTable title="HOSPITALS" icon="🏥" rankings={hospitalRankings} />
                  <RankingTable title="LOCATIONS / UNITS" icon="📍" rankings={locationRankings} />
                </div>
              );
            })()}
          </div>
        )}

        {/* ── PLANNER ── */}
        {tab === "planner" && (() => {
          const perfEntries = ((isDirector || isVP) ? [...entries, ...regionEntries].filter((e, i, arr) => arr.findIndex(x => x.id === e.id) === i) : isKAM ? kamEntries : entries)
            .filter(e => (isDirector || isVP) && repFilter !== "All" ? e.logged_by === repFilter : true);
          // KAM sees all sessions at their accounts; reps see only their own; directors/VPs see all region
          const relevantEntries = (isDirector || isVP) || isKAM ? perfEntries : perfEntries.filter(isMySession);
          const today = new Date();

          const hospitalData = hospitals.filter(h => !isTrialHospital(h)).map(hospital => {
            const sessions = relevantEntries.filter(e => e.hospital === hospital && e.date);
            const sorted = [...sessions].sort((a, b) => b.date.localeCompare(a.date));
            const lastSession = sorted[0];
            const days = lastSession ? Math.floor((today - (() => { const [y,m,d] = lastSession.date.split("-").map(Number); return new Date(y,m-1,d); })()) / 86400000) : null;
            const avgCompliance = (() => {
              return pooledOverall(sessions, METRICS);
            })();
            return { hospital, days, lastDate: lastSession?.date || null, avgCompliance, sessionCount: sessions.length };
          }).sort((a, b) => {
            if (a.days === null) return -1;
            if (b.days === null) return 1;
            return b.days - a.days;
          });

          const statusOf = (days) => {
            if (days === null) return { label: "NEVER VISITED", color: C.red, bg: C.redLight };
            if (days > 30) return { label: "OVERDUE", color: C.red, bg: C.redLight };
            if (days >= 20) return { label: "DUE SOON", color: C.amber, bg: C.amberLight };
            return { label: "ON TRACK", color: C.green, bg: C.greenLight };
          };

          const overdue = hospitalData.filter(h => h.days === null || h.days > 30);
          const dueSoon = hospitalData.filter(h => h.days !== null && h.days >= 20 && h.days <= 30);
          const onTrack = hospitalData.filter(h => h.days !== null && h.days < 20);

          const PlannerCard = ({ h }) => {
            const status = statusOf(h.days);
            return (
              <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "16px 18px", display: "flex", alignItems: "center", gap: 16 }}>
                <div style={{ width: 4, alignSelf: "stretch", borderRadius: 2, background: status.color, flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 500, fontSize: 14, color: C.ink, marginBottom: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.hospital}</div>
                  <div style={{ fontSize: 11, color: C.inkLight }}>
                    {h.lastDate
                      ? `Last visit ${new Date(h.lastDate).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · ${h.sessionCount} session${h.sessionCount !== 1 ? "s" : ""}`
                      : "No sessions logged yet"}
                  </div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 5, flexShrink: 0 }}>
                  <div style={{ background: status.bg, color: status.color, border: `1px solid ${status.color}33`, borderRadius: 6, padding: "2px 8px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.06em" }}>{status.label}</div>
                  <div style={{ fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", color: status.color, fontWeight: 600 }}>
                    {h.days === null ? "—" : h.days === 0 ? "today" : h.days === 1 ? "yesterday" : `${h.days}d ago`}
                  </div>
                  {h.avgCompliance !== null && <div style={{ fontSize: 10, color: pctColor(h.avgCompliance), fontFamily: "'IBM Plex Mono', monospace" }}>{h.avgCompliance}% avg</div>}
                </div>
                <button onClick={() => { setForm(f => ({ ...f, hospital: h.hospital })); setTab("log"); haptic("light"); }}
                  style={{ background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 8, padding: "8px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, cursor: "pointer", letterSpacing: "0.05em", flexShrink: 0 }}>
                  LOG →
                </button>
              </div>
            );
          };

          return (
            <div>
              <div style={{ marginBottom: 24 }}>
                <h1 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 26, fontWeight: 400, marginBottom: 4 }}>Visit Planner</h1>
                <p style={{ color: C.inkMid, fontSize: 13 }}>Hospitals sorted by days since last visit. Tap LOG → to start a session.</p>
              </div>

              {/* Summary strip */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10, marginBottom: 28 }}>
                {[
                  { label: "Overdue", value: overdue.length, color: C.red, bg: C.redLight },
                  { label: "Due Soon", value: dueSoon.length, color: C.amber, bg: C.amberLight },
                  { label: "On Track", value: onTrack.length, color: C.green, bg: C.greenLight },
                ].map(({ label, value, color, bg }) => (
                  <div key={label} style={{ background: bg, border: `1px solid ${color}33`, borderRadius: 10, padding: "12px 14px", textAlign: "center" }}>
                    <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 28, fontWeight: 700, color, lineHeight: 1 }}>{value}</div>
                    <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color, letterSpacing: "0.1em", marginTop: 4 }}>{label.toUpperCase()}</div>
                  </div>
                ))}
              </div>

              {overdue.length > 0 && (
                <div style={{ marginBottom: 24 }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.red, letterSpacing: "0.1em", marginBottom: 10 }}>OVERDUE · {overdue.length}</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>{overdue.map(h => <PlannerCard key={h.hospital} h={h} />)}</div>
                </div>
              )}
              {dueSoon.length > 0 && (
                <div style={{ marginBottom: 24 }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.amber, letterSpacing: "0.1em", marginBottom: 10 }}>DUE SOON · {dueSoon.length}</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>{dueSoon.map(h => <PlannerCard key={h.hospital} h={h} />)}</div>
                </div>
              )}
              {onTrack.length > 0 && (
                <div style={{ marginBottom: 24 }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.green, letterSpacing: "0.1em", marginBottom: 10 }}>ON TRACK · {onTrack.length}</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>{onTrack.map(h => <PlannerCard key={h.hospital} h={h} />)}</div>
                </div>
              )}
              {hospitalData.length === 0 && (
                <div style={{ padding: "60px 0", textAlign: "center", color: C.inkLight, fontSize: 13 }}>No hospitals logged yet.</div>
              )}
            </div>
          );
        })()}

        {tab === "region" && (isDirector || isVP || isAdmin) && (
          <div>
            {/* Header */}
            <div style={{ marginBottom: 24 }}>
              <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.primary, letterSpacing: "0.12em", marginBottom: 4 }}>{(isVP || isAdmin) ? "ALL REGIONS" : "MY REGION"}</div>
              <h1 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 26, fontWeight: 400, marginBottom: 4 }}>{(isVP || isAdmin) ? "All Regions" : (myRegion || "Region")}</h1>
              <p style={{ color: C.inkMid, fontSize: 13 }}>{(() => {
                const list = isAdmin
                  ? userProfiles.filter(p => !ADMIN_EMAILS.includes(p.email) && p.role !== 'vp' && p.role !== 'director' && p.role !== 'clinical')
                  : regionReps;
                const n = new Set(list.map(p => normPerson(p.full_name || p.email)).filter(Boolean)).size;
                return `${n} rep${n !== 1 ? "s" : ""}`;
              })()} · {(isAdmin ? allEntriesFull : regionEntries).length} sessions logged</p>
            </div>

            {regionLoading && !isAdmin ? (
              <div style={{ fontSize: 13, color: C.inkLight, padding: "40px 0", textAlign: "center" }}>Loading region data...</div>
            ) : (() => {
              const tabReps = isAdmin
                ? userProfiles.filter(p => !ADMIN_EMAILS.includes(p.email) && p.role !== 'vp' && p.role !== 'director' && p.role !== 'clinical' && p.is_active !== false)
                : regionReps;
              const tabEntries = isAdmin ? allEntriesFull : regionEntries;
              if (tabReps.length === 0) return (
                <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: 32, textAlign: "center" }}>
                  <div style={{ fontSize: 32, marginBottom: 12 }}>🗺️</div>
                  <div style={{ fontSize: 15, fontWeight: 500, color: C.ink, marginBottom: 8 }}>No reps found</div>
                  <div style={{ fontSize: 13, color: C.inkMid }}>No reps have been assigned yet.</div>
                </div>
              );
              return (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>

                {/* ── Rep Session Comparison Chart ── */}
                {tabEntries.length > 0 && (() => {
                  const now = new Date();
                  const chartMode = repChartMode;
                  const setChartMode = setRepChartMode;
                  const chartPeriod = repChartPeriod;
                  const setChartPeriod = setRepChartPeriod;

                  const filterByPeriod = (sessions) => {
                    if (chartPeriod === "month") {
                      const m = now.getMonth(), y = now.getFullYear();
                      return sessions.filter(e => { if (!e.date) return false; const [ey, em] = e.date.split("-").map(Number); return em - 1 === m && ey === y; });
                    }
                    if (chartPeriod === "90d") {
                      return sessions.filter(e => { if (!e.date) return false; const [ey, em, ed] = e.date.split("-").map(Number); return (now - new Date(ey, em-1, ed)) / 86400000 <= 90; });
                    }
                    return sessions;
                  };

                  const bedsAudited = (sessions) => sessions.reduce((sum, e) => {
                    if (e.bed_data && e.bed_data.length > 0) return sum + countedBeds(e.bed_data);
                    return sum + (parseInt(e.matt_applied_den) || 0);
                  }, 0);

                  // Collapse duplicate user_profiles rows into one entry per person.
                  // Session matching is case-insensitive, so two profile rows differing
                  // only in case would each claim the SAME sessions and double-count.
                  const repMap = new Map();
                  tabReps.forEach(rep => {
                    const name = rep.full_name || rep.email;
                    const key = normPerson(name);
                    if (!key) return;
                    if (!repMap.has(key)) repMap.set(key, name);
                  });

                  let chartData = [...repMap.entries()].map(([key, name]) => {
                    const repSessions = filterByPeriod(tabEntries.filter(e => normPerson(e.logged_by) === key));
                    const parts = name.trim().split(" ").filter(Boolean);
                    const shortName = parts.length >= 2 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0] || name;
                    return { key, name: shortName, fullName: name, sessions: repSessions.length, beds: bedsAudited(repSessions) };
                  });

                  // Two different people can share a "First L." short name — show the
                  // full name for any that collide so the chart stays readable.
                  const shortCounts = {};
                  chartData.forEach(d => { shortCounts[d.name] = (shortCounts[d.name] || 0) + 1; });
                  chartData = chartData
                    .map(d => (shortCounts[d.name] > 1 ? { ...d, name: d.fullName } : d))
                    .sort((a, b) => b[chartMode] - a[chartMode]);

                  const maxVal = Math.max(...chartData.map(d => d[chartMode]), 1);

                  return (
                    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: 24 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16, flexWrap: "wrap", gap: 10 }}>
                        <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em" }}>REP COMPARISON</div>
                        <div style={{ display: "flex", gap: 6 }}>
                          {[["sessions","SESSIONS"],["beds","PT BEDS"]].map(([val, label]) => (
                            <button key={val} onClick={() => setChartMode(val)}
                              style={{ background: chartMode === val ? C.primary : "none", border: `1px solid ${chartMode === val ? C.primary : C.border}`, borderRadius: 6, padding: "4px 10px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: chartMode === val ? "white" : C.inkLight, cursor: "pointer", letterSpacing: "0.05em" }}>
                              {label}
                            </button>
                          ))}
                          <div style={{ width: 1, background: C.border, margin: "0 2px" }} />
                          {[["all","ALL"],["month","MTH"],["90d","90D"]].map(([val, label]) => (
                            <button key={val} onClick={() => setChartPeriod(val)}
                              style={{ background: chartPeriod === val ? C.primaryLight : "none", border: `1px solid ${chartPeriod === val ? C.primary : C.border}`, borderRadius: 6, padding: "4px 10px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: chartPeriod === val ? C.primary : C.inkLight, cursor: "pointer", letterSpacing: "0.05em" }}>
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Bar chart */}
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {chartData.map((d, i) => {
                          const val = d[chartMode];
                          const barPct = maxVal > 0 ? (val / maxVal) * 100 : 0;
                          return (
                            <div key={d.key} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                              <div style={{ width: 112, fontSize: 11, color: C.inkLight, textAlign: "right", flexShrink: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={d.fullName}>{d.name}</div>
                              <div style={{ flex: 1, height: 28, background: C.bg, borderRadius: 4, overflow: "hidden", position: "relative" }}>
                                <div style={{ height: "100%", width: `${barPct}%`, background: C.primary, borderRadius: 4, transition: "width 0.5s ease", minWidth: val > 0 ? 4 : 0 }} />
                              </div>
                              <div style={{ width: 32, fontSize: 11, fontWeight: 500, color: C.ink, fontFamily: "'IBM Plex Mono', monospace", textAlign: "right", flexShrink: 0 }}>
                                {val > 0 ? val : "—"}
                              </div>
                              {i === 0 && <div style={{ width: 16, fontSize: 12 }}>🥇</div>}
                              {i === 1 && <div style={{ width: 16, fontSize: 12 }}>🥈</div>}
                              {i === 2 && <div style={{ width: 16, fontSize: 12 }}>🥉</div>}
                              {i > 2 && <div style={{ width: 16 }} />}
                            </div>
                          );
                        })}
                      </div>
                      {chartData.every(d => d[chartMode] === 0) && (
                        <div style={{ textAlign: "center", padding: "20px 0", fontSize: 13, color: C.inkLight }}>No data for this period.</div>
                      )}
                    </div>
                  );
                })()}

                {/* ── Regional Aggregated Metrics ── */}
                {tabEntries.length > 0 && (() => {
                  const regionAvgByMetric = METRICS.map(m => {
                    const avg = pooledRate(tabEntries, m.id);
                    return { ...m, avg };
                  });
                  return (
                    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: 24 }}>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 16 }}>REGIONAL COMPLIANCE — ALL REPS</div>
                      {METRIC_BUCKETS.map(bucket => {
                        const bucketMetrics = regionAvgByMetric.filter(m => bucket.ids.includes(m.id));
                        if (bucketMetrics.length === 0) return null;
                        return (
                          <div key={bucket.label} style={{ marginBottom: 20 }}>
                            <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 8 }}>{bucket.label.toUpperCase()}</div>
                            <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(bucketMetrics.length, 4)}, 1fr)`, gap: 10 }} className="metric-grid">
                              {bucketMetrics.map(m => {
                                const natAvg = pooledRate(allEntries, m.id);
                                return (
                                <div key={m.id} style={{ background: m.avg !== null ? (m.avg >= 90 ? C.greenLight : m.avg >= 70 ? C.amberLight : C.redLight) : C.bg, border: `1px solid ${m.avg !== null ? pctColor(m.avg) + "44" : C.border}`, borderRadius: 10, padding: "14px 16px" }}>
                                  <div style={{ fontSize: 11, color: C.inkLight, lineHeight: 1.4, marginBottom: 8 }}>{m.label}</div>
                                  <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 26, fontWeight: 700, color: m.avg !== null ? pctColor(m.avg) : C.inkFaint }}>{m.avg !== null ? `${m.avg}%` : "—"}</div>
                                  <div style={{ marginTop: 6, height: 4, background: C.surfaceAlt, borderRadius: 2, overflow: "hidden" }}>
                                    <div style={{ height: "100%", width: `${m.avg ?? 0}%`, background: m.avg !== null ? pctColor(m.avg) : C.inkFaint, borderRadius: 2, transition: "width 0.6s ease" }} />
                                  </div>
                                  {natAvg !== null && (
                                    <div style={{ marginTop: 6, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkFaint }}>
                                      Network avg: {natAvg}%
                                      {m.avg !== null && <span style={{ marginLeft: 6, fontWeight: 600, color: m.avg >= natAvg ? C.green : C.red }}>{m.avg >= natAvg ? "▲" : "▼"}{Math.abs(m.avg - natAvg)}%</span>}
                                    </div>
                                  )}
                                </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}

                {/* ── Hospital Rankings across region ── */}
                {tabEntries.length > 0 && (() => {
                  const hospMap = {};
                  tabEntries.forEach(e => {
                    if (!e.hospital) return;
                    if (!hospMap[e.hospital]) hospMap[e.hospital] = [];
                    hospMap[e.hospital].push(e);
                  });
                  const rankings = Object.entries(hospMap).map(([hosp, sess]) => {
                    const avg = pooledOverall(sess, METRICS);
                    return { name: hosp, avg, sessions: sess.length };
                  }).filter(h => h.avg !== null).sort((a, b) => b.avg - a.avg);
                  if (rankings.length === 0) return null;
                  return (
                    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: 24 }}>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 16 }}>HOSPITAL RANKINGS — REGION</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {rankings.map((h, i) => (
                          <div key={h.name} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderBottom: i < rankings.length - 1 ? `1px solid ${C.border}` : "none" }}>
                            <div style={{ width: 24, fontFamily: "'IBM Plex Mono', monospace", fontSize: 11, color: C.inkFaint, flexShrink: 0 }}>#{i + 1}</div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 13, fontWeight: 500, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.name}</div>
                              <div style={{ fontSize: 10, color: C.inkLight, marginTop: 1 }}>{h.sessions} session{h.sessions !== 1 ? "s" : ""}</div>
                            </div>
                            <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 20, fontWeight: 700, color: pctColor(h.avg), flexShrink: 0 }}>{h.avg}%</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

              </div>
              );
            })()}
          </div>
        )}

        {tab === "admin" && isAdmin && (
          <div>
            <div style={{ marginBottom: 24, display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}>
              <div>
                <h1 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 26, fontWeight: 400, marginBottom: 4 }}>Admin Dashboard</h1>
                <p style={{ color: C.inkMid, fontSize: 13 }}>Full visibility across all users, sessions, and hospitals.</p>
              </div>
            </div>

            {/* Admin sub-nav */}
            <div style={{ display: "flex", borderBottom: `1px solid ${C.border}`, marginBottom: 24, gap: 0, overflowX: "auto", WebkitOverflowScrolling: "touch" }}>
              {[["sessions","ALL SESSIONS"],["deletions","DELETION REQUESTS"],["users","USER MANAGEMENT"],["invites","CLINICAL INVITES"],["hospitals","HOSPITALS"],["auto_reports","AUTO REPORTS"],["audit","AUDIT LOG"]].map(([id, label]) => {
                const pendingCount = id === "deletions" ? allEntriesFull.filter(e => e.deletion_requested).length : id === "users" ? userProfiles.filter(p => p.pending_approval).length : 0;
                return (
                  <button key={id} onClick={() => setAdminSection(id)}
                    style={{ padding: "8px 16px", background: "none", border: "none", cursor: "pointer", fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, letterSpacing: "0.06em", color: adminSection === id ? C.primary : C.inkLight, borderBottom: adminSection === id ? `2px solid ${C.primary}` : "2px solid transparent", transition: "all 0.15s", whiteSpace: "nowrap", flexShrink: 0, display: "flex", alignItems: "center", gap: 6 }}>
                    {label}
                    {pendingCount > 0 && <span style={{ background: C.red, color: "white", borderRadius: 10, padding: "1px 7px", fontSize: 9, fontWeight: 700 }}>{pendingCount}</span>}
                  </button>
                );
              })}
            </div>

            {/* Stats row - always visible */}
            {(() => {
              const now = new Date();
              const todayStr = now.toISOString().slice(0, 10);
              const thisMonth = now.getMonth();
              const thisYear = now.getFullYear();
              const todaySessions = allEntriesFull.filter(e => e.date === todayStr).length;
              const monthSessions = allEntriesFull.filter(e => {
                if (!e.date) return false;
                const [y, m] = e.date.split("-").map(Number);
                return m - 1 === thisMonth && y === thisYear;
              }).length;
              const orgAvg = (() => {
                const vals = METRICS.flatMap(m => allEntriesFull.map(e => pct(e[`${m.id}_num`], e[`${m.id}_den`])).filter(v => v !== null));
                return vals.length ? Math.round(vals.reduce((a,b)=>a+b,0)/vals.length) : null;
              })();
              const activeReps = userProfiles.filter(u => u.is_active !== false && !ADMIN_EMAILS.includes(u.email)).length;
              const monthName = now.toLocaleString("en-US", { month: "long" });

              return (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, marginBottom: 16 }} className="admin-stats-grid">
                    {[
                      { label: "Sessions Today", value: todaySessions, sub: todayStr, color: todaySessions > 0 ? C.green : C.inkLight },
                      { label: `${monthName} Sessions`, value: monthSessions, sub: `${allEntriesFull.length} all time`, color: C.primary },
                      { label: "Active Users", value: activeReps, sub: `${userProfiles.length} total registered`, color: C.primary },
                      { label: "Org Avg Compliance", value: orgAvg !== null ? `${orgAvg}%` : "—", sub: "across all sessions", color: orgAvg !== null ? pctColor(orgAvg) : C.inkLight },
                    ].map(s => (
                      <div key={s.label} style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "16px 18px" }}>
                        <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 8 }}>{s.label.toUpperCase()}</div>
                        <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 28, fontWeight: 700, color: s.color, lineHeight: 1 }}>{s.value}</div>
                        <div style={{ fontSize: 10, color: C.inkFaint, marginTop: 6 }}>{s.sub}</div>
                      </div>
                    ))}
                  </div>

                  {/* Bulk export row */}
                  <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "16px 20px", marginBottom: 24, display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                    <div>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.08em", marginBottom: 4 }}>BULK EXPORT</div>
                      <div style={{ fontSize: 12, color: C.inkMid }}>Export all sessions to Excel for reporting to HoverTech leadership</div>
                    </div>
                    <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                      {[
                        { label: "ALL TIME", filter: null },
                        { label: `${monthName.toUpperCase()} ONLY`, filter: "month" },
                        { label: "LAST 90 DAYS", filter: "90d" },
                      ].map(({ label, filter }) => (
                        <button key={label} onClick={() => {
                          const filtered = filter === "month"
                            ? allEntriesFull.filter(e => { if (!e.date) return false; const [y, m] = e.date.split("-").map(Number); return m - 1 === thisMonth && y === thisYear; })
                            : filter === "90d"
                              ? allEntriesFull.filter(e => { if (!e.date) return false; const [y, m, d] = e.date.split("-").map(Number); return (now - new Date(y, m-1, d)) / 86400000 <= 90; })
                              : allEntriesFull;

                          const XLSX = window.XLSX || (typeof require !== "undefined" ? require("xlsx") : null);
                          import("xlsx").then(XLSX => {
                            const rows = filtered.map(e => ({
                              Date: e.date || "",
                              Hospital: e.hospital || "",
                              "Location / Unit": e.location || "",
                              "Protocol for Use": e.protocol_for_use || "",
                              "Logged By": e.logged_by || "",
                              "Created At": e.created_at ? new Date(e.created_at).toLocaleString() : "",
                              "Turning & Repo Num": e.turning_criteria_num ?? "",
                              "Turning & Repo Den": e.turning_criteria_den ?? "",
                              "Matt Applied Num": e.matt_applied_num ?? "",
                              "Matt Applied Den": e.matt_applied_den ?? "",
                              "Matt Properly Num": e.matt_proper_num ?? "",
                              "Matt Properly Den": e.matt_proper_den ?? "",
                              "Wedges In Room Num": e.wedges_in_room_num ?? "",
                              "Wedges In Room Den": e.wedges_in_room_den ?? "",
                              "Wedges Applied Num": e.wedges_applied_num ?? "",
                              "Wedges Applied Den": e.wedges_applied_den ?? "",
                              "Wedge Offload Num": e.wedge_offload_num ?? "",
                              "Wedge Offload Den": e.wedge_offload_den ?? "",
                              "Air Supply Num": e.air_supply_num ?? "",
                              "Air Supply Den": e.air_supply_den ?? "",
                              "Notes": e.notes || "",
                            }));
                            const ws = XLSX.utils.json_to_sheet(rows);
                            const wb = XLSX.utils.book_new();
                            XLSX.utils.book_append_sheet(wb, ws, "Sessions");
                            const dateStr = now.toISOString().slice(0, 10);
                            XLSX.writeFile(wb, `CareTrack_BulkExport_${label.replace(/\s/g,"_")}_${dateStr}.xlsx`);
                          }).catch(() => alert("Export failed. Please try again."));
                        }}
                        style={{ background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 8, padding: "8px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, cursor: "pointer", letterSpacing: "0.05em" }}>
                          ↓ {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              );
            })()}

            {/* ── SESSIONS SECTION ── */}
            {adminSection === "sessions" && (
              <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, flexWrap: "wrap", gap: 10 }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em" }}>ALL SESSIONS ({allEntriesFull.length})</div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {[...allEntriesFull].reverse().map(e => {
                    const overallVals = METRICS.map(m => pct(e[`${m.id}_num`], e[`${m.id}_den`])).filter(v => v !== null);
                    const overall = overallVals.length ? Math.round(overallVals.reduce((a,b)=>a+b,0)/overallVals.length) : null;
                    return (
                      <div key={e.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 14px", background: C.bg, borderRadius: 8 }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 13, fontWeight: 500, color: C.ink }}>{e.date} {e.hospital && <span style={{ color: C.primary }}>· {e.hospital}</span>}</div>
                          <div style={{ fontSize: 11, color: C.inkLight, marginTop: 2 }}>
                            {e.location && `${e.location} · `}
                            {formatTimestamp(e.created_at)}
                            {e.logged_by && <span style={{ marginLeft: 6, background: C.primaryLight, color: C.primary, borderRadius: 10, padding: "1px 8px", fontSize: 10 }}>{e.logged_by}</span>}
                          </div>
                        </div>
                        <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 20, fontWeight: 700, color: overall !== null ? pctColor(overall) : C.inkFaint }}>{overall !== null ? `${overall}%` : "—"}</div>
                        <button onClick={() => handleDelete(e.id)}
                          style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 10px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.red, cursor: "pointer" }}
                          onMouseEnter={el => { el.target.style.background = C.redLight; el.target.style.borderColor = C.red; }}
                          onMouseLeave={el => { el.target.style.background = "none"; el.target.style.borderColor = C.border; }}>
                          DELETE
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* ── DELETION REQUESTS SECTION ── */}
            {adminSection === "deletions" && (() => {
              const pending = [...allEntriesFull].filter(e => e.deletion_requested).reverse();
              return (
                <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 16 }}>DELETION REQUESTS ({pending.length})</div>
                  {pending.length === 0 ? (
                    <div style={{ textAlign: "center", padding: "40px 0", color: C.inkLight, fontSize: 13 }}>No pending deletion requests.</div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      {pending.map(e => {
                        const overallVals = METRICS.map(m => pct(e[`${m.id}_num`], e[`${m.id}_den`])).filter(v => v !== null);
                        const overall = overallVals.length ? Math.round(overallVals.reduce((a,b)=>a+b,0)/overallVals.length) : null;
                        return (
                          <div key={e.id} style={{ background: C.redLight, border: `1px solid ${C.red}33`, borderRadius: 10, padding: "14px 16px" }}>
                            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                              <div style={{ flex: 1 }}>
                                <div style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>{e.date}{e.hospital ? <span style={{ color: C.primary }}> · {e.hospital}</span> : ""}</div>
                                <div style={{ fontSize: 11, color: C.inkMid, marginTop: 2 }}>{e.location && `${e.location} · `}{formatTimestamp(e.created_at)}</div>
                                {e.logged_by && <div style={{ marginTop: 6, display: "inline-flex", alignItems: "center", gap: 5, background: C.primaryLight, border: `1px solid ${C.primary}22`, borderRadius: 20, padding: "2px 10px" }}><span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary }}>{e.logged_by}</span></div>}
                                {e.deletion_reason && <div style={{ marginTop: 8, fontSize: 12, color: C.inkMid, background: "white", border: `1px solid ${C.border}`, borderRadius: 6, padding: "6px 10px", fontStyle: "italic" }}>"{e.deletion_reason}"</div>}
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                                <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 20, fontWeight: 700, color: overall !== null ? pctColor(overall) : C.inkFaint, marginRight: 4 }}>{overall !== null ? `${overall}%` : "—"}</div>
                                <button onClick={() => handleDenyDeletion(e.id)}
                                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, cursor: "pointer", letterSpacing: "0.04em" }}>DENY</button>
                                <button onClick={() => { if (window.confirm(`Permanently delete this session from ${e.hospital} on ${e.date}?`)) handleApproveDeletion(e.id); }}
                                  style={{ background: C.red, border: "none", borderRadius: 6, padding: "5px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.04em" }}>APPROVE & DELETE</button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* ── USER MANAGEMENT SECTION ── */}
            {adminSection === "users" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>

                {/* Pending Approval Queue */}
                {(() => {
                  const pending = userProfiles.filter(p => p.pending_approval === true);
                  if (pending.length === 0) return null;
                  return (
                    <div style={{ background: C.surface, border: `2px solid ${C.amber}44`, borderRadius: 12, padding: "24px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
                        <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.amber, letterSpacing: "0.1em" }}>PENDING APPROVAL · {pending.length}</div>
                        <div style={{ background: C.amber, color: "white", borderRadius: 10, padding: "1px 8px", fontSize: 9, fontWeight: 700 }}>{pending.length}</div>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        {pending.map(p => (
                          <div key={p.id} style={{ background: C.amberLight, border: `1px solid ${C.amber}33`, borderRadius: 10, padding: "14px 16px", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
                            <div>
                              <div style={{ fontSize: 14, fontWeight: 500, color: C.ink }}>{p.full_name || "—"}</div>
                              <div style={{ fontSize: 12, color: C.inkLight, marginTop: 2 }}>{p.email}</div>
                              <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                                <span style={{ background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 6, padding: "2px 8px", fontSize: 10, color: C.primary, fontFamily: "'IBM Plex Mono', monospace" }}>{(p.role || "rep").toUpperCase()}</span>
                                {p.region && <span style={{ background: C.surfaceAlt, border: `1px solid ${C.border}`, borderRadius: 6, padding: "2px 8px", fontSize: 10, color: C.inkLight, fontFamily: "'IBM Plex Mono', monospace" }}>{p.region}</span>}
                              </div>
                            </div>
                            <div style={{ display: "flex", gap: 8 }}>
                              <button onClick={async () => {
                                await supabase.from("user_profiles").update({ is_active: true, pending_approval: false }).eq("id", p.id);
                                setUserProfiles(prev => prev.map(u => u.id === p.id ? { ...u, is_active: true, pending_approval: false } : u));
                                await logAudit("USER_APPROVED", { email: p.email, name: p.full_name });
                                // Send approval email
                                try {
                                  await fetch("https://okswecmkqegydbxsczjc.supabase.co/functions/v1/notify-admin-signup", {
                                    method: "POST",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({ action: "approve", name: p.full_name, email: p.email }),
                                  });
                                } catch (_) {}
                              }}
                                style={{ background: C.green, border: "none", borderRadius: 8, padding: "8px 16px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.05em" }}>
                                ✓ APPROVE
                              </button>
                              <button onClick={async () => {
                                if (!window.confirm(`Reject and delete account for ${p.full_name || p.email}?`)) return;
                                await supabase.from("user_profiles").delete().eq("id", p.id);
                                await supabase.auth.admin?.deleteUser(p.id);
                                setUserProfiles(prev => prev.filter(u => u.id !== p.id));
                                await logAudit("USER_REJECTED", { email: p.email, name: p.full_name });
                                try {
                                  await fetch("https://okswecmkqegydbxsczjc.supabase.co/functions/v1/notify-admin-signup", {
                                    method: "POST",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({ action: "reject", name: p.full_name, email: p.email }),
                                  });
                                } catch (_) {}
                              }}
                                style={{ background: "none", border: `1px solid ${C.red}`, borderRadius: 8, padding: "8px 16px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.red, cursor: "pointer", letterSpacing: "0.05em" }}>
                                ✕ REJECT
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Invite User card */}
                <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 4 }}>INVITE USER</div>
                  <p style={{ fontSize: 13, color: C.inkMid, marginBottom: 20, lineHeight: 1.6 }}>Send a branded invitation email. The user will be prompted to set their password on first login.</p>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 12 }}>
                    <div>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>FULL NAME</label>
                      <input value={inviteName} onChange={e => setInviteName(e.target.value)} placeholder="Jane Smith"
                        style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 12px", fontSize: 13, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif" }}
                        onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} />
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>EMAIL ADDRESS</label>
                      <input type="email" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} placeholder="jane@hospital.com"
                        style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 12px", fontSize: 13, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif" }}
                        onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} />
                    </div>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
                    <div>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>ROLE</label>
                      <select value={inviteRole} onChange={e => setInviteRole(e.target.value)}
                        style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 12px", fontSize: 13, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif", cursor: "pointer" }}>
                        <option value="rep">Rep</option>
                        <option value="kam">KAM</option>
                        <option value="director">Director</option>
                        <option value="vp">VP</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>REGION <span style={{ color: C.inkFaint }}>(optional)</span></label>
                      <input value={inviteRegion} onChange={e => setInviteRegion(e.target.value)} placeholder="e.g. Northeast"
                        style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 12px", fontSize: 13, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif" }}
                        onFocus={e => e.target.style.borderColor = C.primary} onBlur={e => e.target.style.borderColor = C.border} />
                    </div>
                  </div>
                  {inviteResult && (
                    <div style={{ background: inviteResult.ok ? C.greenLight : C.redLight, border: `1px solid ${inviteResult.ok ? C.green : C.red}44`, borderRadius: 8, padding: "10px 14px", fontSize: 13, color: inviteResult.ok ? C.green : C.red, marginBottom: 16 }}>
                      {inviteResult.ok ? "✓" : "⚠"} {inviteResult.message}
                    </div>
                  )}
                  <button disabled={inviting || !inviteEmail.trim() || !inviteName.trim()}
                    onClick={async () => {
                      if (!inviteEmail.trim() || !inviteName.trim()) return;
                      setInviting(true); setInviteResult(null);
                      try {
                        // Use Supabase Edge Function to call auth.admin.inviteUserByEmail with service role
                        const { data: { session } } = await supabase.auth.getSession();
                        const res = await fetch(`${process.env.REACT_APP_SUPABASE_URL}/functions/v1/invite-user`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${session.access_token}` },
                          body: JSON.stringify({ email: inviteEmail.trim(), full_name: inviteName.trim(), role: inviteRole, region: inviteRegion.trim() }),
                        });
                        const json = await res.json();
                        if (!res.ok) throw new Error(json.error || "Invitation failed");
                        setInviteResult({ ok: true, message: `Invitation sent to ${inviteEmail.trim()}` });
                        await logAudit("USER_INVITED", { email: inviteEmail.trim(), name: inviteName.trim() }, inviteEmail.trim());
                        const { data: freshAudit } = await supabase.from("audit_log").select("*").order("created_at", { ascending: false }).limit(200);
                        if (freshAudit) setAuditLog(freshAudit);
                        setInviteEmail(""); setInviteName(""); setInviteRole("rep"); setInviteRegion("");
                      } catch (err) {
                        setInviteResult({ ok: false, message: err.message });
                      }
                      setInviting(false);
                    }}
                    style={{ background: inviting || !inviteEmail.trim() || !inviteName.trim() ? C.surfaceAlt : C.primary, border: "none", borderRadius: 8, padding: "10px 24px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: inviting || !inviteEmail.trim() || !inviteName.trim() ? C.inkLight : "white", cursor: inviting || !inviteEmail.trim() || !inviteName.trim() ? "not-allowed" : "pointer", letterSpacing: "0.08em" }}>
                    {inviting ? "SENDING..." : "SEND INVITATION →"}
                  </button>
                </div>
                {/* Org Health Summary */}
                {(() => {
                  const now = new Date();
                  const activeUsers = userProfiles.filter(u => u.is_active !== false && !ADMIN_EMAILS.includes(u.email) && !u.pending_approval);
                  const thirtyDaysAgo = new Date(now - 30 * 86400000).toISOString();
                  const sixtyDaysAgo = new Date(now - 60 * 86400000).toISOString();
                  const recentlyActive = activeUsers.filter(u => u.last_login && u.last_login > thirtyDaysAgo).length;
                  const atRisk = activeUsers.filter(u => !u.last_login || u.last_login < sixtyDaysAgo).length;
                  const onboarded = activeUsers.filter(u => allEntriesFull.some(e => e.logged_by === u.full_name || e.logged_by === u.email)).length;
                  const thisMonth = now.getMonth(), thisYear = now.getFullYear();
                  const coverageGaps = [...new Set(allEntriesFull.map(e => e.hospital).filter(Boolean))].filter(h => {
                    const recent = allEntriesFull.filter(e => e.hospital === h && e.date);
                    const lastDate = recent.sort((a,b) => b.date.localeCompare(a.date))[0]?.date;
                    if (!lastDate) return true;
                    const [y, m, d] = lastDate.split("-").map(Number);
                    return (now - new Date(y, m-1, d)) / 86400000 > 45;
                  }).length;

                  return (
                    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "20px 24px" }}>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 14 }}>ORG HEALTH</div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }} className="admin-stats-grid">
                        {[
                          { label: "Active last 30d", value: recentlyActive, total: activeUsers.length, color: recentlyActive === activeUsers.length ? C.green : C.amber },
                          { label: "At risk (60d+)", value: atRisk, total: activeUsers.length, color: atRisk === 0 ? C.green : C.red },
                          { label: "Onboarded", value: onboarded, total: activeUsers.length, color: onboarded === activeUsers.length ? C.green : C.amber },
                          { label: "Coverage gaps", value: coverageGaps, total: null, color: coverageGaps === 0 ? C.green : C.amber },
                        ].map(s => (
                          <div key={s.label} style={{ background: C.bg, borderRadius: 8, padding: "12px 14px" }}>
                            <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.06em", marginBottom: 6 }}>{s.label.toUpperCase()}</div>
                            <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 700, color: s.color }}>
                              {s.value}{s.total !== null ? <span style={{ fontSize: 13, color: C.inkLight, fontWeight: 400 }}>/{s.total}</span> : ""}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Per-user breakdown */}
                <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
                    <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em" }}>
                      ALL USERS
                      {userSearch.trim() && (() => {
                        const q = userSearch.trim().toLowerCase();
                        const matches = userProfiles.filter(p =>
                          (p.full_name || "").toLowerCase().includes(q) ||
                          (p.email || "").toLowerCase().includes(q) ||
                          (p.region || "").toLowerCase().includes(q) ||
                          (p.role || "").toLowerCase().includes(q)
                        ).length;
                        return <span style={{ color: C.inkMid, marginLeft: 8 }}>· {matches} of {userProfiles.length}</span>;
                      })()}
                    </div>
                    <div style={{ position: "relative", minWidth: 240 }}>
                      <input
                        type="text"
                        placeholder="Search name, email, region, role..."
                        value={userSearch}
                        onChange={e => setUserSearch(e.target.value)}
                        style={{ width: "100%", padding: "7px 28px 7px 12px", border: `1px solid ${C.border}`, borderRadius: 6, fontSize: 12, background: C.bg, color: C.ink, outline: "none", fontFamily: "inherit" }}
                        onFocus={e => e.target.style.borderColor = C.primary}
                        onBlur={e => e.target.style.borderColor = C.border}
                      />
                      {userSearch && (
                        <button onClick={() => setUserSearch("")} title="Clear"
                          style={{ position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: C.inkLight, cursor: "pointer", fontSize: 14, padding: "0 6px", lineHeight: 1 }}>×</button>
                      )}
                    </div>
                  </div>
                  {(() => {
                    // Group definitions in display order: Rep > KAM > Clinical > Director > VP > Admin.
                    // Admins are detected by email (ADMIN_EMAILS), others by role field.
                    // The final UNCATEGORIZED group catches anyone with no role assigned or a role
                    // outside the recognized list — surfaces data-quality issues for admins to fix.
                    const KNOWN_ROLES = new Set(["rep", "kam", "clinical", "director", "vp"]);
                    const GROUPS = [
                      { key: "rep",          label: "SALES REPS",     match: (p) => !ADMIN_EMAILS.includes(p.email) && p.role === "rep" },
                      { key: "kam",          label: "KAMs",           match: (p) => !ADMIN_EMAILS.includes(p.email) && p.role === "kam" },
                      { key: "clinical",     label: "CLINICAL USERS", match: (p) => !ADMIN_EMAILS.includes(p.email) && p.role === "clinical" },
                      { key: "director",     label: "DIRECTORS",      match: (p) => !ADMIN_EMAILS.includes(p.email) && p.role === "director" },
                      { key: "vp",           label: "VPs",            match: (p) => !ADMIN_EMAILS.includes(p.email) && p.role === "vp" },
                      { key: "admin",        label: "ADMINS",         match: (p) => ADMIN_EMAILS.includes(p.email) },
                      { key: "uncategorized", label: "UNCATEGORIZED · NEEDS ROLE", match: (p) => !ADMIN_EMAILS.includes(p.email) && !KNOWN_ROLES.has(p.role) },
                    ];
                    const matchesSearch = (profile) => {
                      const q = userSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (profile.full_name || "").toLowerCase().includes(q)
                          || (profile.email || "").toLowerCase().includes(q)
                          || (profile.region || "").toLowerCase().includes(q)
                          || (profile.role || "").toLowerCase().includes(q);
                    };
                    // First pass: assign each profile to the first matching group so it appears once.
                    const grouped = Object.fromEntries(GROUPS.map(g => [g.key, []]));
                    userProfiles.filter(matchesSearch).forEach(p => {
                      const g = GROUPS.find(g => g.match(p));
                      if (g) grouped[g.key].push(p);
                    });
                    return GROUPS.map(g => {
                      const groupProfiles = grouped[g.key];
                      if (groupProfiles.length === 0) return null;
                      const isUncat = g.key === "uncategorized";
                      return (
                        <div key={g.key} style={{ marginBottom: 18, ...(isUncat ? { background: C.amberLight + "55", border: `1px solid ${C.amber}33`, borderRadius: 8, padding: "12px 14px" } : {}) }}>
                          <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color: isUncat ? C.amber : C.inkLight, letterSpacing: "0.1em", marginBottom: 10, paddingBottom: 6, borderBottom: `1px solid ${isUncat ? C.amber + "33" : C.border}`, fontWeight: isUncat ? 700 : 400 }}>
                            {g.label} <span style={{ color: isUncat ? C.amber : C.inkFaint, opacity: isUncat ? 0.8 : 1 }}>· {groupProfiles.length}</span>
                          </div>
                          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                            {groupProfiles.map(profile => {
                      const userSessions = allEntriesFull.filter(e => e.logged_by === profile.full_name || e.logged_by === profile.email);
                      const overallVals = METRICS.flatMap(m => userSessions.map(e => pct(e[`${m.id}_num`], e[`${m.id}_den`])).filter(v => v !== null));
                      const overall = overallVals.length ? Math.round(overallVals.reduce((a,b)=>a+b,0)/overallVals.length) : null;
                      const lastSession = userSessions[userSessions.length - 1];
                      const isActive = profile.is_active !== false;
                      const isAdminUser = ADMIN_EMAILS.includes(profile.email);
                      const now = new Date();

                      // Last login
                      const lastLogin = profile.last_login ? new Date(profile.last_login) : null;
                      const daysSinceLogin = lastLogin ? Math.floor((now - lastLogin) / 86400000) : null;
                      const lastLoginLabel = daysSinceLogin === null ? "Never logged in" : daysSinceLogin === 0 ? "Today" : daysSinceLogin === 1 ? "Yesterday" : `${daysSinceLogin}d ago`;
                      const loginColor = daysSinceLogin === null ? C.red : daysSinceLogin <= 7 ? C.green : daysSinceLogin <= 30 ? C.amber : C.red;

                      // Session frequency score
                      const now30 = new Date(now - 30 * 86400000).toISOString().slice(0,10);
                      const sessionsThisMonth = userSessions.filter(e => e.date >= now30).length;
                      const freqColor = sessionsThisMonth >= 4 ? C.green : sessionsThisMonth >= 1 ? C.amber : C.red;
                      const freqLabel = sessionsThisMonth >= 4 ? "Active" : sessionsThisMonth >= 1 ? "Slowing" : "Inactive";

                      // Account age
                      const createdAt = profile.created_at ? new Date(profile.created_at) : null;
                      const accountAgeDays = createdAt ? Math.floor((now - createdAt) / 86400000) : null;
                      const accountAgeLabel = accountAgeDays === null ? "" : accountAgeDays < 7 ? "New user" : accountAgeDays < 30 ? `${accountAgeDays}d old` : accountAgeDays < 365 ? `${Math.floor(accountAgeDays/30)}mo` : `${Math.floor(accountAgeDays/365)}yr`;

                      return (
                      <div key={profile.id} style={{ background: isActive ? C.bg : C.redLight, borderRadius: 10, padding: "14px 16px", border: `1px solid ${isActive ? C.border : "#f0c8c8"}`, opacity: isActive ? 1 : 0.7 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 12 }} className="user-card-row">
                            <div style={{ width: 36, height: 36, borderRadius: "50%", background: isAdminUser ? C.accentLight : C.primaryLight, border: `1px solid ${isAdminUser ? C.accent : C.primary}33`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, fontWeight: 600, color: isAdminUser ? C.accent : C.primary, flexShrink: 0 }}>
                              {(profile.full_name || profile.email).charAt(0).toUpperCase()}
                            </div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                {editingNameId === profile.id ? (
                                  <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                                    <input
                                      autoFocus
                                      value={editingNameValue}
                                      onChange={e => setEditingNameValue(e.target.value)}
                                      onKeyDown={async e => {
                                        if (e.key === "Escape") { setEditingNameId(null); setEditingNameValue(""); }
                                        if (e.key === "Enter") {
                                          if (!editingNameValue.trim() || editingNameValue.trim() === profile.full_name) { setEditingNameId(null); return; }
                                          setEditingNameSaving(true);
                                          const oldName = profile.full_name || profile.email;
                                          const newName = editingNameValue.trim();
                                          const { error: profErr } = await supabase.from("user_profiles").update({ full_name: newName }).eq("id", profile.id);
                                          if (profErr) { alert("Failed: " + profErr.message); setEditingNameSaving(false); return; }
                                          await supabase.from("sessions").update({ logged_by: newName }).eq("logged_by", oldName);
                                          setUserProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, full_name: newName } : p));
                                          setAllEntriesFull(prev => prev.map(e => e.logged_by === oldName ? { ...e, logged_by: newName } : e));
                                          setEntries(prev => prev.map(e => e.logged_by === oldName ? { ...e, logged_by: newName } : e));
                                          await logAudit("USER_RENAMED", { email: profile.email, from: oldName, to: newName }, profile.email);
                                          setEditingNameId(null); setEditingNameValue(""); setEditingNameSaving(false);
                                        }
                                      }}
                                      style={{ flex: 1, background: C.bg, border: `1px solid ${C.primary}`, borderRadius: 6, padding: "3px 8px", fontSize: 13, color: C.ink, fontFamily: "'IBM Plex Sans', sans-serif", minWidth: 0, outline: "none" }}
                                    />
                                    <button onClick={async () => {
                                      if (!editingNameValue.trim() || editingNameValue.trim() === profile.full_name) { setEditingNameId(null); return; }
                                      setEditingNameSaving(true);
                                      const oldName = profile.full_name || profile.email;
                                      const newName = editingNameValue.trim();
                                      const { error: profErr } = await supabase.from("user_profiles").update({ full_name: newName }).eq("id", profile.id);
                                      if (profErr) { alert("Failed: " + profErr.message); setEditingNameSaving(false); return; }
                                      await supabase.from("sessions").update({ logged_by: newName }).eq("logged_by", oldName);
                                      setUserProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, full_name: newName } : p));
                                      setAllEntriesFull(prev => prev.map(e => e.logged_by === oldName ? { ...e, logged_by: newName } : e));
                                      setEntries(prev => prev.map(e => e.logged_by === oldName ? { ...e, logged_by: newName } : e));
                                      await logAudit("USER_RENAMED", { email: profile.email, from: oldName, to: newName }, profile.email);
                                      setEditingNameId(null); setEditingNameValue(""); setEditingNameSaving(false);
                                    }} disabled={editingNameSaving}
                                      style={{ background: C.green, border: "none", borderRadius: 6, padding: "3px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", whiteSpace: "nowrap" }}>
                                      {editingNameSaving ? "..." : "SAVE"}
                                    </button>
                                    <button onClick={() => { setEditingNameId(null); setEditingNameValue(""); }}
                                      style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "3px 8px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer" }}>
                                      ✕
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <div style={{ fontSize: 14, fontWeight: 500, color: C.ink }}>{profile.full_name || profile.email}</div>
                                    {isAdminUser && <span style={{ fontSize: 9, background: C.accentLight, color: C.accent, border: `1px solid ${C.accent}33`, borderRadius: 10, padding: "1px 8px", fontFamily: "'IBM Plex Mono', monospace" }}>ADMIN</span>}
                                    {profile.role === "director" && <span style={{ fontSize: 9, background: C.primaryLight, color: C.primary, border: `1px solid ${C.primary}33`, borderRadius: 10, padding: "1px 8px", fontFamily: "'IBM Plex Mono', monospace" }}>DIRECTOR</span>}
                                    {profile.role === "vp" && <span style={{ fontSize: 9, background: C.accentLight, color: C.accent, border: `1px solid ${C.accent}33`, borderRadius: 10, padding: "1px 8px", fontFamily: "'IBM Plex Mono', monospace" }}>VP</span>}
                                    {profile.role === "kam" && <span style={{ fontSize: 9, background: C.amberLight, color: C.amber, border: `1px solid ${C.amber}33`, borderRadius: 10, padding: "1px 8px", fontFamily: "'IBM Plex Mono', monospace" }}>KAM</span>}
                                    {profile.role === "clinical" && <span style={{ fontSize: 9, background: C.greenLight, color: C.green, border: `1px solid ${C.green}33`, borderRadius: 10, padding: "1px 8px", fontFamily: "'IBM Plex Mono', monospace" }}>CLINICAL USER</span>}
                                    {profile.region && <span style={{ fontSize: 9, background: C.surfaceAlt, color: C.inkMid, border: `1px solid ${C.border}`, borderRadius: 10, padding: "1px 8px", fontFamily: "'IBM Plex Mono', monospace" }}>{profile.region}</span>}
                                    {!isActive && <span style={{ fontSize: 9, background: C.redLight, color: C.red, border: `1px solid ${C.red}33`, borderRadius: 10, padding: "1px 8px", fontFamily: "'IBM Plex Mono', monospace" }}>DEACTIVATED</span>}
                                    {accountAgeLabel && <span style={{ fontSize: 9, color: C.inkFaint, fontFamily: "'IBM Plex Mono', monospace" }}>{accountAgeLabel}</span>}
                                    <button onClick={() => { setEditingNameId(profile.id); setEditingNameValue(profile.full_name || ""); }}
                                      style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "1px 8px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer", letterSpacing: "0.04em" }}>
                                      ✎ RENAME
                                    </button>
                                  </>
                                )}
                              </div>
                              <div style={{ fontSize: 11, color: C.inkLight, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {profile.email} · {userSessions.length} session{userSessions.length !== 1 ? "s" : ""}
                                {lastSession && ` · Last session: ${formatTimestamp(lastSession.created_at, lastSession.date)}`}
                              </div>
                              {/* Health indicators row */}
                              {!isAdminUser && (
                                <div style={{ display: "flex", gap: 12, marginTop: 6, flexWrap: "wrap" }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                    <span style={{ width: 6, height: 6, borderRadius: "50%", background: loginColor, flexShrink: 0, display: "inline-block" }} />
                                    <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: loginColor }}>LOGIN: {lastLoginLabel}</span>
                                  </div>
                                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                    <span style={{ width: 6, height: 6, borderRadius: "50%", background: freqColor, flexShrink: 0, display: "inline-block" }} />
                                    <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: freqColor }}>{freqLabel.toUpperCase()} · {sessionsThisMonth} session{sessionsThisMonth !== 1 ? "s" : ""}/30d</span>
                                  </div>
                                </div>
                              )}
                            </div>
                            <div style={{ textAlign: "right", marginRight: 8, flexShrink: 0 }}>
                              <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 20, fontWeight: 700, color: overall !== null ? pctColor(overall) : C.inkFaint }}>{overall !== null ? `${overall}%` : "—"}</div>
                              <div style={{ fontSize: 10, color: C.inkLight }}>avg compliance</div>
                            </div>
                            {!isAdminUser && (
                              <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }} className="user-actions">
                                <button onClick={async () => {
                                    const newStatus = !isActive;
                                    const { error } = await supabase.from("user_profiles").update({ is_active: newStatus, deactivated_at: newStatus ? null : new Date().toISOString(), deactivated_by: newStatus ? null : (user?.user_metadata?.full_name || user?.email) }).eq("id", profile.id);
                                    if (error) { alert("Failed: " + error.message); return; }
                                    setUserProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, is_active: newStatus } : p));
                                    await logAudit(newStatus ? "USER_REACTIVATED" : "USER_DEACTIVATED", { email: profile.email, name: profile.full_name }, profile.email);
                                    const { data: freshAudit } = await supabase.from("audit_log").select("*").order("created_at", { ascending: false }).limit(200);
                                    if (freshAudit) setAuditLog(freshAudit);
                                  }}
                                  style={{ background: isActive ? C.redLight : C.greenLight, border: `1px solid ${isActive ? C.red : C.green}44`, borderRadius: 6, padding: "4px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: isActive ? C.red : C.green, cursor: "pointer", whiteSpace: "nowrap" }}>
                                  {isActive ? "DEACTIVATE" : "REACTIVATE"}
                                </button>
                                <button onClick={async () => {
                                    // This used to call resetPasswordForEmail(), which sends a
                                    // LINK. Hospital email scanners (Avanan, Defender Safe Links,
                                    // Mimecast) pre-fetch that link and consume the token before
                                    // the user ever clicks — the exact failure that forced the
                                    // move to OTP codes for self-service reset. There is no
                                    // admin-initiated equivalent: the code has to be requested
                                    // from the device that enters it, so the only working path is
                                    // for the user to self-serve. Log the request and hand the
                                    // admin the instructions to pass on.
                                    if (!window.confirm(`Log a password reset request for ${profile.email}?\n\nAdmins can no longer send reset emails directly — reset links are consumed by hospital email scanners before the user can click them. The user must reset from the login screen instead.`)) return;
                                    await logAudit("PASSWORD_RESET_REQUESTED", { email: profile.email }, profile.email);
                                    alert(`Logged. Tell ${profile.full_name || profile.email} to:\n\n1. Open CareTrack and tap FORGOT PASSWORD\n2. Enter ${profile.email}\n3. Check email for a verification code\n4. Enter the code, then set a new password\n\nThe code expires after one hour and only works once. If they request more than one, they must use the newest email.`);
                                  }}
                                  style={{ background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 6, padding: "4px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, cursor: "pointer", whiteSpace: "nowrap" }}>
                                  RESET HELP
                                </button>
                                <button onClick={() => { setViewAsUser({ email: profile.email, full_name: profile.full_name }); setTab("dashboard"); }}
                                  style={{ background: C.surfaceAlt, border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, cursor: "pointer", whiteSpace: "nowrap" }}>
                                  👁 VIEW AS
                                </button>
                              </div>
                            )}
                          </div>
                          {/* Role + Region + Notes row */}
                          {!isAdminUser && (
                            <div style={{ marginTop: 10 }}>
                              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                  <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", whiteSpace: "nowrap" }}>ROLE</label>
                                  <select value={profile.role || "rep"}
                                    onChange={async e => {
                                      const newRole = e.target.value;
                                      const { error } = await supabase.from("user_profiles").update({ role: newRole }).eq("id", profile.id);
                                      if (error) { alert("Failed: " + error.message); return; }
                                      setUserProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, role: newRole } : p));
                                      await logAudit("USER_ROLE_CHANGED", { email: profile.email, role: newRole }, profile.email);
                                    }}
                                    style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: "3px 8px", fontSize: 11, color: C.ink, outline: "none", cursor: "pointer" }}>
                                    <option value="rep">Rep</option>
                                    <option value="kam">KAM</option>
                                    <option value="director">Director</option>
                                    <option value="vp">VP</option>
                                    <option value="clinical">Clinical User</option>
                                  </select>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 140 }}>
                                  <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", whiteSpace: "nowrap" }}>REGION</label>
                                  <input
                                    defaultValue={profile.region || ""}
                                    placeholder="e.g. Northeast"
                                    onBlur={async e => {
                                      const newRegion = e.target.value.trim();
                                      if (newRegion === (profile.region || "")) return;
                                      const { error } = await supabase.from("user_profiles").update({ region: newRegion }).eq("id", profile.id);
                                      if (error) { alert("Failed: " + error.message); return; }
                                      setUserProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, region: newRegion } : p));
                                      await logAudit("USER_REGION_CHANGED", { email: profile.email, region: newRegion }, profile.email);
                                    }}
                                    style={{ flex: 1, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: "3px 8px", fontSize: 11, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif" }}
                                    onFocus={e => e.target.style.borderColor = C.primary}
                                    onKeyDown={e => e.key === "Enter" && e.target.blur()}
                                  />
                                </div>
                              </div>
                              {/* Rep Notes */}
                              <div style={{ display: "flex", alignItems: "flex-start", gap: 6 }}>
                                <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", whiteSpace: "nowrap", paddingTop: 5 }}>NOTES</label>
                                <input
                                  defaultValue={profile.notes || ""}
                                  placeholder="e.g. On leave, new hire, key account manager..."
                                  onBlur={async e => {
                                    const newNotes = e.target.value.trim();
                                    if (newNotes === (profile.notes || "")) return;
                                    const { error } = await supabase.from("user_profiles").update({ notes: newNotes }).eq("id", profile.id);
                                    if (error) { alert("Failed: " + error.message); return; }
                                    setUserProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, notes: newNotes } : p));
                                  }}
                                  style={{ flex: 1, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: "3px 8px", fontSize: 11, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif" }}
                                  onFocus={e => e.target.style.borderColor = C.primary}
                                  onKeyDown={e => e.key === "Enter" && e.target.blur()}
                                />
                              </div>
                            </div>
                          )}
                          {/* KAM accounts assignment */}
                          {profile.role === "kam" && (() => {
                            const allHospitals = [...new Set(allEntriesFull.map(e => e.hospital).filter(Boolean))].sort();
                            const assigned = profile.accounts || [];
                            return (
                              <div style={{ marginTop: 10 }}>
                                <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>
                                  ASSIGNED ACCOUNTS · {assigned.length}
                                </div>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                                  {assigned.map(hosp => (
                                    <div key={hosp} style={{ display: "flex", alignItems: "center", gap: 4, background: C.amberLight, border: `1px solid ${C.amber}33`, borderRadius: 6, padding: "2px 8px" }}>
                                      <span style={{ fontSize: 11, color: C.amber }}>{hosp}</span>
                                      <button onClick={async () => {
                                        const newAccounts = assigned.filter(h => h !== hosp);
                                        const { error } = await supabase.from("user_profiles").update({ accounts: newAccounts }).eq("id", profile.id);
                                        if (error) { alert("Failed: " + error.message); return; }
                                        setUserProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, accounts: newAccounts } : p));
                                        await logAudit("KAM_ACCOUNT_REMOVED", { email: profile.email, hospital: hosp }, profile.email);
                                      }} style={{ background: "none", border: "none", cursor: "pointer", color: C.amber, fontSize: 12, lineHeight: 1, padding: 0 }}>✕</button>
                                    </div>
                                  ))}
                                  {assigned.length === 0 && <span style={{ fontSize: 11, color: C.inkFaint, fontStyle: "italic" }}>No accounts assigned yet</span>}
                                </div>
                                <select
                                  value=""
                                  onChange={async e => {
                                    const hosp = e.target.value;
                                    if (!hosp || assigned.includes(hosp)) return;
                                    const newAccounts = [...assigned, hosp];
                                    const { error } = await supabase.from("user_profiles").update({ accounts: newAccounts }).eq("id", profile.id);
                                    if (error) { alert("Failed: " + error.message); return; }
                                    setUserProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, accounts: newAccounts } : p));
                                    await logAudit("KAM_ACCOUNT_ASSIGNED", { email: profile.email, hospital: hosp }, profile.email);
                                  }}
                                  style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: "4px 8px", fontSize: 11, color: C.inkMid, outline: "none", cursor: "pointer", maxWidth: 260 }}>
                                  <option value="">+ Add account...</option>
                                  {allHospitals.filter(h => !assigned.includes(h)).map(h => (
                                    <option key={h} value={h}>{h}</option>
                                  ))}
                                </select>
                              </div>
                            );
                          })()}
                        </div>
                      );
                    })}
                          </div>
                        </div>
                      );
                    });
                  })()}
                  {userProfiles.length === 0 && <div style={{ fontSize: 13, color: C.inkLight, padding: "20px 0" }}>No users registered yet.</div>}
                  {userProfiles.length > 0 && userSearch.trim() && userProfiles.filter(p => {
                    const q = userSearch.trim().toLowerCase();
                    return (p.full_name || "").toLowerCase().includes(q) || (p.email || "").toLowerCase().includes(q) || (p.region || "").toLowerCase().includes(q) || (p.role || "").toLowerCase().includes(q);
                  }).length === 0 && <div style={{ fontSize: 13, color: C.inkLight, padding: "20px 0", textAlign: "center" }}>No users match "{userSearch}"</div>}
                </div>
              </div>
            )}

            {/* ── CLINICAL INVITES SECTION ── */}
            {adminSection === "invites" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                {/* Create invite form */}
                <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 4 }}>SEND CLINICAL USER INVITE</div>
                  <div style={{ fontSize: 13, color: C.inkMid, marginBottom: 18 }}>
                    Invite a hospital clinical contact to view compliance reporting for sessions logged by a specific rep at their facility.
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 12 }} className="invite-form-grid">
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                        <label style={{ fontSize: 11, color: C.inkLight, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>HOSPITAL</label>
                        <button type="button"
                          onClick={() => { setAddingNewHospital(v => !v); setInviteForm(f => ({ ...f, hospital: "" })); }}
                          style={{ background: "none", border: "none", color: C.primary, cursor: "pointer", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em", padding: 0 }}>
                          {addingNewHospital ? "← USE EXISTING" : "+ ADD NEW"}
                        </button>
                      </div>
                      {addingNewHospital ? (
                        <input type="text" value={inviteForm.hospital}
                          onChange={e => setInviteForm(f => ({ ...f, hospital: e.target.value }))}
                          placeholder="e.g. Memorial Hospital"
                          style={{ width: "100%", padding: "10px 12px", border: `1px solid ${C.primary}`, borderRadius: 8, fontSize: 13, background: C.bg, color: C.ink, fontFamily: "inherit", boxSizing: "border-box" }} />
                      ) : (
                        <select value={inviteForm.hospital}
                          onChange={e => setInviteForm(f => ({ ...f, hospital: e.target.value }))}
                          style={{ width: "100%", padding: "10px 12px", border: `1px solid ${C.border}`, borderRadius: 8, fontSize: 13, background: C.bg, color: C.ink, fontFamily: "inherit" }}>
                          <option value="">Select hospital...</option>
                          {hospitalList.map(h => <option key={h} value={h}>{h}</option>)}
                        </select>
                      )}
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: 11, color: C.inkLight, marginBottom: 6, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>REP / KAM</label>
                      <select value={inviteForm.rep_id}
                        onChange={e => setInviteForm(f => ({ ...f, rep_id: e.target.value }))}
                        style={{ width: "100%", padding: "10px 12px", border: `1px solid ${C.border}`, borderRadius: 8, fontSize: 13, background: C.bg, color: C.ink, fontFamily: "inherit" }}>
                        <option value="">Select rep or KAM...</option>
                        {userProfiles
                          .filter(p => (p.role === "rep" || p.role === "kam") && p.is_active !== false)
                          .sort((a, b) => (a.full_name || a.email).localeCompare(b.full_name || b.email))
                          .map(p => (
                            <option key={p.id} value={p.id}>
                              {p.full_name || p.email}{p.role === "kam" ? " (KAM)" : ""}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: 11, color: C.inkLight, marginBottom: 6, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>CLINICAL USER NAME</label>
                      <input type="text" value={inviteForm.name}
                        onChange={e => setInviteForm(f => ({ ...f, name: e.target.value }))}
                        placeholder="e.g. Jane Smith"
                        style={{ width: "100%", padding: "10px 12px", border: `1px solid ${C.border}`, borderRadius: 8, fontSize: 13, background: C.bg, color: C.ink, fontFamily: "inherit", boxSizing: "border-box" }} />
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: 11, color: C.inkLight, marginBottom: 6, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>EMAIL</label>
                      <input type="email" value={inviteForm.email}
                        onChange={e => setInviteForm(f => ({ ...f, email: e.target.value }))}
                        placeholder="jane.smith@hospital.org"
                        style={{ width: "100%", padding: "10px 12px", border: `1px solid ${C.border}`, borderRadius: 8, fontSize: 13, background: C.bg, color: C.ink, fontFamily: "inherit", boxSizing: "border-box" }} />
                    </div>
                  </div>

                  {inviteError && (
                    <div style={{ background: C.redLight, color: C.red, padding: "10px 14px", borderRadius: 8, fontSize: 12, marginBottom: 12, border: `1px solid ${C.red}33` }}>
                      {inviteError}
                    </div>
                  )}
                  {inviteSuccess && (
                    <div style={{ background: C.greenLight, color: C.green, padding: "10px 14px", borderRadius: 8, fontSize: 12, marginBottom: 12, border: `1px solid ${C.green}33` }}>
                      {inviteSuccess}
                    </div>
                  )}

                  <button onClick={handleCreateInvite} disabled={sendingInvite}
                    style={{ background: C.primary, color: "white", border: "none", borderRadius: 8, padding: "10px 22px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.06em", cursor: sendingInvite ? "wait" : "pointer", opacity: sendingInvite ? 0.6 : 1 }}>
                    {sendingInvite ? "SENDING..." : "SEND INVITE →"}
                  </button>
                </div>

                {/* Invite list */}
                <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 16 }}>
                    INVITES ({clinicalInvites.length})
                  </div>
                  {clinicalInvites.length === 0 ? (
                    <div style={{ fontSize: 13, color: C.inkLight, padding: "20px 0" }}>No invites sent yet.</div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {clinicalInvites.map(inv => {
                        const status = inviteStatus(inv);
                        const rep = userProfiles.find(p => p.id === inv.rep_id);
                        const repLabel = rep ? (rep.full_name || rep.email) : "(unknown rep)";
                        const statusColors = {
                          pending: { bg: C.primaryLight, fg: C.primary, label: "PENDING" },
                          used:    { bg: C.greenLight, fg: C.green, label: "ACCEPTED" },
                          expired: { bg: C.redLight, fg: C.red, label: "EXPIRED" },
                        }[status];
                        const expiresOrUsed = status === "used"
                          ? `Accepted ${new Date(inv.used_at).toLocaleDateString()}`
                          : status === "expired"
                            ? `Expired ${new Date(inv.expires_at).toLocaleDateString()}`
                            : `Expires ${new Date(inv.expires_at).toLocaleDateString()}`;
                        return (
                          <div key={inv.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", background: C.bg, borderRadius: 8, flexWrap: "wrap" }}>
                            <div style={{ flex: 1, minWidth: 200 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                <div style={{ fontSize: 13, fontWeight: 500, color: C.ink }}>{inv.name}</div>
                                <span style={{ fontSize: 9, background: statusColors.bg, color: statusColors.fg, border: `1px solid ${statusColors.fg}33`, borderRadius: 10, padding: "1px 8px", fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em" }}>
                                  {statusColors.label}
                                </span>
                              </div>
                              <div style={{ fontSize: 11, color: C.inkLight, marginTop: 3 }}>
                                {inv.email} · {inv.hospital} · Rep: {repLabel}
                              </div>
                              <div style={{ fontSize: 10, color: C.inkFaint, marginTop: 2 }}>
                                Sent {new Date(inv.created_at).toLocaleDateString()} · {expiresOrUsed}
                              </div>
                              {/* Inline rep editor for accepted invites */}
                              {editingRepInviteId === inv.id && (
                                <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                                  <select value={editingRepNewId} onChange={e => setEditingRepNewId(e.target.value)}
                                    style={{ padding: "6px 10px", border: `1px solid ${C.border}`, borderRadius: 6, fontSize: 12, background: C.surface, color: C.ink, fontFamily: "inherit", flex: 1, minWidth: 200 }}>
                                    <option value="">Select rep or KAM...</option>
                                    {userProfiles
                                      .filter(p => (p.role === "rep" || p.role === "kam") && p.is_active !== false)
                                      .sort((a, b) => (a.full_name || a.email).localeCompare(b.full_name || b.email))
                                      .map(p => (
                                        <option key={p.id} value={p.id}>
                                          {p.full_name || p.email}{p.role === "kam" ? " (KAM)" : ""}
                                        </option>
                                      ))}
                                  </select>
                                  <button onClick={() => handleSaveRepChange(inv)} disabled={savingRepChange || !editingRepNewId || editingRepNewId === inv.rep_id}
                                    style={{ background: C.primary, color: "white", border: "none", borderRadius: 6, padding: "6px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em", cursor: savingRepChange ? "wait" : "pointer", opacity: (savingRepChange || !editingRepNewId || editingRepNewId === inv.rep_id) ? 0.5 : 1 }}>
                                    {savingRepChange ? "SAVING..." : "SAVE"}
                                  </button>
                                  <button onClick={handleCancelEditRep}
                                    style={{ background: "none", color: C.inkLight, border: `1px solid ${C.border}`, borderRadius: 6, padding: "6px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", letterSpacing: "0.05em", cursor: "pointer" }}>
                                    CANCEL
                                  </button>
                                </div>
                              )}
                            </div>
                            {status === "pending" && (
                              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                                <button onClick={() => handleCopyInviteLink(inv)}
                                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkMid, cursor: "pointer", letterSpacing: "0.05em" }}>
                                  {copiedInviteId === inv.id ? "COPIED ✓" : "COPY LINK"}
                                </button>
                                <button onClick={() => handleResendInvite(inv)} disabled={resendingId === inv.id}
                                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, cursor: resendingId === inv.id ? "wait" : "pointer", letterSpacing: "0.05em", opacity: resendingId === inv.id ? 0.6 : 1 }}>
                                  {resendingId === inv.id ? "SENDING..." : "RESEND"}
                                </button>
                                <button onClick={() => handleCancelInvite(inv)}
                                  style={{ background: "none", border: `1px solid ${C.red}33`, borderRadius: 6, padding: "5px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.red, cursor: "pointer", letterSpacing: "0.05em" }}>
                                  CANCEL
                                </button>
                              </div>
                            )}
                            {status === "used" && editingRepInviteId !== inv.id && (
                              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                                <button onClick={() => handleStartEditRep(inv)}
                                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "5px 10px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, cursor: "pointer", letterSpacing: "0.05em" }}>
                                  EDIT REP
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ── HOSPITALS SECTION ── */}
            {adminSection === "hospitals" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>

                {/* Rename Hospital card */}
                <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 4 }}>RENAME HOSPITAL</div>
                  <p style={{ fontSize: 13, color: C.inkMid, marginBottom: 20, lineHeight: 1.6 }}>Renames a hospital across all sessions. The new name will appear in rep dropdowns automatically.</p>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 16 }}>
                    <div>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>CURRENT NAME</label>
                      <select
                        value={hospitalRenameFrom}
                        onChange={e => { setHospitalRenameFrom(e.target.value); setHospitalRenameResult(null); }}
                        style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px", fontSize: 13, color: hospitalRenameFrom ? C.ink : C.inkLight, fontFamily: "'IBM Plex Sans', sans-serif" }}>
                        <option value="">Select hospital...</option>
                        {[...new Set(allEntriesFull.map(e => e.hospital).filter(Boolean))].sort().map(h => (
                          <option key={h} value={h}>{h}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>NEW NAME</label>
                      <input
                        type="text"
                        value={hospitalRenameTo}
                        onChange={e => { setHospitalRenameTo(e.target.value); setHospitalRenameResult(null); }}
                        placeholder="Enter new hospital name..."
                        style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px", fontSize: 13, color: C.ink, fontFamily: "'IBM Plex Sans', sans-serif" }}
                      />
                    </div>
                  </div>

                  {/* Preview */}
                  {hospitalRenameFrom && hospitalRenameTo && hospitalRenameFrom !== hospitalRenameTo && (
                    <div style={{ background: C.amberLight, border: `1px solid ${C.amber}33`, borderRadius: 8, padding: "10px 14px", marginBottom: 16, fontSize: 12, color: C.amber }}>
                      ⚠️ This will rename <strong>"{hospitalRenameFrom}"</strong> to <strong>"{hospitalRenameTo}"</strong> across{" "}
                      <strong>{allEntriesFull.filter(e => e.hospital === hospitalRenameFrom).length} sessions</strong>. This cannot be undone.
                    </div>
                  )}

                  {/* Result */}
                  {hospitalRenameResult && (
                    <div style={{ background: hospitalRenameResult.error ? C.redLight : C.greenLight, border: `1px solid ${hospitalRenameResult.error ? C.red : C.green}33`, borderRadius: 8, padding: "10px 14px", marginBottom: 16, fontSize: 12, color: hospitalRenameResult.error ? C.red : C.green }}>
                      {hospitalRenameResult.error
                        ? `Error: ${hospitalRenameResult.error}`
                        : `✓ Successfully renamed ${hospitalRenameResult.count} session${hospitalRenameResult.count !== 1 ? "s" : ""}.`}
                    </div>
                  )}

                  <button
                    disabled={!hospitalRenameFrom || !hospitalRenameTo || hospitalRenameFrom === hospitalRenameTo || hospitalRenaming}
                    onClick={async () => {
                      if (!window.confirm(`Rename "${hospitalRenameFrom}" to "${hospitalRenameTo}" across all sessions?`)) return;
                      setHospitalRenaming(true);
                      setHospitalRenameResult(null);

                      // Update sessions
                      const { data, error } = await supabase
                        .from("sessions")
                        .update({ hospital: hospitalRenameTo })
                        .eq("hospital", hospitalRenameFrom)
                        .select();

                      if (error) {
                        setHospitalRenaming(false);
                        setHospitalRenameResult({ error: error.message });
                        return;
                      }

                      // Update hospital_branding
                      await supabase.from("hospital_branding")
                        .update({ hospital: hospitalRenameTo })
                        .eq("hospital", hospitalRenameFrom);

                      // Update bed_layouts
                      await supabase.from("bed_layouts")
                        .update({ hospital: hospitalRenameTo })
                        .eq("hospital", hospitalRenameFrom);

                      setHospitalRenaming(false);
                      setHospitalRenameResult({ count: data.length });

                      // Update branding state
                      setHospitalBranding(prev => {
                        const updated = { ...prev };
                        if (updated[hospitalRenameFrom]) {
                          updated[hospitalRenameTo] = updated[hospitalRenameFrom];
                          delete updated[hospitalRenameFrom];
                        }
                        return updated;
                      });

                      // Refresh entries
                      setAllEntriesFull(prev => prev.map(e => e.hospital === hospitalRenameFrom ? { ...e, hospital: hospitalRenameTo } : e));
                      setEntries(prev => prev.map(e => e.hospital === hospitalRenameFrom ? { ...e, hospital: hospitalRenameTo } : e));
                      await logAudit("HOSPITAL_RENAMED", { from: hospitalRenameFrom, to: hospitalRenameTo, count: data.length });

                      // Clean up localStorage
                      const hospitalData = getHospitalData();
                      if (hospitalData[hospitalRenameFrom]) {
                        const oldData = hospitalData[hospitalRenameFrom];
                        if (!hospitalData[hospitalRenameTo]) {
                          hospitalData[hospitalRenameTo] = oldData;
                        } else {
                          const existing = hospitalData[hospitalRenameTo];
                          const mergedUnits = [...new Set([...(existing.units || []), ...(oldData.units || [])])];
                          const mergedProtocols = { ...(oldData.protocols || {}), ...(existing.protocols || {}) };
                          const mergedBedCounts = { ...(oldData.bedCounts || {}), ...(existing.bedCounts || {}) };
                          hospitalData[hospitalRenameTo] = { units: mergedUnits, protocols: mergedProtocols, bedCounts: mergedBedCounts };
                        }
                        delete hospitalData[hospitalRenameFrom];
                        saveHospitalData(hospitalData);
                      }
                      setHospitalRenameFrom("");
                      setHospitalRenameTo("");
                    }}
                    style={{ background: hospitalRenaming || !hospitalRenameFrom || !hospitalRenameTo || hospitalRenameFrom === hospitalRenameTo ? C.surfaceAlt : C.primary, color: hospitalRenaming || !hospitalRenameFrom || !hospitalRenameTo || hospitalRenameFrom === hospitalRenameTo ? C.inkLight : "white", border: "none", borderRadius: 8, padding: "10px 20px", fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", cursor: hospitalRenaming || !hospitalRenameFrom || !hospitalRenameTo || hospitalRenameFrom === hospitalRenameTo ? "not-allowed" : "pointer", letterSpacing: "0.06em" }}>
                    {hospitalRenaming ? "RENAMING..." : "RENAME HOSPITAL"}
                  </button>
                </div>

                {/* Duplicate Hospital Detection */}
                {(() => {
                  const allHospitals = [...new Set(allEntriesFull.map(e => e.hospital).filter(Boolean))].sort();
                  // Token-overlap similarity, ignoring boilerplate. Words like
                  // "medical center hospital" appear in nearly every name and
                  // made distinct facilities (e.g. two different Banner
                  // hospitals) score as matches. Stripping them means the score
                  // reflects the DISTINCTIVE part of the name.
                  const STOP = new Set(["medical","center","centre","hospital",
                    "regional","health","healthcare","system","the","of","and",
                    "saint","st","memorial","community","university","clinic",
                    "campus","east","west","north","south","main"]);
                  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();
                  const tokenize = (s: string) => new Set(normalize(s).split(" ").filter(w => w.length > 2));
                  const distinctive = (s: string) => new Set([...tokenize(s)].filter(w => !STOP.has(w)));
                  const similarity = (a: string, b: string) => {
                    // Compare on distinctive words; fall back to full tokens if a
                    // name is ENTIRELY boilerplate (rare, but avoids div-by-zero).
                    let ta = distinctive(a), tb = distinctive(b);
                    if (!ta.size || !tb.size) { ta = tokenize(a); tb = tokenize(b); }
                    const intersection = [...ta].filter(w => tb.has(w)).length;
                    const union = new Set([...ta, ...tb]).size;
                    return union > 0 ? intersection / union : 0;
                  };
                  const pairs = [];
                  for (let i = 0; i < allHospitals.length; i++) {
                    for (let j = i + 1; j < allHospitals.length; j++) {
                      const score = similarity(allHospitals[i], allHospitals[j]);
                      const key = [allHospitals[i], allHospitals[j]].sort().join("|");
                      if (score >= 0.85 && !dismissedDuplicates.includes(key)) pairs.push({ a: allHospitals[i], b: allHospitals[j], score });
                    }
                  }
                  if (pairs.length === 0) return null;

                  const dismissPair = (a, b) => {
                    const key = [a, b].sort().join("|");
                    const updated = [...dismissedDuplicates, key];
                    setDismissedDuplicates(updated);
                    localStorage.setItem("caretrack_dismissed_dupes", JSON.stringify(updated));
                  };
                  return (
                    <div style={{ background: C.surface, border: `2px solid ${C.amber}44`, borderRadius: 12, padding: "24px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
                        <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.amber, letterSpacing: "0.1em" }}>POSSIBLE DUPLICATE HOSPITALS · {pairs.length}</div>
                      </div>
                      <p style={{ fontSize: 13, color: C.inkMid, marginBottom: 16, lineHeight: 1.6 }}>These hospital names look similar and may be duplicates. Use the Rename tool above to merge them.</p>
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        {pairs.map(({ a, b, score }) => (
                          <div key={`${a}|${b}`} style={{ background: C.amberLight, border: `1px solid ${C.amber}33`, borderRadius: 8, padding: "12px 16px" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <span style={{ fontSize: 13, fontWeight: 500, color: C.ink }}>{a}</span>
                              <span style={{ fontSize: 11, color: C.inkLight }}>↔</span>
                              <span style={{ fontSize: 13, fontWeight: 500, color: C.ink }}>{b}</span>
                              <span style={{ marginLeft: "auto", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.amber, background: C.surface, borderRadius: 6, padding: "2px 8px" }}>
                                {Math.round(score * 100)}% match
                              </span>
                            </div>
                            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                              <button onClick={async () => {
                                if (!window.confirm(`Merge all "${b}" sessions into "${a}"? This cannot be undone.`)) return;
                                await supabase.from("sessions").update({ hospital: a }).eq("hospital", b);
                                await supabase.from("hospital_branding").update({ hospital: a }).eq("hospital", b);
                                await supabase.from("bed_layouts").update({ hospital: a }).eq("hospital", b);
                                setAllEntriesFull(prev => prev.map(e => e.hospital === b ? { ...e, hospital: a } : e));
                                setEntries(prev => prev.map(e => e.hospital === b ? { ...e, hospital: a } : e));
                                dismissPair(a, b);
                                await logAudit("HOSPITAL_MERGED", { from: b, into: a });
                              }}
                                style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 6, padding: "3px 10px", cursor: "pointer" }}>
                                MERGE → "{a}"
                              </button>
                              <button onClick={async () => {
                                if (!window.confirm(`Merge all "${a}" sessions into "${b}"? This cannot be undone.`)) return;
                                await supabase.from("sessions").update({ hospital: b }).eq("hospital", a);
                                await supabase.from("hospital_branding").update({ hospital: b }).eq("hospital", a);
                                await supabase.from("bed_layouts").update({ hospital: b }).eq("hospital", a);
                                setAllEntriesFull(prev => prev.map(e => e.hospital === a ? { ...e, hospital: b } : e));
                                setEntries(prev => prev.map(e => e.hospital === a ? { ...e, hospital: b } : e));
                                dismissPair(a, b);
                                await logAudit("HOSPITAL_MERGED", { from: a, into: b });
                              }}
                                style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 6, padding: "3px 10px", cursor: "pointer" }}>
                                MERGE → "{b}"
                              </button>
                              <button onClick={() => dismissPair(a, b)}
                                style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, background: "none", border: `1px solid ${C.border}`, borderRadius: 6, padding: "3px 10px", cursor: "pointer", marginLeft: "auto" }}>
                                NOT A DUPLICATE ✕
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Merge Units */}
                {(() => {
                  const allHospitals = [...new Set(allEntriesFull.map(e => e.hospital).filter(Boolean))].sort();
                  const h = mergeUnitsHospital;

                  // Every spelling in use at this hospital, with session counts.
                  const counts = {};
                  allEntriesFull.forEach(e => {
                    if (e.hospital === h && e.location) counts[e.location] = (counts[e.location] || 0) + 1;
                  });
                  const spellings = Object.keys(counts).sort();

                  // Group spellings that normalise to the same unit. A group is
                  // actionable if it has more than one spelling, or its single
                  // spelling isn't yet in canonical form.
                  const groups = {};
                  spellings.forEach(u => {
                    const k = unitKey(u);
                    if (!groups[k]) groups[k] = [];
                    groups[k].push(u);
                  });
                  const actionable = Object.values(groups)
                    .map(variants => ({
                      variants: [...variants].sort((a, b) => counts[b] - counts[a]),
                      target: normalizeUnit(variants[0]),
                    }))
                    .filter(g => g.variants.length > 1 || g.variants[0] !== g.target)
                    .sort((a, b) => a.target.localeCompare(b.target));

                  const canonicalUnits = [...new Set(spellings.map(u => normalizeUnit(u)))].sort();

                  return (
                    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 4 }}>MERGE UNITS</div>
                      <p style={{ fontSize: 13, color: C.inkMid, marginBottom: 20, lineHeight: 1.6 }}>
                        Consolidates unit spellings within one hospital. Sessions logged before v4.3 were saved exactly as typed, so the same ward can appear several times with different capitalisation or spacing — each one splitting that ward's compliance into a separate bucket.
                      </p>

                      <div style={{ marginBottom: 20 }}>
                        <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>HOSPITAL</label>
                        <select
                          value={mergeUnitsHospital}
                          onChange={e => { setMergeUnitsHospital(e.target.value); setMergeUnitsFrom(""); setMergeUnitsTo(""); setMergeUnitsResult(null); }}
                          style={{ width: "100%", maxWidth: 420, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px", fontSize: 13, color: h ? C.ink : C.inkLight, fontFamily: "'IBM Plex Sans', sans-serif" }}>
                          <option value="">Select a hospital…</option>
                          {allHospitals.map(x => <option key={x} value={x}>{x}</option>)}
                        </select>
                      </div>

                      {mergeUnitsResult && (
                        <div style={{ background: mergeUnitsResult.error ? C.redLight : C.greenLight, border: `1px solid ${mergeUnitsResult.error ? C.red : C.green}33`, borderRadius: 8, padding: "10px 14px", marginBottom: 16, fontSize: 12, color: mergeUnitsResult.error ? C.red : C.green }}>
                          {mergeUnitsResult.error ? `Error: ${mergeUnitsResult.error}` : `✓ Rewrote ${mergeUnitsResult.count} session${mergeUnitsResult.count !== 1 ? "s" : ""}.`}
                        </div>
                      )}

                      {h && (
                        <>
                          <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 10 }}>
                            {spellings.length} SPELLING{spellings.length !== 1 ? "S" : ""} · {canonicalUnits.length} UNIT{canonicalUnits.length !== 1 ? "S" : ""}
                          </div>

                          {actionable.length === 0 ? (
                            <div style={{ background: C.greenLight, border: `1px solid ${C.green}33`, borderRadius: 8, padding: "12px 16px", fontSize: 13, color: C.green, marginBottom: 20 }}>
                              ✓ No spelling variants detected — every unit at this hospital is already consistent.
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 24 }}>
                              {actionable.map(g => (
                                <div key={g.target} style={{ background: C.amberLight, border: `1px solid ${C.amber}33`, borderRadius: 8, padding: "12px 16px" }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                                    {g.variants.map(v => (
                                      <span key={v} style={{ fontSize: 12, color: C.ink, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 6, padding: "2px 8px", fontFamily: "'IBM Plex Mono', monospace" }}>
                                        {v.replace(/ /g, "·")} <span style={{ color: C.inkLight }}>{counts[v]}</span>
                                      </span>
                                    ))}
                                  </div>
                                  <button
                                    disabled={mergingUnits}
                                    onClick={async () => {
                                      if (!window.confirm(`Rewrite ${g.variants.filter(v => v !== g.target).length} spelling(s) to "${g.target}" at ${h}? This cannot be undone.`)) return;
                                      setMergingUnits(true); setMergeUnitsResult(null);
                                      const r = await mergeUnitsInto(h, g.variants, g.target);
                                      setMergingUnits(false); setMergeUnitsResult(r);
                                    }}
                                    style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 6, padding: "4px 12px", cursor: mergingUnits ? "not-allowed" : "pointer", letterSpacing: "0.04em" }}>
                                    MERGE ALL → "{g.target}"
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}

                          <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 18 }}>
                            <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 4 }}>MANUAL MERGE</div>
                            <p style={{ fontSize: 12, color: C.inkMid, marginBottom: 14, lineHeight: 1.6 }}>
                              For units the rules can't detect — abbreviations and shorthand, like "T4" for "4 Tower" or "CTI" for "CTICU". Confirm with the rep before merging; these are clinical locations, not typos.
                            </p>
                            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                              <div style={{ flex: "1 1 180px" }}>
                                <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>MERGE THIS UNIT</label>
                                <select value={mergeUnitsFrom} onChange={e => setMergeUnitsFrom(e.target.value)}
                                  style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 12px", fontSize: 13, color: mergeUnitsFrom ? C.ink : C.inkLight, fontFamily: "'IBM Plex Sans', sans-serif" }}>
                                  <option value="">Select…</option>
                                  {canonicalUnits.map(u => <option key={u} value={u}>{u}</option>)}
                                </select>
                              </div>
                              <div style={{ flex: "1 1 180px" }}>
                                <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>INTO THIS UNIT</label>
                                <select value={mergeUnitsTo} onChange={e => setMergeUnitsTo(e.target.value)}
                                  style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 12px", fontSize: 13, color: mergeUnitsTo ? C.ink : C.inkLight, fontFamily: "'IBM Plex Sans', sans-serif" }}>
                                  <option value="">Select…</option>
                                  {canonicalUnits.filter(u => u !== mergeUnitsFrom).map(u => <option key={u} value={u}>{u}</option>)}
                                </select>
                              </div>
                              <button
                                disabled={!mergeUnitsFrom || !mergeUnitsTo || mergeUnitsFrom === mergeUnitsTo || mergingUnits}
                                onClick={async () => {
                                  if (!window.confirm(`Merge all "${mergeUnitsFrom}" sessions into "${mergeUnitsTo}" at ${h}? This cannot be undone.`)) return;
                                  setMergingUnits(true); setMergeUnitsResult(null);
                                  // Catch every spelling that resolves to the source unit, not just the canonical one.
                                  const sources = spellings.filter(u => unitKey(u) === unitKey(mergeUnitsFrom));
                                  const r = await mergeUnitsInto(h, sources, mergeUnitsTo);
                                  setMergingUnits(false); setMergeUnitsResult(r);
                                  if (!r.error) { setMergeUnitsFrom(""); setMergeUnitsTo(""); }
                                }}
                                style={{ background: (!mergeUnitsFrom || !mergeUnitsTo || mergeUnitsFrom === mergeUnitsTo || mergingUnits) ? C.surfaceAlt : C.primary, color: (!mergeUnitsFrom || !mergeUnitsTo || mergeUnitsFrom === mergeUnitsTo || mergingUnits) ? C.inkLight : "white", border: "none", borderRadius: 8, padding: "10px 20px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", cursor: (!mergeUnitsFrom || !mergeUnitsTo || mergeUnitsFrom === mergeUnitsTo || mergingUnits) ? "not-allowed" : "pointer", letterSpacing: "0.06em" }}>
                                {mergingUnits ? "MERGING…" : "MERGE"}
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}

                {/* KAM Coverage Map */}
                {(() => {
                  const allHospitals = [...new Set(allEntriesFull.map(e => e.hospital).filter(Boolean))].sort();
                  const kams = userProfiles.filter(p => p.role === "kam" && p.is_active !== false);
                  const coveredHospitals = new Set(kams.flatMap(k => k.accounts || []));
                  const covered = allHospitals.filter(h => coveredHospitals.has(h));
                  const uncovered = allHospitals.filter(h => !coveredHospitals.has(h));
                  const coveragePct = allHospitals.length ? Math.round((covered.length / allHospitals.length) * 100) : 0;

                  return (
                    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16, flexWrap: "wrap", gap: 10 }}>
                        <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em" }}>KAM ACCOUNT COVERAGE</div>
                        <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
                          <span style={{ fontSize: 11, color: C.green, fontFamily: "'IBM Plex Mono', monospace" }}>✓ {covered.length} covered</span>
                          <span style={{ fontSize: 11, color: C.red, fontFamily: "'IBM Plex Mono', monospace" }}>✕ {uncovered.length} uncovered</span>
                          <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 20, fontWeight: 700, color: coveragePct >= 80 ? C.green : coveragePct >= 50 ? C.amber : C.red }}>{coveragePct}%</div>
                        </div>
                      </div>

                      {/* Coverage bar */}
                      <div style={{ height: 6, background: C.surfaceAlt, borderRadius: 3, overflow: "hidden", marginBottom: 20 }}>
                        <div style={{ height: "100%", width: `${coveragePct}%`, background: coveragePct >= 80 ? C.green : coveragePct >= 50 ? C.amber : C.red, borderRadius: 3, transition: "width 0.6s ease" }} />
                      </div>

                      {kams.length === 0 ? (
                        <div style={{ fontSize: 12, color: C.inkLight, fontStyle: "italic" }}>No active KAMs assigned yet. Set a user's role to KAM in User Management to assign accounts.</div>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                          {/* KAM list with their accounts */}
                          {kams.map(kam => (
                            <div key={kam.id} style={{ background: C.bg, borderRadius: 8, padding: "12px 14px" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                                <div style={{ width: 28, height: 28, borderRadius: "50%", background: C.amberLight, border: `1px solid ${C.amber}33`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 600, color: C.amber, flexShrink: 0 }}>
                                  {(kam.full_name || kam.email).charAt(0).toUpperCase()}
                                </div>
                                <div>
                                  <div style={{ fontSize: 13, fontWeight: 500, color: C.ink }}>{kam.full_name || kam.email}</div>
                                  <div style={{ fontSize: 10, color: C.inkLight }}>{(kam.accounts || []).length} account{(kam.accounts || []).length !== 1 ? "s" : ""} assigned</div>
                                </div>
                              </div>
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                {(kam.accounts || []).length === 0
                                  ? <span style={{ fontSize: 11, color: C.inkFaint, fontStyle: "italic" }}>No accounts assigned</span>
                                  : (kam.accounts || []).map(h => (
                                    <div key={h} style={{ background: C.amberLight, border: `1px solid ${C.amber}33`, borderRadius: 6, padding: "2px 10px", fontSize: 11, color: C.amber }}>{h}</div>
                                  ))
                                }
                              </div>
                            </div>
                          ))}

                          {/* Uncovered hospitals */}
                          {uncovered.length > 0 && (
                            <div>
                              <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 9, color: C.red, letterSpacing: "0.1em", marginBottom: 8 }}>NO KAM ASSIGNED · {uncovered.length}</div>
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                {uncovered.map(h => (
                                  <div key={h} style={{ background: C.redLight, border: `1px solid ${C.red}33`, borderRadius: 6, padding: "2px 10px", fontSize: 11, color: C.red }}>{h}</div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Hospital list */}
                <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 16 }}>
                    ALL HOSPITALS ({[...new Set(allEntriesFull.map(e => e.hospital).filter(Boolean))].length})
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {[...new Set(allEntriesFull.map(e => e.hospital).filter(Boolean))].sort().map(h => {
                      const count = allEntriesFull.filter(e => e.hospital === h).length;
                      const reps = [...new Set(allEntriesFull.filter(e => e.hospital === h).map(e => e.logged_by))].filter(Boolean);
                      const isTrial = !!(hospitalBranding[h]?.isTrial);
                      return (
                        <div key={h}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px", background: isTrial ? C.amberLight : C.bg, borderRadius: 8, border: `1px solid ${isTrial ? C.amber + "44" : configuringHospital === h ? C.primary + "66" : "transparent"}` }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              <div style={{ fontSize: 13, color: C.ink, fontWeight: 500 }}>{h}</div>
                              {isTrial && <span style={{ background: C.amber, color: "white", borderRadius: 6, padding: "1px 8px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", fontWeight: 700, letterSpacing: "0.06em" }}>TRIAL</span>}
                              {hospitalBranding[h]?.salesforceAccountId && <span style={{ background: "#1a6bb5", color: "white", borderRadius: 6, padding: "1px 8px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", fontWeight: 700, letterSpacing: "0.06em" }}>SFDC</span>}
                            </div>
                            <div style={{ fontSize: 11, color: C.inkLight, marginTop: 2 }}>{reps.join(", ")}</div>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 14, flexShrink: 0 }}>
                            <div style={{ textAlign: "right" }}>
                              <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 13, color: C.primary, fontWeight: 600 }}>{count}</div>
                              <div style={{ fontSize: 10, color: C.inkLight }}>sessions</div>
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight }}>TRIAL</span>
                              <div onClick={async () => {
                                const newTrial = !isTrial;
                                const updated = { ...hospitalBranding, [h]: { ...(hospitalBranding[h] || {}), isTrial: newTrial } };
                                setHospitalBranding(updated);
                                await supabase.from("hospital_branding").upsert([{ hospital: h, is_trial: newTrial }], { onConflict: "hospital" });
                                logAudit(isTrial ? "HOSPITAL_TRIAL_REMOVED" : "HOSPITAL_TRIAL_SET", { hospital: h });
                              }}
                                style={{ width: 36, height: 20, borderRadius: 10, background: isTrial ? C.amber : C.border, cursor: "pointer", position: "relative", transition: "background 0.2s", flexShrink: 0 }}>
                                <div style={{ position: "absolute", top: 3, left: isTrial ? 18 : 3, width: 14, height: 14, borderRadius: "50%", background: "white", transition: "left 0.2s" }} />
                              </div>
                            </div>
                            {hospitalBranding[h]?.salesforceAccountId && (
                              (() => {
                                const synced = allEntriesFull.filter(e => e.hospital === h && e.sf_synced_at).length;
                                const unsynced = allEntriesFull.filter(e => e.hospital === h && !e.sf_synced_at).length;
                                const isSyncing = sfSyncing[h]?.status === "syncing";
                                const isDone = sfSyncing[h]?.status === "done";
                                return (
                                  <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 3, flexShrink: 0 }}>
                                    <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight }}>
                                      <span style={{ color: C.green }}>{synced} synced</span>
                                      {unsynced > 0 && <span style={{ color: C.amber }}> · {unsynced} pending</span>}
                                    </div>
                                    <button
                                      disabled={isSyncing || unsynced === 0}
                                      onClick={async () => {
                                        const unsyncedSessions = allEntriesFull.filter(e => e.hospital === h && !e.sf_synced_at);
                                        setSfSyncing(prev => ({ ...prev, [h]: { status: "syncing", count: 0 } }));
                                        let syncedCount = 0;
                                        for (const session of unsyncedSessions) {
                                          try {
                                            const res = await supabase.functions.invoke("salesforce-sync", { body: { session } });
                                            if (!res.error) {
                                              syncedCount++;
                                              // Update local state to reflect sync
                                              setAllEntriesFull(prev => prev.map(e => e.id === session.id ? { ...e, sf_synced_at: new Date().toISOString() } : e));
                                              setSfSyncing(prev => ({ ...prev, [h]: { status: "syncing", count: syncedCount } }));
                                            }
                                          } catch (e) { console.warn("SF sync failed for session", session.id, e); }
                                        }
                                        setSfSyncing(prev => ({ ...prev, [h]: { status: "done", count: syncedCount } }));
                                        setTimeout(() => setSfSyncing(prev => { const n = { ...prev }; delete n[h]; return n; }), 4000);
                                      }}
                                      style={{ background: isDone ? C.greenLight : unsynced === 0 ? C.surfaceAlt : C.primaryLight, border: `1px solid ${isDone ? C.green : unsynced === 0 ? C.border : C.primary}33`, borderRadius: 6, padding: "4px 10px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: isDone ? C.green : unsynced === 0 ? C.inkFaint : C.primary, cursor: isSyncing || unsynced === 0 ? "not-allowed" : "pointer", letterSpacing: "0.04em" }}>
                                      {isSyncing
                                        ? `↑ ${sfSyncing[h].count}/${unsynced}`
                                        : isDone
                                        ? `✓ ${sfSyncing[h].count} SYNCED`
                                        : unsynced === 0
                                        ? "✓ ALL SYNCED"
                                        : `↑ SYNC ${unsynced} TO SF`}
                                    </button>
                                  </div>
                                );
                              })()
                            )}
                            <button onClick={() => setConfiguringHospital(configuringHospital === h ? null : h)}
                              style={{ background: configuringHospital === h ? C.primary : "none", border: `1px solid ${configuringHospital === h ? C.primary : C.border}`, borderRadius: 6, padding: "4px 12px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: configuringHospital === h ? "white" : C.inkLight, cursor: "pointer", letterSpacing: "0.04em", flexShrink: 0 }}>
                              {configuringHospital === h ? "DONE" : "CONFIGURE"}
                            </button>
                          </div>
                        </div>
                        {/* Inline config panel — renders immediately below this hospital */}
                        {configuringHospital === h && (() => {
                          const hospital = h;
                          const b = hospitalBranding[hospital] || {};
                      return (
                        <div style={{ background: C.surface, border: `2px solid ${C.primary}44`, borderRadius: 12, padding: 24, marginTop: 4 }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18 }}>
                            <div>
                              <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, letterSpacing: "0.1em", marginBottom: 2 }}>CONFIGURING</div>
                              <div style={{ fontSize: 15, fontWeight: 500, color: C.ink }}>{hospital}</div>
                            </div>
                            <button onClick={() => setConfiguringHospital(null)} style={{ background: "none", border: "none", fontSize: 18, cursor: "pointer", color: C.inkLight }}>✕</button>
                          </div>

                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
                            {/* Left column */}
                            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>

                              {/* SF Account ID */}
                              <div>
                                <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", display: "block", marginBottom: 4 }}>SALESFORCE ACCOUNT ID</label>
                                <input type="text" placeholder="001PW00000sZNnS" value={b.salesforceAccountId || ""}
                                  style={{ width: "100%", background: C.bg, border: `1px solid ${b.salesforceAccountId ? C.primary + "66" : C.border}`, borderRadius: 6, padding: "7px 10px", fontSize: 12, color: C.ink, outline: "none", fontFamily: "'IBM Plex Mono', monospace" }}
                                  onChange={ev => setHospitalBranding(prev => ({ ...prev, [hospital]: { ...prev[hospital], salesforceAccountId: ev.target.value } }))} />
                                {b.salesforceAccountId && <div style={{ fontSize: 9, color: C.primary, marginTop: 3, fontFamily: "'IBM Plex Mono', monospace" }}>✓ MAPPED TO SALESFORCE</div>}
                                {!b.salesforceAccountId && (
                                  <div style={{ marginTop: 6 }}>
                                    {!sfSuggestions[hospital] ? (
                                      <button onClick={async () => {
                                        const words = hospital.toLowerCase().split(' ').filter(w => w.length > 3);
                                        const { data: results } = await supabase.from('salesforce_accounts').select('id, name').ilike('name', `%${words[0] || hospital}%`).limit(8);
                                        setSfSuggestions(prev => ({ ...prev, [hospital]: results || [] }));
                                      }} style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, background: "none", border: "none", cursor: "pointer", padding: 0, letterSpacing: "0.05em" }}>
                                        🔍 FIND IN SALESFORCE
                                      </button>
                                    ) : sfSuggestions[hospital].length === 0 ? (
                                      <div style={{ fontSize: 10, color: C.inkFaint }}>No matches — enter ID manually</div>
                                    ) : (
                                      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 4 }}>
                                        <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.06em" }}>SELECT MATCH:</div>
                                        {sfSuggestions[hospital].map((s: any) => (
                                          <button key={s.id} onClick={() => { setHospitalBranding(prev => ({ ...prev, [hospital]: { ...prev[hospital], salesforceAccountId: s.id } })); setSfSuggestions(prev => ({ ...prev, [hospital]: [] })); }}
                                            style={{ background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 6, padding: "5px 10px", fontSize: 11, color: C.ink, cursor: "pointer", textAlign: "left" }}>
                                            <span style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.primary }}>{s.id}</span> — {s.name}
                                          </button>
                                        ))}
                                        <button onClick={() => setSfSuggestions(prev => ({ ...prev, [hospital]: undefined }))} style={{ fontSize: 9, color: C.inkFaint, background: "none", border: "none", cursor: "pointer", textAlign: "left", padding: 0 }}>✕ clear</button>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>

                              {/* Logo URL */}
                              <div>
                                <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", display: "block", marginBottom: 4 }}>LOGO URL</label>
                                <input type="text" placeholder="https://example.com/logo.png" value={b.logoUrl || ""}
                                  style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 6, padding: "7px 10px", fontSize: 12, color: C.ink, outline: "none" }}
                                  onChange={ev => setHospitalBranding(prev => ({ ...prev, [hospital]: { ...prev[hospital], logoUrl: ev.target.value } }))} />
                                {b.logoUrl && <img src={b.logoUrl} alt={hospital} style={{ height: 28, maxWidth: 120, objectFit: "contain", borderRadius: 4, border: `1px solid ${C.border}`, padding: 4, background: "white", marginTop: 6 }} onError={e => e.target.style.display = "none"} />}
                              </div>

                              {/* Shared Account */}
                              <div>
                                <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>SHARED ACCOUNT</div>
                                <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
                                  <div onClick={() => setHospitalBranding(prev => ({ ...prev, [hospital]: { ...prev[hospital], isShared: !b.isShared } }))}
                                    style={{ width: 36, height: 20, borderRadius: 10, background: b.isShared ? C.primary : C.border, cursor: "pointer", position: "relative", transition: "background 0.2s", flexShrink: 0 }}>
                                    <div style={{ position: "absolute", top: 3, left: b.isShared ? 18 : 3, width: 14, height: 14, borderRadius: "50%", background: "white", transition: "left 0.2s" }} />
                                  </div>
                                  <span style={{ fontSize: 12, color: C.ink }}>{b.isShared ? "Shared — all reps see each other's sessions" : "Not shared"}</span>
                                </label>
                              </div>

                              {/* Dashboard Metrics */}
                              <div>
                                <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>DASHBOARD METRICS</div>
                                <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                                  {getMetrics(hospital).map(m => {
                                    const enabled = b.enabledMetrics ? b.enabledMetrics.includes(m.id) : true;
                                    return (
                                      <label key={m.id} style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                                        <input type="checkbox" checked={enabled} onChange={() => {
                                          const allIds = getMetrics(hospital).map(x => x.id);
                                          const current = b.enabledMetrics || allIds;
                                          const next = current.includes(m.id) ? current.filter(x => x !== m.id) : [...current, m.id];
                                          setHospitalBranding(prev => ({ ...prev, [hospital]: { ...prev[hospital], enabledMetrics: next.length === allIds.length ? null : next } }));
                                        }} style={{ accentColor: C.primary, width: 13, height: 13, cursor: "pointer" }} />
                                        <span style={{ fontSize: 12, color: enabled ? C.ink : C.inkFaint }}>{m.label}</span>
                                      </label>
                                    );
                                  })}
                                </div>
                              </div>

                              {/* Copy to another hospital */}
                              <div style={{ paddingTop: 12, borderTop: `1px solid ${C.border}` }}>
                                <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>COPY TO ANOTHER HOSPITAL</div>
                                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                  <select value={copyBrandingTo || ""} onChange={ev => setCopyBrandingTo(ev.target.value || null)}
                                    style={{ flex: 1, background: C.bg, border: `1px solid ${C.border}`, borderRadius: 6, padding: "7px 10px", fontSize: 12, color: C.ink, outline: "none" }}>
                                    <option value="">Select hospital...</option>
                                    {[...new Set(allEntriesFull.map(e => e.hospital).filter(Boolean))].sort().filter(hh => hh !== hospital).map(hh => <option key={hh} value={hh}>{hh}</option>)}
                                  </select>
                                  <button onClick={() => { if (!copyBrandingTo) return; setHospitalBranding(prev => ({ ...prev, [copyBrandingTo]: { ...prev[copyBrandingTo], logoUrl: b.logoUrl, accentColor: b.accentColor, secondaryColor: b.secondaryColor, tertiaryColor: b.tertiaryColor, textColor: b.textColor, coverColor: b.coverColor } })); setCopyBrandingTo(null); alert(`Branding copied to ${copyBrandingTo}. Save to persist.`); }}
                                    disabled={!copyBrandingTo}
                                    style={{ background: copyBrandingTo ? C.primary : C.surfaceAlt, border: "none", borderRadius: 6, padding: "7px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: copyBrandingTo ? "white" : C.inkFaint, cursor: copyBrandingTo ? "pointer" : "not-allowed", letterSpacing: "0.05em", flexShrink: 0 }}>
                                    COPY
                                  </button>
                                </div>
                              </div>
                            </div>

                            {/* Right column — colors */}
                            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                              {[
                                ["PRIMARY COLOR", "accentColor", "#4a6f7a"],
                                ["SECONDARY COLOR", "secondaryColor", "#7C5366"],
                                ["TERTIARY COLOR", "tertiaryColor", "#3a7d5c"],
                                ["TEXT COLOR", "textColor", "#2a2624"],
                                ["COVER COLOR", "coverColor", "#4F6E77"],
                              ].map(([label, key, def]) => (
                                <div key={key}>
                                  <label style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", display: "block", marginBottom: 4 }}>{label}</label>
                                  <input type="color" value={b[key] || def}
                                    style={{ width: 44, height: 36, borderRadius: 6, border: `1px solid ${C.border}`, cursor: "pointer", padding: 2 }}
                                    onChange={ev => setHospitalBranding(prev => ({ ...prev, [hospital]: { ...prev[hospital], [key]: ev.target.value } }))} />
                                </div>
                              ))}
                            </div>
                          </div>

                          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 20, paddingTop: 16, borderTop: `1px solid ${C.border}` }}>
                            <button onClick={() => setConfiguringHospital(null)}
                              style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 18px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer" }}>
                              CANCEL
                            </button>
                            <button onClick={async () => {
                              const row = {
                                hospital,
                                logo_url: b.logoUrl || null,
                                accent_color: b.accentColor || null,
                                secondary_color: b.secondaryColor || null,
                                tertiary_color: b.tertiaryColor || null,
                                text_color: b.textColor || null,
                                cover_color: b.coverColor || null,
                                is_trial: b.isTrial || false,
                                enabled_metrics: b.enabledMetrics || null,
                                is_shared: b.isShared || false,
                                salesforce_account_id: b.salesforceAccountId || null,
                              };
                              const { error } = await supabase.from("hospital_branding").upsert([row], { onConflict: "hospital" });
                              if (error) { alert("Save failed: " + error.message); return; }
                              setConfiguringHospital(null);
                            }}
                              style={{ background: C.primary, border: "none", borderRadius: 8, padding: "9px 20px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.06em" }}>
                              SAVE CONFIGURATION
                            </button>
                          </div>
                        </div>
                        );
                      })()}
                      </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* ── AUDIT LOG SECTION ── */}
            {/* ── AUTO REPORTS SECTION ── */}
            {adminSection === "auto_reports" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>

                {/* Header + new button */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <div>
                    <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 4 }}>AUTO REPORTS</div>
                    <p style={{ fontSize: 13, color: C.inkMid, margin: 0 }}>Schedule compliance reports (PDF, Excel raw data, or both) to be emailed automatically.</p>
                  </div>
                  <button onClick={() => { setScheduleForm({ name: "", hospitals: [], recipients: "", frequency: "monthly", dayOfMonth: "1", dayOfWeek: "1", sendHour: "9", period: "30d", attachments: "pdf", metrics: ["matt_applied","wedges_applied","turning_criteria","matt_proper","wedges_in_room","wedge_offload","air_supply"] }); setEditingScheduleId(null); setShowNewSchedule(true); }}
                    style={{ background: C.primary, border: "none", borderRadius: 8, padding: "10px 18px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.05em", flexShrink: 0 }}>
                    + NEW REPORT
                  </button>
                </div>

                {/* New/Edit schedule form */}
                {showNewSchedule && (
                  <div style={{ background: C.surface, border: `2px solid ${C.primary}33`, borderRadius: 12, padding: 24 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                      <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.primary, letterSpacing: "0.1em" }}>{editingScheduleId ? "EDIT SCHEDULED REPORT" : "NEW SCHEDULED REPORT"}</div>
                      <button onClick={() => { setShowNewSchedule(false); setEditingScheduleId(null); }} style={{ background: "none", border: "none", fontSize: 16, cursor: "pointer", color: C.inkLight }}>✕</button>
                    </div>

                    {/* Name */}
                    <div style={{ marginBottom: 14 }}>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>REPORT NAME</label>
                      <input value={scheduleForm.name} onChange={e => setScheduleForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Monthly ICU Compliance — St. Mary's"
                        style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 12px", fontSize: 13, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif", boxSizing: "border-box" }} />
                    </div>

                    {/* Hospital multi-select */}
                    <div style={{ marginBottom: 14 }}>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>HOSPITALS ({scheduleForm.hospitals.length} selected)</label>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                        {scheduleForm.hospitals.map(h => (
                          <div key={h} style={{ display: "flex", alignItems: "center", gap: 4, background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 6, padding: "3px 10px" }}>
                            <span style={{ fontSize: 11, color: C.primary }}>{h}</span>
                            <button onClick={() => setScheduleForm(f => ({ ...f, hospitals: f.hospitals.filter(x => x !== h) }))}
                              style={{ background: "none", border: "none", cursor: "pointer", color: C.primary, fontSize: 13, lineHeight: 1, padding: 0 }}>✕</button>
                          </div>
                        ))}
                      </div>
                      <select value="" onChange={e => { const h = e.target.value; if (h && !scheduleForm.hospitals.includes(h)) setScheduleForm(f => ({ ...f, hospitals: [...f.hospitals, h] })); }}
                        style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", fontSize: 12, color: C.inkMid, outline: "none", cursor: "pointer", width: "100%" }}>
                        <option value="">+ Add hospital...</option>
                        {[...new Set(allEntriesFull.map(e => e.hospital).filter(Boolean))].sort()
                          .filter(h => !scheduleForm.hospitals.includes(h))
                          .map(h => <option key={h} value={h}>{h}</option>)}
                      </select>
                    </div>

                    {/* Recipients */}
                    <div style={{ marginBottom: 14 }}>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>RECIPIENT EMAILS (comma-separated)</label>
                      <input value={scheduleForm.recipients} onChange={e => setScheduleForm(f => ({ ...f, recipients: e.target.value }))} placeholder="nurse@hospital.com, director@hospital.com"
                        style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 12px", fontSize: 13, color: C.ink, outline: "none", fontFamily: "'IBM Plex Sans', sans-serif", boxSizing: "border-box" }} />
                    </div>

                    {/* Frequency + Period row */}
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 12, marginBottom: 20 }}>
                      <div>
                        <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>FREQUENCY</label>
                        <select value={scheduleForm.frequency} onChange={e => setScheduleForm(f => ({ ...f, frequency: e.target.value }))}
                          style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", fontSize: 12, color: C.ink, outline: "none" }}>
                          <option value="daily">Daily</option>
                          <option value="weekly">Weekly</option>
                          <option value="monthly">Monthly</option>
                        </select>
                      </div>
                      {scheduleForm.frequency === "weekly" && (
                        <div>
                          <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>DAY OF WEEK</label>
                          <select value={scheduleForm.dayOfWeek} onChange={e => setScheduleForm(f => ({ ...f, dayOfWeek: e.target.value }))}
                            style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", fontSize: 12, color: C.ink, outline: "none" }}>
                            {["Monday","Tuesday","Wednesday","Thursday","Friday"].map((d, i) => <option key={d} value={String(i+1)}>{d}</option>)}
                          </select>
                        </div>
                      )}
                      {scheduleForm.frequency === "monthly" && (
                        <div>
                          <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>DAY OF MONTH</label>
                          <select value={scheduleForm.dayOfMonth} onChange={e => setScheduleForm(f => ({ ...f, dayOfMonth: e.target.value }))}
                            style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", fontSize: 12, color: C.ink, outline: "none" }}>
                            {[1,2,3,4,5,6,7,8,10,14,15,20,25,28].map(d => <option key={d} value={String(d)}>{d}{d===1?"st":d===2?"nd":d===3?"rd":"th"}</option>)}
                          </select>
                        </div>
                      )}
                      <div>
                        <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>SEND HOUR (ET)</label>
                        <select value={scheduleForm.sendHour} onChange={e => setScheduleForm(f => ({ ...f, sendHour: e.target.value }))}
                          style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 12px", fontSize: 12, color: C.ink, outline: "none" }}>
                          {Array.from({ length: 24 }).map((_, h) => {
                            const ampm = h === 0 ? "12 AM" : h < 12 ? `${h} AM` : h === 12 ? "12 PM" : `${h-12} PM`;
                            return <option key={h} value={String(h)}>{ampm}</option>;
                          })}
                        </select>
                      </div>
                      <div>
                        <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>REPORT PERIOD</label>
                        <select value={scheduleForm.period} onChange={e => setScheduleForm(f => ({ ...f, period: e.target.value }))}
                          style={{ width: "100%", background: C.surface, border: `1px solid ${C.border}`, padding: "8px 12px", borderRadius: 8, fontSize: 12, color: C.ink, outline: "none" }}>
                          <option value="7d">Last 7 days</option>
                          <option value="30d">Last 30 days</option>
                          <option value="mtd">Month to date</option>
                          <option value="prev_month">Previous month</option>
                          <option value="all">All time</option>
                        </select>
                      </div>
                    </div>

                    {/* Attachments: PDF report, Excel raw data, or both */}
                    <div style={{ marginBottom: 20 }}>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>ATTACHMENTS</label>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                        {[["pdf", "PDF report"], ["xlsx", "Excel raw data"], ["both", "PDF + Excel"]].map(([val, lbl]) => {
                          const on = (scheduleForm.attachments || "pdf") === val;
                          return (
                            <button key={val} type="button" onClick={() => setScheduleForm(f => ({ ...f, attachments: val }))}
                              style={{ padding: "8px 14px", borderRadius: 8, fontSize: 12, cursor: "pointer", border: `1px solid ${on ? C.primary : C.border}`, background: on ? C.primaryLight : C.surface, color: on ? C.primary : C.inkMid, fontWeight: on ? 600 : 400 }}>
                              {lbl}
                            </button>
                          );
                        })}
                      </div>
                      {(scheduleForm.attachments === "xlsx" || scheduleForm.attachments === "both") && (
                        <div style={{ fontSize: 11, color: C.inkLight, marginTop: 6, lineHeight: 1.5 }}>
                          The Excel file has a Summary sheet, every audit for the period (Raw Sessions), and every bed from Per Bed audits.
                          {scheduleForm.frequency === "monthly" && scheduleForm.period !== "prev_month" && " Tip: for a monthly send, choose \"Previous month\" as the report period to get one full calendar month."}
                        </div>
                      )}
                    </div>

                    {/* Metrics to include in PDF */}
                    <div style={{ marginBottom: 20 }}>
                      <label style={{ display: "block", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 8 }}>
                        METRICS TO INCLUDE ({(scheduleForm.metrics || []).length} of 7)
                      </label>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8, padding: "12px 14px", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8 }}>
                        {[
                          { id: "matt_applied",     label: "Matt Applied" },
                          { id: "wedges_applied",   label: "Wedges Applied" },
                          { id: "turning_criteria", label: "Turning & Repositioning" },
                          { id: "matt_proper",      label: "Matt Applied Properly" },
                          { id: "wedges_in_room",   label: "Wedges in Room" },
                          { id: "wedge_offload",    label: "Proper Wedge Offloading" },
                          { id: "air_supply",       label: "Air Supply in Room" },
                        ].map(m => {
                          const checked = (scheduleForm.metrics || []).includes(m.id);
                          return (
                            <label key={m.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: C.ink, cursor: "pointer", userSelect: "none" }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  setScheduleForm(f => {
                                    const cur = f.metrics || [];
                                    const next = cur.includes(m.id) ? cur.filter(x => x !== m.id) : [...cur, m.id];
                                    return { ...f, metrics: next };
                                  });
                                }}
                                style={{ accentColor: C.primary, cursor: "pointer" }}
                              />
                              {m.label}
                            </label>
                          );
                        })}
                      </div>
                      {(scheduleForm.metrics || []).length === 0 && (
                        <div style={{ fontSize: 11, color: C.amber || "#8a6a2a", marginTop: 6 }}>
                          Select at least one metric, or all metrics will be included by default.
                        </div>
                      )}
                    </div>

                    <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
                      <button onClick={() => setShowNewSchedule(false)}
                        style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 18px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer" }}>
                        CANCEL
                      </button>
                      <button disabled={scheduleSaving || !scheduleForm.name || scheduleForm.hospitals.length === 0 || !scheduleForm.recipients} onClick={async () => {
                        setScheduleSaving(true);
                        const payload = {
                          name: scheduleForm.name,
                          hospitals: scheduleForm.hospitals,
                          recipients: scheduleForm.recipients.split(",").map(e => e.trim()).filter(Boolean),
                          frequency: scheduleForm.frequency,
                          day_of_month: scheduleForm.frequency === "monthly" ? parseInt(scheduleForm.dayOfMonth) : null,
                          day_of_week: scheduleForm.frequency === "weekly" ? parseInt(scheduleForm.dayOfWeek) : null,
                          send_hour: parseInt(scheduleForm.sendHour) || 9,
                          period: scheduleForm.period,
                          attachments: scheduleForm.attachments || "pdf",
                          metrics: scheduleForm.metrics && scheduleForm.metrics.length > 0 ? scheduleForm.metrics : null,
                        };
                        if (editingScheduleId) {
                          const { data, error } = await supabase.from("report_schedules").update(payload).eq("id", editingScheduleId).select().single();
                          setScheduleSaving(false);
                          if (!error && data) {
                            setReportSchedules(prev => prev.map(s => s.id === editingScheduleId ? data : s));
                            setShowNewSchedule(false);
                            setEditingScheduleId(null);
                            await logAudit("REPORT_SCHEDULE_UPDATED", { name: scheduleForm.name });
                          } else {
                            alert("Failed to update: " + (error?.message || "Unknown error"));
                          }
                        } else {
                          const { data, error } = await supabase.from("report_schedules").insert([{ ...payload, is_active: true, created_by: user?.email }]).select().single();
                          setScheduleSaving(false);
                          if (!error && data) {
                            setReportSchedules(prev => [data, ...prev]);
                            setShowNewSchedule(false);
                            await logAudit("REPORT_SCHEDULE_CREATED", { name: scheduleForm.name, hospitals: scheduleForm.hospitals });
                          } else {
                            alert("Failed to save: " + (error?.message || "Unknown error"));
                          }
                        }
                      }}
                        style={{ background: scheduleSaving ? C.border : C.primary, border: "none", borderRadius: 8, padding: "10px 20px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: scheduleSaving ? "not-allowed" : "pointer", letterSpacing: "0.05em" }}>
                        {scheduleSaving ? "SAVING..." : editingScheduleId ? "UPDATE SCHEDULE" : "SAVE SCHEDULE"}
                      </button>
                    </div>
                  </div>
                )}

                {/* Schedule list */}
                {reportSchedules.length === 0 && !showNewSchedule && (
                  <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: 40, textAlign: "center" }}>
                    <div style={{ fontSize: 32, marginBottom: 12 }}>📬</div>
                    <div style={{ fontSize: 15, fontWeight: 500, color: C.ink, marginBottom: 8 }}>No scheduled reports yet</div>
                    <div style={{ fontSize: 13, color: C.inkMid }}>Create a schedule to automatically send compliance PDFs to external recipients.</div>
                  </div>
                )}

                {reportSchedules.map(sched => {
                  const sendHour = sched.send_hour ?? 9;
                  const hourLabel = sendHour === 0 ? "12 AM" : sendHour < 12 ? `${sendHour} AM` : sendHour === 12 ? "12 PM" : `${sendHour-12} PM`;
                  const freqLabel = sched.frequency === "daily"
                    ? `Daily · ${hourLabel} ET`
                    : sched.frequency === "weekly"
                      ? `Weekly · ${["","Mon","Tue","Wed","Thu","Fri"][sched.day_of_week] || ""} · ${hourLabel} ET`
                      : `Monthly · ${sched.day_of_month}${sched.day_of_month===1?"st":sched.day_of_month===2?"nd":sched.day_of_month===3?"rd":"th"} · ${hourLabel} ET`;
                  const periodLabel = { "7d":"Last 7 days","30d":"Last 30 days","mtd":"Month to date","prev_month":"Previous month","all":"All time" }[sched.period] || sched.period;
                  const attachLabel = { pdf: "PDF", xlsx: "Excel raw data", both: "PDF + Excel" }[sched.attachments || "pdf"];
                  const lastSent = sched.last_sent ? new Date(sched.last_sent).toLocaleDateString("en-US", { month:"short", day:"numeric", year:"numeric" }) : "Never sent";

                  return (
                    <div key={sched.id} style={{ background: C.surface, border: `1px solid ${sched.is_active ? C.border : C.border}`, borderRadius: 12, padding: "20px 24px", opacity: sched.is_active ? 1 : 0.6 }}>
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                            <div style={{ fontSize: 14, fontWeight: 500, color: C.ink }}>{sched.name}</div>
                            {!sched.is_active && <span style={{ fontSize: 9, background: C.surfaceAlt, color: C.inkLight, borderRadius: 6, padding: "1px 8px", fontFamily: "'IBM Plex Mono', monospace" }}>PAUSED</span>}
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                            {(sched.hospitals || []).map(h => (
                              <span key={h} style={{ background: C.primaryLight, color: C.primary, borderRadius: 6, padding: "2px 10px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace" }}>{h}</span>
                            ))}
                          </div>
                          <div style={{ fontSize: 11, color: C.inkLight, display: "flex", flexWrap: "wrap", gap: 16 }}>
                            <span>📅 {freqLabel}</span>
                            <span>📊 {periodLabel}</span>
                            <span>📎 {attachLabel}</span>
                            <span>📨 {(sched.recipients || []).join(", ")}</span>
                            <span style={{ color: sched.last_sent ? C.green : C.inkFaint }}>✉ Last sent: {lastSent}</span>
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                          {/* Edit */}
                          <button onClick={() => {
                            setScheduleForm({
                              name: sched.name,
                              hospitals: sched.hospitals || [],
                              recipients: (sched.recipients || []).join(", "),
                              frequency: sched.frequency || "monthly",
                              dayOfMonth: sched.day_of_month?.toString() || "1",
                              dayOfWeek: sched.day_of_week?.toString() || "1",
                              sendHour: sched.send_hour != null ? String(sched.send_hour) : "9",
                              period: sched.period || "30d",
                              attachments: sched.attachments || "pdf",
                              metrics: sched.metrics || ["matt_applied","wedges_applied","turning_criteria","matt_proper","wedges_in_room","wedge_offload","air_supply"],
                            });
                            setEditingScheduleId(sched.id);
                            setShowNewSchedule(true);
                          }}
                            style={{ background: C.surfaceAlt, border: `1px solid ${C.border}`, borderRadius: 8, padding: "6px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer" }}>
                            EDIT
                          </button>
                          {/* Send now */}
                          <button disabled={scheduleSending === sched.id} onClick={async () => {
                            setScheduleSending(sched.id);
                            try {
                              const res = await supabase.functions.invoke("send-scheduled-reports", { body: { scheduleId: sched.id, preview: false } });
                              if (res.error) throw new Error(res.error.message);
                              alert(`Report sent to ${(sched.recipients || []).join(", ")}`);
                              const { data: updated } = await supabase.from("report_schedules").select("*").order("created_at", { ascending: false });
                              setReportSchedules(updated || []);
                            } catch (err) {
                              alert("Send failed: " + err.message);
                            } finally {
                              setScheduleSending(null);
                            }
                          }}
                            style={{ background: C.primaryLight, border: `1px solid ${C.primary}33`, borderRadius: 8, padding: "6px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, cursor: scheduleSending === sched.id ? "not-allowed" : "pointer" }}>
                            {scheduleSending === sched.id ? "SENDING..." : "SEND NOW"}
                          </button>
                          {/* Pause/resume */}
                          <button onClick={async () => {
                            const { error } = await supabase.from("report_schedules").update({ is_active: !sched.is_active }).eq("id", sched.id);
                            if (!error) setReportSchedules(prev => prev.map(s => s.id === sched.id ? { ...s, is_active: !s.is_active } : s));
                          }}
                            style={{ background: C.surfaceAlt, border: `1px solid ${C.border}`, borderRadius: 8, padding: "6px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer" }}>
                            {sched.is_active ? "PAUSE" : "RESUME"}
                          </button>
                          {/* Delete */}
                          <button onClick={async () => {
                            if (!window.confirm(`Delete schedule "${sched.name}"?`)) return;
                            await supabase.from("report_schedules").delete().eq("id", sched.id);
                            setReportSchedules(prev => prev.filter(s => s.id !== sched.id));
                            await logAudit("REPORT_SCHEDULE_DELETED", { name: sched.name });
                          }}
                            style={{ background: C.redLight, border: `1px solid ${C.red}44`, borderRadius: 8, padding: "6px 14px", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.red, cursor: "pointer" }}>
                            DELETE
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {adminSection === "audit" && (
              <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "24px" }}>
                <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 10, color: C.inkLight, letterSpacing: "0.1em", marginBottom: 16 }}>AUDIT LOG · {auditLog.length} EVENTS</div>
                {auditLog.length === 0 ? (
                  <div style={{ fontSize: 13, color: C.inkLight, padding: "20px 0" }}>No audit events recorded yet.</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {auditLog.map(log => {
                      const actionColors = {
                        SESSION_CREATED: C.green, SESSION_EDITED: C.amber, SESSION_DELETED: C.red,
                        USER_DEACTIVATED: C.red, USER_REACTIVATED: C.green, PASSWORD_RESET_SENT: C.primary,
                        ALL_SESSIONS_DELETED: C.red,
                        DELETION_REQUESTED: C.amber, DELETION_APPROVED: C.red, DELETION_DENIED: C.green,
                      };
                      const actionLabels = {
                        SESSION_CREATED: "Session Created", SESSION_EDITED: "Session Edited",
                        SESSION_DELETED: "Session Deleted", USER_DEACTIVATED: "User Deactivated",
                        USER_REACTIVATED: "User Reactivated", PASSWORD_RESET_SENT: "Password Reset Sent",
                        ALL_SESSIONS_DELETED: "All Sessions Deleted",
                        DELETION_REQUESTED: "Deletion Requested", DELETION_APPROVED: "Deletion Approved", DELETION_DENIED: "Deletion Denied",
                      };
                      const color = actionColors[log.action] || C.inkLight;
                      const label = actionLabels[log.action] || log.action;
                      const details = log.details || {};
                      return (
                        <div key={log.id} style={{ display: "flex", gap: 12, padding: "10px 14px", background: C.bg, borderRadius: 8, borderLeft: `3px solid ${color}` }}>
                          <div style={{ flex: 1 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <span style={{ fontSize: 12, fontWeight: 600, color }}>{label}</span>
                              {details.hospital && <span style={{ fontSize: 11, color: C.inkMid }}>· {details.hospital}</span>}
                              {details.date && <span style={{ fontSize: 11, color: C.inkLight }}>· {details.date}</span>}
                              {log.target_user && <span style={{ fontSize: 11, background: C.primaryLight, color: C.primary, borderRadius: 10, padding: "1px 8px" }}>{log.target_user}</span>}
                            </div>
                            <div style={{ fontSize: 11, color: C.inkLight, marginTop: 3, fontFamily: "'IBM Plex Mono', monospace" }}>
                              by {log.performed_by} · {formatTimestamp(log.created_at)}
                            </div>
                            {log.action === "SESSION_EDITED" && details.changed && Object.keys(details.changed).length > 0 && (
                              <div style={{ marginTop: 6, fontSize: 11, color: C.inkLight }}>
                                Changed: {Object.entries(details.changed).map(([k, v]) => (
                                  <span key={k} style={{ marginRight: 8, background: C.amberLight, borderRadius: 4, padding: "1px 6px", color: C.amber }}>
                                    {k}: "{String(v.from)}" → "{String(v.to)}"
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── PWA INSTALL BANNER ────────────────────────────────────────────── */}
      {showInstallBanner && !installDismissed && !isInStandaloneMode() && (
        <div style={{ position: "fixed", bottom: 72, left: 12, right: 12, zIndex: 900, maxWidth: 480, margin: "0 auto" }}>
          <div style={{ background: C.surface, border: `1px solid ${C.primary}44`, borderRadius: 14, padding: "16px 18px", boxShadow: "0 8px 32px rgba(0,0,0,0.18)", display: "flex", alignItems: "flex-start", gap: 14 }}>
            <div style={{ width: 40, height: 40, borderRadius: 10, background: C.primaryLight, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <span style={{ fontSize: 20 }}>📲</span>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: C.ink, marginBottom: 3 }}>Add CareTrack to Home Screen</div>
              {isIOS()
                ? <div style={{ fontSize: 12, color: C.inkMid, lineHeight: 1.5 }}>
                    Tap <strong style={{ color: C.primary }}>Share</strong> then <strong style={{ color: C.primary }}>"Add to Home Screen"</strong> for instant one-tap access.
                  </div>
                : <div style={{ fontSize: 12, color: C.inkMid, lineHeight: 1.5 }}>
                    Install CareTrack for instant one-tap access — no app store needed.
                  </div>
              }
              {!isIOS() && pwaPrompt && (
                <button onClick={async () => {
                  pwaPrompt.prompt();
                  const { outcome } = await pwaPrompt.userChoice;
                  if (outcome === "accepted") {
                    setShowInstallBanner(false);
                    setInstallDismissed(true);
                    localStorage.setItem("caretrack_install_dismissed", "1");
                  }
                  setPwaPrompt(null);
                }} style={{ marginTop: 10, background: C.primary, border: "none", borderRadius: 7, padding: "7px 16px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.06em" }}>
                  INSTALL APP
                </button>
              )}
            </div>
            <button onClick={() => {
              setShowInstallBanner(false);
              setInstallDismissed(true);
              localStorage.setItem("caretrack_install_dismissed", "1");
            }} style={{ background: "none", border: "none", color: C.inkLight, cursor: "pointer", fontSize: 18, lineHeight: 1, padding: 2, flexShrink: 0 }}>✕</button>
          </div>
        </div>
      )}

      {/* ── ONBOARDING MODAL ───────────────────────────────────────────────── */}
      {showOnboarding && user && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.65)", zIndex: 1000, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
          <div style={{ background: C.surface, borderRadius: "20px 20px 0 0", maxWidth: 480, width: "100%", padding: "28px 24px 36px", boxShadow: "0 -8px 40px rgba(0,0,0,0.25)", maxHeight: "90vh", overflowY: "auto" }}>

            {/* Step dots */}
            <div style={{ display: "flex", justifyContent: "center", gap: 6, marginBottom: 24 }}>
              {[0, 1, 2, 3].map(i => (
                <div key={i} style={{ width: i === onboardingStep ? 20 : 6, height: 6, borderRadius: 3, background: i === onboardingStep ? C.primary : C.border, transition: "all 0.2s" }} />
              ))}
            </div>

            {/* ── STEP 0: WELCOME ── */}
            {onboardingStep === 0 && (
              <>
                <div style={{ fontSize: 40, marginBottom: 14, textAlign: "center" }}>👋</div>
                <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, marginBottom: 10, textAlign: "center" }}>Welcome to CareTrack</h2>
                <p style={{ fontSize: 14, color: C.inkMid, lineHeight: 1.7, marginBottom: 20, textAlign: "center" }}>Your tool for auditing bedside practice — pressure injury prevention and safe patient handling — across hospitals. Log an audit after every visit — your dashboard builds itself from there.</p>
                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 28 }}>
                  {[
                    ["📋", "Log Audit",  "Record compliance data after each visit"],
                    ["📊", "Dashboard",  "Trends, averages, and export tools"],
                    ["📁", "History",    "Browse and edit past sessions"],
                    ["🏆", "Performers", "Hospital and unit rankings"],
                  ].map(([icon, title, desc]) => (
                    <div key={title} style={{ display: "flex", alignItems: "center", gap: 14, padding: "12px 14px", background: C.bg, borderRadius: 10 }}>
                      <span style={{ fontSize: 22, flexShrink: 0 }}>{icon}</span>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>{title}</div>
                        <div style={{ fontSize: 12, color: C.inkLight, marginTop: 1 }}>{desc}</div>
                      </div>
                    </div>
                  ))}
                </div>
                <button onClick={() => setOnboardingStep(1)} style={{ width: "100%", background: C.primary, border: "none", borderRadius: 10, padding: "16px", fontSize: 13, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.08em" }}>
                  SHOW ME HOW →
                </button>
              </>
            )}

            {/* ── STEP 1: HOW TO LOG ── */}
            {onboardingStep === 1 && (
              <>
                <div style={{ fontSize: 40, marginBottom: 14, textAlign: "center" }}>📋</div>
                <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, marginBottom: 8, textAlign: "center" }}>Logging an audit</h2>
                <p style={{ fontSize: 13, color: C.inkMid, lineHeight: 1.6, marginBottom: 20, textAlign: "center" }}>Fill in these four things after every hospital visit.</p>
                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 28 }}>
                  {[
                    ["1", "Date",     "Today's date is filled in automatically — change it if logging retroactively."],
                    ["2", "Hospital", "Type or select the hospital name. CareTrack remembers hospitals you've used before."],
                    ["3", "Unit",     "Enter the unit or location. Previously used units appear as a quick-pick list."],
                    ["4", "Metrics",  "Use Per Bed mode to tap YES/NO for each metric per bed. Totals calculate automatically."],
                  ].map(([num, title, desc]) => (
                    <div key={num} style={{ display: "flex", gap: 14, padding: "14px", background: C.bg, borderRadius: 10 }}>
                      <div style={{ width: 28, height: 28, borderRadius: "50%", background: C.primary, color: "white", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "'IBM Plex Mono', monospace", fontSize: 13, fontWeight: 600, flexShrink: 0, marginTop: 1 }}>{num}</div>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600, color: C.ink, marginBottom: 3 }}>{title}</div>
                        <div style={{ fontSize: 12, color: C.inkMid, lineHeight: 1.6 }}>{desc}</div>
                      </div>
                    </div>
                  ))}
                </div>
                <div style={{ display: "flex", gap: 10 }}>
                  <button onClick={() => setOnboardingStep(0)} style={{ flex: 1, background: "none", border: `1px solid ${C.border}`, borderRadius: 10, padding: "14px", fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer" }}>← BACK</button>
                  <button onClick={() => setOnboardingStep(2)} style={{ flex: 2, background: C.primary, border: "none", borderRadius: 10, padding: "14px", fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.05em" }}>TRY IT NOW →</button>
                </div>
              </>
            )}

            {/* ── STEP 2: PRACTICE SESSION — BED GRID ── */}
            {onboardingStep === 2 && (
              <>
                <div style={{ marginBottom: 16 }}>
                  <div style={{ fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.primary, letterSpacing: "0.1em", marginBottom: 4 }}>PRACTICE SESSION</div>
                  <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 20, fontWeight: 400, marginBottom: 6 }}>Log your first audit</h2>
                  <p style={{ fontSize: 13, color: C.inkMid, lineHeight: 1.5 }}>Tap YES or NO for each metric on each bed. We'll delete this practice entry automatically when you're done.</p>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 16 }}>
                  <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px" }}>
                    <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 3 }}>DATE</div>
                    <div style={{ fontSize: 13, color: C.ink }}>{new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</div>
                  </div>
                  <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px" }}>
                    <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 3 }}>UNIT</div>
                    <div style={{ fontSize: 13, color: C.ink }}>Practice Unit</div>
                  </div>
                  <div style={{ gridColumn: "span 2", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 8, padding: "10px 12px" }}>
                    <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 3 }}>HOSPITAL</div>
                    <div style={{ fontSize: 13, color: C.ink }}>Practice Hospital</div>
                  </div>
                </div>
                <div style={{ marginBottom: 16 }}>
                  <BedGrid
                    metrics={METRICS}
                    beds={practiceBedGrid}
                    onChange={setPracticeBedGrid}
                    onAddBed={() => {
                      const n = practiceBedGrid.length + 1;
                      const b = createEmptyBed(METRICS, n);
                      b.room = String(n);
                      setPracticeBedGrid(prev => [...prev, b]);
                    }}
                    onRemoveBed={(idx) => setPracticeBedGrid(prev => prev.filter((_, i) => i !== idx))}
                  />
                </div>
                {practiceError && (
                  <div style={{ background: C.redLight, border: `1px solid ${C.red}33`, borderRadius: 8, padding: "10px 14px", fontSize: 13, color: C.red, marginBottom: 12 }}>{practiceError}</div>
                )}
                <div style={{ display: "flex", gap: 10 }}>
                  <button onClick={() => setOnboardingStep(1)} style={{ flex: 1, background: "none", border: `1px solid ${C.border}`, borderRadius: 10, padding: "14px", fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer" }}>← BACK</button>
                  <button disabled={practiceSaving} onClick={async () => {
                    const metricTotals = {};
                    METRICS.forEach(m => {
                      const active = practiceBedGrid.filter(b => isBedCounted(b) && !b[`${m.id}_na`]);
                      // Denominator = audited, eligible beds (same rule as BedGrid).
                      metricTotals[`${m.id}_den`] = active.length || null;
                      metricTotals[`${m.id}_num`] = active.reduce((s, b) => s + (b[`${m.id}_a`] === "1" || b[`${m.id}_a`] === 1 ? 1 : 0), 0) || null;
                    });
                    setPracticeError(null); setPracticeSaving(true);
                    const { data, error } = await supabase.from("sessions").insert([{
                      date: new Date().toISOString().slice(0, 10),
                      hospital: "Practice Hospital", location: "Practice Unit",
                      notes: "Onboarding practice session — will be deleted automatically.",
                      logged_by: userName, bed_data: practiceBedGrid, ...metricTotals,
                    }]).select().single();
                    setPracticeSaving(false);
                    if (error) { setPracticeError("Couldn't save. " + error.message); return; }
                    setPracticeSessionId(data.id);
                    setOnboardingStep(3);
                  }} style={{ flex: 2, background: C.primary, border: "none", borderRadius: 10, padding: "14px", fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: practiceSaving ? "not-allowed" : "pointer", letterSpacing: "0.05em", opacity: practiceSaving ? 0.7 : 1 }}>
                    {practiceSaving ? "SAVING…" : "SAVE AUDIT →"}
                  </button>
                </div>
              </>
            )}

            {/* ── STEP 3: SUCCESS ── */}
            {onboardingStep === 3 && (
              <>
                <div style={{ fontSize: 40, marginBottom: 14, textAlign: "center" }}>🎉</div>
                <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400, marginBottom: 10, textAlign: "center" }}>You've got it!</h2>
                <p style={{ fontSize: 14, color: C.inkMid, lineHeight: 1.7, marginBottom: 8, textAlign: "center" }}>Your practice audit was saved. Tap below to start logging real sessions — we'll delete the practice entry in the background.</p>
                <p style={{ fontSize: 12, color: C.inkLight, lineHeight: 1.6, marginBottom: 28, textAlign: "center" }}>You can revisit this guide anytime from the <strong>What's New</strong> button.</p>
                <button onClick={async () => {
                  setShowOnboarding(false);
                  localStorage.setItem("caretrack_onboarded", "true");
                  setShowChecklist(true);
                  setTab("log");
                  if (practiceSessionId) {
                    await supabase.from("sessions").delete().eq("id", practiceSessionId);
                    setEntries(prev => prev.filter(e => e.id !== practiceSessionId));
                  }
                }} style={{ width: "100%", background: C.primary, border: "none", borderRadius: 10, padding: "16px", fontSize: 13, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.08em" }}>
                  START LOGGING →
                </button>
              </>
            )}

          </div>
        </div>
      )}

      {/* ── CHANGELOG MODAL ────────────────────────────────────────────────── */}
      {showChangelog && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }} onClick={() => setShowChangelog(false)}>
          <div style={{ background: C.surface, borderRadius: 16, maxWidth: 540, width: "100%", padding: "36px 40px", boxShadow: "0 20px 60px rgba(0,0,0,0.3)", maxHeight: "80vh", overflowY: "auto" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 24 }}>
              <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 24, fontWeight: 400 }}>What's New</h2>
              <button onClick={() => setShowChangelog(false)} style={{ background: "none", border: "none", fontSize: 20, cursor: "pointer", color: C.inkLight }}>✕</button>
            </div>
            {[
              { version: "4.9", date: "December 2026", badge: "LATEST", items: [
                "Scheduled reports can now attach Excel raw data (every audit, every bed and a summary sheet), the PDF report, or both",
                "New report period for schedules: Previous month, covering the whole prior calendar month",
              ]},
              { version: "4.8", date: "December 2026", badge: null, items: [
                "PDF reports now include a 12-Month Trend: an at-a-glance roll-up across hospitals, then a card for each hospital with an overall compliance line and a month-by-month grid for every element",
                "PDF reports: Performance by Hospital now comes right after the Compliance Summary, on page 3",
              ]},
              { version: "4.7", date: "December 2026", badge: null, items: [
                "\"National average\" is now the National network average, with a note on the Dashboard and in PDF reports explaining it pools results from all participating hospitals nationwide, with rounded hospital, unit and audit counts",
                "Performers: the network average is now pooled across all audits, matching the Dashboard",
              ]},
              { version: "4.6", date: "December 2026", badge: null, items: [
                "CareTrack is now described as Bedside Practice Audits — covering pressure injury prevention and safe patient handling — across the app, reports and exports",
                "CareTrack now tells you when a new version is available — a banner at the top offers Reload, so a tab or installed app left open no longer keeps running old code after an update",
              ]},
              { version: "4.5", date: "December 2026", badge: null, items: [
                "Per Bed: a bed with nothing recorded is now treated as not audited and left out of the totals, the same as an N/A bed [Critical]",
                "Past Per Bed sessions recalculated: unused bed slots after the last answered bed, and sessions where no bed was answered, no longer count against compliance. Untouched beds between answered beds still count as NO — before ALL NO, leaving a bed untouched was how a fully non-compliant bed was recorded",
                "Per Bed: new ALL NO button records a bed where nothing was in place in one tap, so a fully non-compliant bed still counts",
                "Per Bed totals strip now shows how many beds are not audited and excluded",
                "PT Beds Audited now counts only beds that fed at least one metric — N/A beds, beds with every metric N/A, and not-audited beds are left out",
                "Fixed: Excel export failed for every user [Critical]",
                "Fixed: Excel summary totals now divide to the average shown beside them",
                "Fixed: PDF and Excel bed detail showed untouched beds as blank instead of their result; all three exports now show YES / NO / N/A per bed and mark not-audited beds",
                "Export errors now show the actual cause instead of a generic message",
                "Scheduled report emails now use the same pooled compliance math as the dashboard and the attached PDF, and include the Kaiser and Mayo metrics — the email body previously averaged session percentages and could disagree with its own attachment",
                "Scheduled report PDFs now show the most recent sessions in the session log and bed detail (they were picking sessions in effectively random order)",
                "PDF page numbers now count every page — long reports were labelled \"Page 5 of 6\" on page 6 of 9",
                "If a scheduled report's PDF can't be built, the email still goes out without the attachment instead of being skipped until the next due date",
              ]},
              { version: "4.4", date: "October 2026", badge: null, items: [
                "Dashboard unit filter now supports multiple units — tap any combination of units to pool them into one view; tap All to clear. Metric cards, trend chart, month-over-month and all exports (PPTX, PDF, Excel) reflect the selection",
                "Exports name the units in the report title and filename when a unit selection is active",
                "Fixed: a unit selected on the Dashboard was also silently filtering the History tab",
                "Switching hospitals or drilling in from Territory Overview now clears any previous unit selection",
              ]},
              { version: "4.3", date: "August 2026", badge: null, items: [
                "Unit names are now saved in one consistent form — every capitalisation and spacing variant a rep typed was previously stored as a separate unit, so a single ward's audits were split across several entries and its compliance rate was calculated from only a fraction of its sessions; one account had 65 spellings covering 27 real units [Critical]",
                "Dashboard and History unit filters no longer list the same ward several times over",
                "Invisible characters pasted or auto-inserted into a unit name (non-breaking spaces, zero-width spaces) are now stripped on save — these were undetectable on screen and produced two units that looked identical",
                "Typing a unit that already exists now snaps to the existing spelling instead of creating a new one",
                "Duplicate session detection now recognises a repeat visit regardless of how the unit was capitalised",
                "Merge Units — admins can consolidate unit spellings for any hospital, with variants detected automatically and a manual merge for shorthand like T4 into 4 Tower [Admin]",
                "What's New badge fixed — the app was checking against version 4.1 while 4.2 was the current release, so the 4.2 notes never announced themselves",
              ]},
              { version: "4.2", date: "August 2026", badge: null, items: [
                "Password reset accepts your code again — the app was binding each emailed code to the one browser that requested it, so a code requested on your phone and typed on your laptop was rejected as invalid, as was any code entered after your phone had cleared the app's stored data; codes now work from any device [Critical]",
                "Verification codes no longer rejected for users who never confirmed their email address — the app checked the code against only one of the four forms Supabase can issue it in, and the mismatch produced the same error as a wrong code, so the code looked invalid when it was correct [Critical]",
                "Reset errors now say what actually went wrong — a rejected code, an expired code and a rate limit all showed the same raw message, so there was no way to tell whether to retry, wait, or request a new code",
                "Resend now sends a new code without leaving the code screen — it previously sent you back a step, and users returning to their inbox often picked up the older email, whose code had already been invalidated by the new request",
                "Admin password reset replaced with reset instructions — the admin button sent a reset link, and hospital email scanners open those links automatically and burn the token before the user can use it, so it had stopped working; it now logs the request and shows the steps to pass on to the user",
              ]},
              { version: "4.1", date: "August 2026", badge: null, items: [
                "AI Summary works again — the dashboard's AI Clinical Analysis had been failing silently since mid-June because it was still calling an Anthropic model that was retired on 15 June 2026; every request came back rejected and the panel simply read \"Unable to generate summary\" [Critical]",
                "AI Summary now runs on a current generation model — noticeably more reliable with the percentages it is given, so trend and outlier statements match the underlying numbers, and it holds to the requested length and plain-paragraph format",
                "AI Summary now reports why it failed — the panel showed the same generic message whether the cause was a retired model, a rejected key, an exhausted balance or a rate limit, which made the outage impossible to diagnose from the app; the actual reason is now shown",
                "The Anthropic API key is no longer sent to the browser — the summary request now runs on the server, so the key is not readable in the page source",
                "Very wide date ranges no longer break the AI Summary — a full-year, all-region request could send more session data than the model accepts and would fail outright; the request is now capped at the most recent sessions in range and notes when it has trimmed",
              ]},
              { version: "4.0", date: "August 2026", badge: null, items: [
                "Rep Comparison chart no longer repeats the same rep — reps with more than one profile record (usually differing only in capitalisation or spacing) were each drawing their own bar and claiming the same sessions, so a rep with three records appeared three times with identical totals; all records for a person now resolve to one bar [Critical]",
                "Rep Comparison bars now re-sort correctly when switching between SESSIONS and PT BEDS — duplicate rep names were breaking the ordering, leaving bars in a scrambled sequence that didn't match their values",
                "Two different reps who share a first name and last initial (for example two David A's) now show their full names instead of an identical abbreviation",
                "All Regions rep count now counts people rather than profile records",
                "PDF Performance by Hospital page fixed — hospital names were being drawn twice, with the stray copy drifting further down the page for each hospital, leaving duplicate text scattered across the sheet [Critical]",
                "PDF hospital cards now wrap onto multiple rows instead of shrinking until the names overflowed and collided with the percentages — readable from two hospitals up to twenty-plus",
                "PDF comparison table column headers no longer break in the middle of words, and when every facility shares a prefix (for example Kaiser) the headers show just the distinguishing name with a note under the title",
                "PDF comparison table continues onto a second page when there are more than twelve hospitals, rather than compressing every column past legibility",
                "PowerPoint exports no longer end with a blank Per Bed Detail slide — a leftover block was adding a titled but empty slide to every deck [Critical]",
                "PowerPoint now includes the Kaiser metrics (Heel Boots, Turn Clock) that it had been silently dropping, so a Kaiser deck's percentages finally agree with the same report's PDF [Critical]",
                "PowerPoint compliance cards resize to fit the metric count — at nine metrics the cards previously ran off the right edge of the slide",
                "PowerPoint hospital chart labels are angled and scaled so twelve facility names stay readable, with the shared prefix moved to a note above the chart",
                "PowerPoint session log now fits the slide when hospital names wrap onto two lines, and includes the Kaiser and Mayo metric columns",
                "PDF and PowerPoint title pages now wrap the facility list instead of running it off the edge of the page — the roster wraps to three lines, adds a facility count, and collapses any remainder into a +N more",
                "Sessions are now attributed using the name on the user's profile rather than the one captured when they first signed up, so a rep who registered with only a first name no longer has their sessions filed under it [Critical]",
                "Reps whose name has since been corrected still see their full history — sessions are matched against every name the account has been known by, so nothing disappears while records are reconciled",
              ]},
              { version: "3.9", date: "August 2026", badge: null, items: [
                "Compliance percentages now pool patients across sessions instead of averaging each session's percentage — a metric where 8 of 16 patients qualified now correctly reads 50%, not a session-weighted figure like 54%; applied everywhere numbers appear: dashboard, Performers, PDF, PowerPoint, Excel and the server-rendered report [Critical]",
                "New Assessment tab — walk a unit and catalog each product with its part number, the hospital's own item number, the protocol it's used under, the workflow actually in practice, and up to three photos; includes a History view and PDF/Excel export, and is kept entirely separate from compliance sessions so it never affects audit numbers",
                "Duplicate-hospital detection in Admin now ignores boilerplate words (medical, center, hospital) and requires an 85% match, so distinct facilities that share those words are no longer flagged as duplicates",
                "Clinical users are excluded from the Rep Comparison chart, where they previously appeared with no sessions of their own",
                "PDF trend indicators render as clean stoplight dots rather than occasionally garbled characters",
              ]},
              { version: "3.8", date: "July 2026", badge: null, items: [
                "Range-aware comparison restored — when a date range filter is set, the Month-over-Month card and the PDF/PowerPoint comparison page compare the selected period against the equal-length period immediately before it, instead of always showing the current calendar month; this v3.6 feature was also lost in the deploy regression and is now back",
              ]},
              { version: "3.7", date: "July 2026", badge: null, items: [
                "Restored v3.4 and v3.5 features after a deploy regression — the v3.6 release was accidentally built on an outdated file, which reverted the 1000-session pagination fix, the Kaiser South Sacramento Air Supply Connected metric, the OTP password reset flow, per-bed compliance fixes, auto-report scheduling controls, and admin user search; all are now back [Critical]",
                "Incomplete-data warning — if any session data fails to load partway through, the app now shows a visible warning banner instead of silently displaying partial totals [Critical]",
              ]},
              { version: "3.6", date: "July 2026", badge: null, items: [
                "Range-aware period comparison in PDF and PPTX exports",
              ]},
              { version: "3.5", date: "June 2026", badge: null, items: [
                "1000-session cap fixed — once the database grew past 1,000 sessions, the Admin all-sessions list, national-average benchmark, and region/KAM/clinical views were silently dropping every session beyond the first 1,000; all session loads now page through the full dataset [Critical]",
              ]},
              { version: "3.4", date: "May 2026", badge: null, items: [
                "Per Bed totals fix — corrected an issue where untouched beds (visually showing red ✗) were excluded from compliance calculations, causing some sessions to read 100% when actual compliance was lower; untouched beds now count as NO to match the visual default [Critical]",
                "Auto report PDF redesign — scheduled reports now attach the full branded dashboard PDF, generated server-side with the same formatting as the manual Export PDF button",
                "Per-schedule metric selector — when creating or editing an auto report, admins can pick exactly which metrics to include in both the email body and the attached PDF [Admin]",
                "Auto report timing fix — daily, weekly, and monthly schedules now fire at the configured Eastern Time hour (previously some schedules could fire multiple times per day) [Admin]",
                "Salesforce account roster refresh — updated to the May 2026 master roster (9,121 accounts), with old account IDs preserved so existing hospital mappings continue to work [Admin]",
                "Hospital merge tool — admins can now merge duplicate hospital entries via SQL, automatically reassigning sessions, KAM access, and Salesforce mappings [Admin]",
              ]},
              { version: "3.3", date: "April 2026", badge: null, items: [
                "Salesforce integration — compliance sessions automatically sync to the matching Salesforce Account record when logged; deletions in CareTrack also remove the Salesforce record [Admin]",
                "Salesforce Account ID mapping — admins can map any hospital to its Salesforce Account ID directly in Hospital Configuration, with a built-in search across all 8,000+ HoverTech accounts [Admin]",
                "Shared hospital accounts — admins can mark a hospital as a shared account; reps who have logged there see each other's sessions across Dashboard, History, and Performers [Admin]",
                "Shared account notifications — when any rep logs a session at a shared hospital, all reps who share that account receive an email notification with the session details and metrics",
                "Per-hospital dashboard metric visibility — admins can control which metrics appear on the dashboard for each hospital; applies to PDF exports as well [Admin]",
                "Bed layout editor — admins can define the bed count and room labels for any hospital unit; reps see the layout pre-populated with a 'LAYOUT LOADED' badge when they select that unit [Admin]",
                "Delete Bed — a new Delete Bed button appears in the per-bed grid during session entry, with a confirmation dialog showing the bed number and room label",
                "Auto report PDF attachments — Send Now generates and attaches the full branded PDF report to the email; scheduled cron sends generate a PDF via PDFShift automatically",
                "Auto report editing — existing scheduled reports can now be edited directly from the Auto Reports panel [Admin]",
                "All Regions view — admins now have access to the All Regions tab, showing rep activity and compliance across the entire organisation [Admin]",
                "SFDC badge — hospitals mapped to a Salesforce account show a blue SFDC badge in the Admin Hospitals list [Admin]",
                "Login tracking fix — Last Login now accurately reflects the most recent sign-in for all users [Admin]",
                "Delete All Sessions removed — the bulk delete button has been removed from the Admin panel for safety [Admin]",
              ]},
              { version: "3.2", date: "April 2026", badge: null, items: [
                "Hospital branding: Primary Text Color — controls heading and title text color in PDF exports",
                "Hospital branding: Cover Color — sets the title page background independently from the header color on other pages",
              ]},
              { version: "3.1", date: "April 2026", badge: "LATEST", items: [
                "Hospital branding now applies correctly to PDF exports — primary color, secondary color, and logo all render",
                "Secondary color added to hospital branding — controls accent bar on PDF header and title page",
                "Hospital logo now embeds in PDF title page when a logo URL is configured",
              ]},
              { version: "3.0", date: "April 2026", badge: "LATEST", items: [
                "Hospital branding (logos, colors, trial flags) now stored in Supabase — changes apply instantly across all devices",
                "Per Bed mode is now the default — switch to Simple mode if needed",
                "Duplicate detection now also catches sessions logged within the last 4 hours for the same unit",
                "Per Bed mode now requires at least one YES/NO tap before saving — prevents accidental empty sessions",
                "Bed count shows a SAVED badge when it auto-populates from a previous visit",
              ]},
              { version: "2.9", date: "April 2026", badge: "LATEST", items: [
                "Session confirmation email — automatically receive a summary of every session you log, including all metric results and notes",
                "Weekly summary email — every Monday morning you'll receive your prior week's stats: sessions logged, hospitals visited, and avg compliance vs the week before",
                "Forgot password — new link on the login screen lets you reset your password by email without contacting an admin",
                "Password reset — clicking a reset link now takes you to a proper set-new-password screen instead of logging you straight in",
                "Photo thumbnails — session photos now show inline on History cards; tap any thumbnail to view full size",
                "Last session card — Dashboard now opens with a summary of your most recent session at the top",
                "MoM in exports — Month-over-month comparison now included as a dedicated page in PDF and PowerPoint exports",
                "Rep filter — Directors and VPs can now filter all tabs (Dashboard, History, Performers, Planner) to a single rep via a dropdown",
                "Account request flow — new users now select their role and region when signing up; admins approve or reject from User Management",
              ]},
              { version: "2.8", date: "March 2026", badge: null, items: [
                "Onboarding redesign — new mobile bottom-sheet walkthrough with a live bed grid practice session that auto-deletes on completion",
                "PDF session log — metrics now shown in grouped category columns (Matt Compliance, Wedge Compliance, Turning, Air Supply) with colour-coded values",
                "PDF bed detail page — per-bed compliance breakdown added after the session log when Per Bed data is present",
                "PDF AI summary — markdown formatting stripped, 1,200-character limit removed, overflow pages added for long summaries",
                "Mayo and Kaiser metrics — air_reposition, heel_boots, and turn_clock now included dynamically in PDF and PowerPoint exports when present",
                "Admin: Hospital rename tool — bulk-rename a hospital across all sessions from a new Hospitals tab, with audit logging",
                "Security: RLS policies tightened — users can only read and write their own sessions; audit log restricted to admins only",
              ]},
              { version: "2.7", date: "March 2026", badge: null, items: [
                "Log Audit — form renamed from \"Log Session\" throughout the app",
                "Kaiser Permanente metrics — opt-in Heel Boots On and Turn Clock compliance metrics for Kaiser hospitals",
                "Deletion requests — reps can request a session be deleted; admins approve or deny from a new Admin tab panel",
                "Per Bed card mode — enter compliance data bed-by-bed with room labels, per-metric N/A toggles, and live totals",
                "Per Bed data saved to database and included in PDF, PowerPoint, and Excel exports as a detailed breakdown",
                "Kaiser metrics (Heel Boots, Turn Clock) flow through to all exports when present",
                "Date range filter on dashboard — scope all metrics, charts, and exports to a custom date window",
              ]},
              { version: "2.6", date: "March 2026", badge: null, items: [
                "In-app User Guide — downloadable PDF walkthrough accessible from the header",
                "Session print layout improvements — fixed blank page on print",
              ]},
              { version: "2.5", date: "March 2026", badge: null, items: [
                "Metric bucket grouping — metrics organized into Patient Met Criteria, Matt Compliance, Wedge Compliance, and Air Supply across dashboard, PDF, PowerPoint, and Excel exports",
                "Reordered metrics: Turning & Repositioning first, then Matt, Wedge, and Air Supply groups",
                "Bed-level grid input — enter compliance data per bed/room with auto-summed totals",
                "Toggle between Simple mode (aggregate entry) and Per Bed mode on the Log Audit form",
                "Number of beds saved per hospital/unit — auto-populates on return visits",
                "Mayo Clinic extra metric (Air Used to Reposition Patient)",
                "Fixed session save error for non-Mayo hospitals sending Mayo-only fields",
              ]},
              { version: "2.4", date: "March 2026", badge: null, items: [
                "Mobile layout overhaul — dashboard, performers, and admin sections fully optimised for phones",
                "Performers tab: hospital rows now use two-line cards so names and scores never get cut off",
                "Performers tab: Top Performers and Needs Attention stack vertically instead of side by side",
                "Admin dashboard: stats grid is now 2×2, sub-nav tabs scroll horizontally, user cards stack with full-width action buttons",
                "Dark mode now follows your device system setting automatically — no manual toggle needed on first use",
              ]},
              { version: "2.3", date: "March 2026", badge: null, items: [
                "Dark mode — toggle with the 🌙 button in the top-right corner",
                "Territory overview in Performers tab — all hospitals ranked with a single tap to drill in",
                "Duplicate session detection — warns before saving a session that already exists",
                "Customisable dashboard — hover any metric card and tap ✕ to hide it; restore from the bar below",
                "Session streak indicator — tracks consecutive weeks with logged sessions",
              ]},
              { version: "2.2", date: "March 2026", badge: null, items: [
                "Required field indicators (asterisks) on Date, Hospital, and Unit",
                "Session count badge on the History tab",
                "Manage Units — rename or delete saved units per hospital",
                "Print session summary — one-page printout from History tab",
                "Mobile optimisation — larger tap targets and responsive layout",
              ]},
              { version: "2.1", date: "March 2026", badge: null, items: [
                "Metric icons on dashboard cards — color-coded by compliance status",
                "Metric icons in PDF and PowerPoint exports",
                "Compliance cards sorted by status: On Target → Monitor → Needs Attention",
                "Log session form reordered: Date → Hospital → Unit → Protocol for Use",
                "Unit/location field now shows a saved picklist per hospital",
                "Protocol for Use auto-fills when a previously logged unit is selected",
                "N/A toggle on each metric — hides inputs and excludes from all calculations",
              ]},
              { version: "2.0", date: "February 2026", badge: null, items: [
                "Excel export with Summary and Raw Sessions sheets",
                "White-label branding per hospital (logo + color theme)",
                "Onboarding flow for new users",
                "In-app changelog (you're reading it!)",
                "Keyboard shortcuts for quick navigation",
                "PWA support — install CareTrack as a mobile app",
                "Photo attachments on sessions (up to 3 per session)",
                "Month-over-month comparison card on dashboard",
                "Performers tab with hospital and location rankings",
                "National average benchmarks on metric cards and chart",
                "Offline mode with automatic sync on reconnect",
                "Audit log — tracks all creates, edits, and deletes",
                "User management — deactivate, reactivate, reset passwords",
              ]},
              { version: "1.5", date: "January 2026", badge: null, items: [
                "Inline session editing from History tab",
                "Required field validation on Log Audit form",
                "Duplicate session warnings",
                "Export filenames now include hospital name",
                "Session notes included in PDF and PPTX exports",
                "Second admin account added",
                "Admin can delete individual sessions or all sessions",
              ]},
              { version: "1.0", date: "December 2025", badge: null, items: [
                "Initial release — session logging, dashboard, history",
                "PDF and PowerPoint export",
                "AI clinical summary",
                "Date range filtering",
                "Multi-hospital support",
                "User authentication",
              ]},
            ].map(release => (
              <div key={release.version} style={{ marginBottom: 28 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
                  <div style={{ fontFamily: "'IBM Plex Mono', monospace", fontSize: 13, fontWeight: 600, color: C.ink }}>v{release.version}</div>
                  <div style={{ fontSize: 11, color: C.inkLight }}>{release.date}</div>
                  {release.badge && <span style={{ background: C.primaryLight, color: C.primary, border: `1px solid ${C.primary}33`, borderRadius: 10, padding: "1px 8px", fontSize: 9, fontFamily: "'IBM Plex Mono', monospace" }}>{release.badge}</span>}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {release.items.map((item, i) => (
                    <div key={i} style={{ display: "flex", gap: 10, fontSize: 13, color: C.inkMid }}>
                      <span style={{ color: C.primary, flexShrink: 0 }}>✓</span>
                      <span>{item}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            <button onClick={() => { setShowChangelog(false); setShowOnboarding(true); setOnboardingStep(0); setPracticeBedGrid([1,2,3,4].map(n => createEmptyBed(METRICS, n))); setPracticeSaving(false); setPracticeError(null); setPracticeSessionId(null); }} style={{ width: "100%", background: "none", border: `1px solid ${C.border}`, borderRadius: 8, padding: "12px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer", marginTop: 8 }}>
              REPLAY ONBOARDING TOUR
            </button>
          </div>
        </div>
      )}

      {/* ── WHITE-LABEL BRANDING EDITOR (ADMIN ONLY) ───────────────────────── */}
      {/* ── UNIT MANAGER MODAL ──────────────────────────────────────────────── */}
      {showUnitManager && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }} onClick={() => setShowUnitManager(false)}>
          <div style={{ background: C.surface, borderRadius: 16, maxWidth: 480, width: "100%", padding: "36px 40px", boxShadow: "0 20px 60px rgba(0,0,0,0.3)", maxHeight: "80vh", overflowY: "auto" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 24 }}>
              <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 400 }}>Manage Units</h2>
              <button onClick={() => setShowUnitManager(false)} style={{ background: "none", border: "none", fontSize: 20, cursor: "pointer", color: C.inkLight }}>✕</button>
            </div>
            <UnitManagerBody onClose={() => setShowUnitManager(false)} clinicalHospital={isClinical ? myProfile?.clinical_hospital : null} />
          </div>
        </div>
      )}

      {/* ── PRINT SESSION MODAL ─────────────────────────────────────────────── */}
      {printSession && (
        <div className="print-modal-overlay" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }} onClick={() => setPrintSession(null)}>
          <div className="print-modal-content" style={{ background: "white", borderRadius: 16, maxWidth: 600, width: "100%", padding: "40px 44px", boxShadow: "0 20px 60px rgba(0,0,0,0.3)", maxHeight: "90vh", overflowY: "auto" }} onClick={e => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 28 }}>
              <div>
                <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.1em", marginBottom: 4 }}>CARETRACK · BEDSIDE PRACTICE AUDITS</div>
                <h2 style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 22, fontWeight: 700 }}>Session Summary</h2>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => window.print()} style={{ background: C.primary, border: "none", borderRadius: 8, padding: "8px 18px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: "white", cursor: "pointer", letterSpacing: "0.06em" }}>PRINT</button>
                <button onClick={() => setPrintSession(null)} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 8, padding: "8px 14px", fontSize: 11, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, cursor: "pointer" }}>✕</button>
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 24, padding: "16px 20px", background: C.bg, borderRadius: 10, border: `1px solid ${C.border}` }}>
              {[["Date", printSession.date], ["Hospital", printSession.hospital], ["Unit", printSession.location], ["Logged By", printSession.logged_by]].map(([label, val]) => val ? (
                <div key={label}>
                  <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 2 }}>{label.toUpperCase()}</div>
                  <div style={{ fontSize: 14, color: C.ink, fontWeight: 500 }}>{val}</div>
                </div>
              ) : null)}
              {printSession.protocol_for_use && (
                <div style={{ gridColumn: "span 2" }}>
                  <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 2 }}>PROTOCOL FOR USE</div>
                  <div style={{ fontSize: 13, color: C.inkMid, fontStyle: "italic" }}>{printSession.protocol_for_use}</div>
                </div>
              )}
            </div>
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 12 }}>COMPLIANCE METRICS</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {getMetrics(printSession.hospital).map(m => {
                  const p = pct(printSession[`${m.id}_num`], printSession[`${m.id}_den`]);
                  const num = printSession[`${m.id}_num`];
                  const den = printSession[`${m.id}_den`];
                  return (
                    <div key={m.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 14px", background: p !== null ? pctBg(p) : C.surfaceAlt, borderRadius: 8, border: `1px solid ${p !== null ? pctColor(p) + "33" : C.border}` }}>
                      <div style={{ flex: 1, fontSize: 13, color: C.ink }}>{m.label}</div>
                      <div style={{ fontSize: 12, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight }}>{num ?? "—"}/{den ?? "—"}</div>
                      <div style={{ fontFamily: "'Libre Baskerville', serif", fontSize: 18, fontWeight: 700, color: p !== null ? pctColor(p) : C.inkFaint, minWidth: 48, textAlign: "right" }}>{p !== null ? `${p}%` : "N/A"}</div>
                    </div>
                  );
                })}
              </div>
            </div>
            {printSession.notes && (
              <div style={{ padding: "14px 16px", background: C.bg, borderRadius: 8, border: `1px solid ${C.border}` }}>
                <div style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: C.inkLight, letterSpacing: "0.08em", marginBottom: 6 }}>NOTES</div>
                <div style={{ fontSize: 13, color: C.inkMid, lineHeight: 1.6 }}>{printSession.notes}</div>
              </div>
            )}
            <div style={{ marginTop: 24, paddingTop: 16, borderTop: `1px solid ${C.border}`, fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: C.inkFaint, textAlign: "center" }}>
              Printed from CareTrack · {new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
            </div>
          </div>
        </div>
      )}
    </div>

      {/* ── BOTTOM NAV (mobile only) ─────────────────────────────────────────── */}
      <div className="bottom-nav" style={{
        display: "none", // shown via CSS on mobile
        position: "fixed", bottom: 0, left: 0, right: 0, zIndex: 100,
        background: C.surface, borderTop: `1px solid ${C.border}`,
        boxShadow: "0 -2px 12px rgba(0,0,0,0.08)",
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
        alignItems: "stretch",
      }}>
        {[
          { id: "log", label: "Log", icon: (active) => (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={active ? C.primary : C.inkLight} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
            </svg>
          )},
          ...(!isClinical ? [{ id: "assessment", label: "Assess", icon: (active) => (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={active ? C.primary : C.inkLight} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 12l2.5 2.5L16 9"/>
            </svg>
          )}] : []),
          { id: "dashboard", label: "Dash", icon: (active) => (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={active ? C.primary : C.inkLight} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="12" width="4" height="9"/><rect x="10" y="7" width="4" height="14"/><rect x="17" y="3" width="4" height="18"/>
            </svg>
          )},
          { id: "history", label: "History", badge: entries.length > 0 ? entries.length : null, icon: (active) => (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={active ? C.primary : C.inkLight} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
            </svg>
          )},
          { id: "performers", label: "Rank", icon: (active) => (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={active ? C.primary : C.inkLight} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/>
            </svg>
          )},
          { id: "planner", label: "Plan", icon: (active) => (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={active ? C.primary : C.inkLight} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>
              <circle cx="8" cy="15" r="1" fill={active ? C.primary : C.inkLight}/><circle cx="12" cy="15" r="1" fill={active ? C.primary : C.inkLight}/><circle cx="16" cy="15" r="1" fill={active ? C.primary : C.inkLight}/>
            </svg>
          )},
          ...((isDirector || isVP) ? [{ id: "region", label: isVP ? "All" : "Region", icon: (active) => (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={active ? C.primary : C.inkLight} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/>
              <line x1="9" y1="3" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="21"/>
            </svg>
          )}] : []),
          ...(isAdmin ? [{ id: "admin", label: "Admin", icon: (active) => (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={active ? C.primary : C.inkLight} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
            </svg>
          )}] : []),
        ].filter(item => !isClinical || ["log", "dashboard", "history"].includes(item.id)).map(({ id, label, icon, badge }) => {
          const active = tab === id;
          return (
            <button key={id} onClick={() => { setTab(id); haptic("light"); }}
              style={{
                flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
                padding: "8px 4px 6px", background: "none", border: "none", cursor: "pointer", position: "relative", gap: 3,
              }}>
              {active && <div style={{ position: "absolute", top: 0, left: "25%", right: "25%", height: 2, background: C.primary, borderRadius: "0 0 2px 2px" }} />}
              {badge != null && (
                <div style={{ position: "absolute", top: 6, left: "50%", marginLeft: 6, background: C.primary, color: "white", borderRadius: 8, minWidth: 16, height: 16, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 9, fontWeight: 600, padding: "0 4px", fontFamily: "'IBM Plex Mono', monospace" }}>
                  {badge > 99 ? "99+" : badge}
                </div>
              )}
              {icon(active)}
              <span style={{ fontSize: 9, fontFamily: "'IBM Plex Mono', monospace", color: active ? C.primary : C.inkLight, letterSpacing: "0.04em" }}>{label}</span>
            </button>
          );
        })}
        {/* ── Photo Lightbox ── */}
      {expandedPhotos && (
        <div onClick={() => setExpandedPhotos(null)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.85)", zIndex: 2000, display: "flex", alignItems: "center", justifyContent: "center", padding: 24, cursor: "zoom-out" }}>
          <div style={{ position: "relative", maxWidth: "90vw", maxHeight: "90vh" }}>
            <img src={expandedPhotos} alt="Full size"
              style={{ maxWidth: "90vw", maxHeight: "90vh", objectFit: "contain", borderRadius: 10, boxShadow: "0 8px 40px rgba(0,0,0,0.5)" }} />
            <button onClick={() => setExpandedPhotos(null)}
              style={{ position: "absolute", top: -16, right: -16, width: 32, height: 32, borderRadius: "50%", background: "white", border: "none", cursor: "pointer", fontSize: 16, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 2px 8px rgba(0,0,0,0.3)" }}>
              ✕
            </button>
            <a href={expandedPhotos} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
              style={{ position: "absolute", bottom: -36, left: "50%", transform: "translateX(-50%)", fontSize: 10, fontFamily: "'IBM Plex Mono', monospace", color: "rgba(255,255,255,0.6)", textDecoration: "none", letterSpacing: "0.08em" }}>
              OPEN FULL SIZE ↗
            </a>
          </div>
        </div>
      )}

    </div>
    </>
  );
}
