"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Setting up the second sign-in step, right after the first sign-in with the
// password: scan the QR code with an authenticator app (Google Authenticator,
// Microsoft Authenticator, Authy, 1Password ...), type its 6-digit code, keep
// the recovery codes. Until then the account can use nothing else.
import { useEffect, useState } from "react";
import { Disclaimer } from "@/components/Disclaimer";
import { Logo } from "@/components/Shell";
import { BASE_PATH } from "@/lib/base";

interface Started { secret: string; qr: string }

export default function MfaSetupPage() {
  const [started, setStarted] = useState<Started | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    (async () => {
      const r = await fetch(`${BASE_PATH}/api/security`, { cache: "no-store" });
      if (r.status === 401) { window.location.href = `${BASE_PATH}/login`; return; }
      const s = await r.json();
      if (s.mfa?.enabled || !s.setupNeeded) { window.location.href = `${BASE_PATH}/`; return; }
      const st = await fetch(`${BASE_PATH}/api/security`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "start" }) });
      const j = await st.json();
      if (!st.ok) { setError(j.error || "The setup could not start."); return; }
      setStarted(j);
    })().catch(() => setError("The server did not answer; reload the page."));
  }, []);

  const enable = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch(`${BASE_PATH}/api/security`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "enable", code }) });
      const j = await r.json();
      if (r.ok) setCodes(j.recoveryCodes);
      else setError(j.error || "That code does not match.");
    } catch {
      setError("The server did not answer; try again.");
    }
    setBusy(false);
  };

  return (
    <main className="login">
      <Disclaimer />
      <div className="login-stage" style={{ margin: "0 auto" }}>
        <div className="login-card">
          <div className="login-form">
            <div className="login-brand">
              <Logo height={48} />
              <div>
                <h2>Two-step sign-in</h2>
                <div className="tiny muted">Required for every account</div>
              </div>
            </div>
            {!codes && (
              <>
                <p className="small muted">
                  1. Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, Authy …) and scan this code.
                </p>
                {started ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={started.qr} alt="QR code for the authenticator app" width={200} height={200} style={{ background: "#fff", borderRadius: 8, alignSelf: "center" }} />
                ) : !error ? <span className="spin" /> : null}
                {started && (
                  <p className="tiny muted" style={{ wordBreak: "break-all" }}>
                    No camera? Type this key in the app instead: <code className="mono">{started.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
                  </p>
                )}
                <p className="small muted">2. Type the 6-digit code the app shows.</p>
                <div className="login-field">
                  <label htmlFor="mfa-code">Code</label>
                  <input id="mfa-code" className="input mono" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="123456"
                         value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
                </div>
                {error && <p className="small down" role="alert">{error}</p>}
                <button className="btn primary" disabled={busy || code.length !== 6 || !started} onClick={enable}>{busy ? <span className="spin" /> : "Turn on"}</button>
                <button className="btn" onClick={async () => { await fetch(`${BASE_PATH}/api/login`, { method: "DELETE" }); window.location.href = `${BASE_PATH}/login`; }}>Sign out</button>
              </>
            )}
            {codes && (
              <>
                <p className="small">Two-step sign-in is on. <b>Keep these recovery codes</b> somewhere safe (a password manager or on paper). Each one signs you in once if you lose your phone. They are shown only now.</p>
                <pre className="mono" style={{ columns: 2, background: "rgba(255,255,255,.06)", padding: 12, borderRadius: 8 }}>{codes.join("\n")}</pre>
                <button className="btn" onClick={() => navigator.clipboard?.writeText(codes.join("\n"))}>Copy the codes</button>
                <label className="small"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I have saved them</label>
                <button className="btn primary" disabled={!saved} onClick={() => { window.location.href = `${BASE_PATH}/`; }}>Continue</button>
              </>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
