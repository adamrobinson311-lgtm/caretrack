// api/ai-summary.js
// Server-side proxy for the Dashboard "AI Summary" feature.
// Keeps ANTHROPIC_API_KEY out of the client bundle (REACT_APP_* is public).
// Client posts { rows } and gets back { summary } or { error }.

const MODEL = "claude-sonnet-4-6";
const MAX_ROWS = 400;      // hard cap so a wide date range can't blow up the prompt
const MAX_CHARS = 120000;  // ~30k tokens of session data, well inside limits

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return res.status(500).json({ error: "ANTHROPIC_API_KEY is not configured on the server" });

  let { rows } = req.body || {};
  if (!rows || typeof rows !== "string") return res.status(400).json({ error: "Missing rows" });

  // Trim oversized payloads rather than letting the API reject the whole request
  const lines = rows.split("\n");
  let truncated = false;
  if (lines.length > MAX_ROWS) { rows = lines.slice(-MAX_ROWS).join("\n"); truncated = true; }
  if (rows.length > MAX_CHARS) { rows = rows.slice(-MAX_CHARS); truncated = true; }

  const prompt = `You are a clinical quality analyst reviewing wound care and pressure injury prevention compliance data. Analyze the following data and provide:
1. Overall compliance trend
2. Top performing and underperforming metrics
3. Notable patterns by hospital or location
4. 2-3 actionable recommendations

Data:
${rows}${truncated ? "\n\n(Note: only the most recent sessions in range are shown.)" : ""}

Under 250 words. Plain paragraphs only.`;

  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 1000,
        messages: [{ role: "user", content: prompt }],
      }),
    });

    const data = await r.json();

    if (!r.ok || data?.error) {
      // Surface the real reason — retired model, bad key, low credit, rate limit, oversized prompt
      const detail = data?.error?.message || `HTTP ${r.status}`;
      console.error("ai-summary upstream error:", r.status, data?.error?.type, detail);
      return res.status(r.status || 500).json({ error: detail, type: data?.error?.type || null });
    }

    const summary = (data.content || []).map(c => c.text || "").join("").trim();
    if (!summary) return res.status(502).json({ error: "Model returned an empty response" });

    return res.status(200).json({ summary, model: MODEL, truncated });
  } catch (err) {
    console.error("ai-summary error:", err);
    return res.status(500).json({ error: String(err?.message || err) });
  }
};
