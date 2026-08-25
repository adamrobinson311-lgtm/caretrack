import { createClient } from '@supabase/supabase-js';

// Supabase project values live in env vars.
// Found in: Supabase Dashboard → Project Settings → API
const SUPABASE_URL = process.env.REACT_APP_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.REACT_APP_SUPABASE_ANON_KEY;

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    // NOTE: do not re-enable `flowType: 'pkce'` here.
    //
    // PKCE was added to defeat email-scanner pre-fetch on the old
    // link-based password reset. That flow is gone — password reset now
    // sends a 6-digit OTP code, which scanners cannot consume because
    // there is no link in the email to GET.
    //
    // Under PKCE, signInWithOtp() writes a code_verifier to localStorage
    // and verifyOtp() must read that same verifier back to complete the
    // exchange. That binds the code to one browser's storage, so a valid
    // code is rejected whenever it is requested and entered in different
    // contexts — phone to laptop, browser to installed PWA, or after iOS
    // Safari's 7-day ITP eviction clears localStorage for infrequent users.
    //
    // With the default implicit flow, verifyOtp is stateless (email +
    // token only), so a code works from any device in any browser.
    autoRefreshToken: true,
    persistSession: true,
    // Still needed for clinical invite links (/invite/<token>).
    detectSessionInUrl: true,
  },
});
