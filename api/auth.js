const crypto = require("crypto");

const RBAC_USERS = {
  instructor: { password: process.env.RBAC_DEMO_PASSWORD || "msa2026", role: "Instructor", can_override: true },
  technician: { password: process.env.RBAC_DEMO_PASSWORD || "msa2026", role: "Lab Technician", can_override: true },
  admin: { password: process.env.RBAC_DEMO_PASSWORD || "msa2026", role: "Facilities Admin", can_override: true },
};

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, detail: "Method not allowed" });
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }
  const username = String(body?.username || "").trim().toLowerCase();
  const password = String(body?.password || "");

  const acct = RBAC_USERS[username];
  if (!acct || acct.password !== password) {
    return res.status(401).json({ ok: false, detail: "Invalid credentials (demo: instructor / msa2026)" });
  }

  const token = crypto.randomBytes(16).toString("hex");
  const user = { username, role: acct.role, can_override: acct.can_override };

  // Record RBAC login event in Supabase append-only audit_logs if configured
  const supaUrl = process.env.SUPABASE_URL;
  const supaKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (supaUrl && supaKey) {
    try {
      await fetch(`${supaUrl}/rest/v1/audit_logs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: supaKey,
          Authorization: `Bearer ${supaKey}`,
          Prefer: "return=minimal",
        },
        body: JSON.stringify({
          lab_id: "Lab D-201",
          subsystem: "Auth",
          target_actuator: "RBAC_Gateway",
          command_value: "LOGIN_OK",
          reason: `NIST SP 800-228 session authenticated (Role=${acct.role})`,
          outcome: "AUTHENTICATED",
          actor: username,
        }),
      });
    } catch (_) {
      // Non-fatal: continue session creation even if logging is briefly delayed
    }
  }

  return res.status(200).json({ ok: true, token, user });
};
