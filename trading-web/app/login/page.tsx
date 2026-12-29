"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Sign in with an account's username and password. There is no sign-up: the
// admin creates the accounts (admin dashboard).
import { useState } from "react";
import { useTilt } from "@/components/fx";
import { useTurnstile } from "@/components/useTurnstile";
import { Disclaimer } from "@/components/Disclaimer";
import { Logo } from "@/components/Shell";
import { BASE_PATH } from "@/lib/base";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const tilt = useTilt<HTMLDivElement>(6);
  const turnstile = useTurnstile("login");
  return (
    <main className="login">
      <Disclaimer />
      <section className="login-hero">
        <span className="login-kicker"><span className="dot" /> Paper trading on live prices</span>
        <h1 className="login-title">Apex Forex <span className="gradient-text">Trading</span></h1>
        <p className="login-lead">
          The ATM strategy reads live prices, marks every setup on the chart and explains it, and trades a paper
          account sized by your risk per trade, with an AI desk beside it.
        </p>
        <div className="login-chips">
          <span className="login-chip"><b>ATM models</b> on charts</span>
          <span className="login-chip"><b>Paper</b> account</span>
          <span className="login-chip"><b>Risk</b> per trade</span>
          <span className="login-chip"><b>AI</b> desk</span>
        </div>
      </section>
      <div className="login-stage">
        <div className="login-card" ref={tilt}>
          <form className="login-form" onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              const r = await fetch(`${BASE_PATH}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ username, password, code: needCode ? code : undefined, turnstile: turnstile.token, remember }) });
              const j = await r.json().catch(() => ({}));
              if (r.ok && j.mfa === "code") {
                setNeedCode(true); // the password is right: now the authenticator code
                setBusy(false);
                return;
              }
              if (r.ok) {
                if (typeof j.recoveryLeft === "number") window.alert(`You signed in with a recovery code. ${j.recoveryLeft} left: make new ones in Settings.`);
                window.location.href = j.mfaSetup ? `${BASE_PATH}/mfa-setup` : `${BASE_PATH}/`;
                return;
              }
              if (j.mfa === "code") setCode("");
              setError(j.error || "Wrong username or password.");
            } catch {
              setError("The server did not answer; try again.");
            }
            turnstile.reset(); // a token is good for one check only
            setBusy(false);
          }}>
            <div className="login-brand">
              <Logo height={56} />
              <div>
                <h2>Sign in</h2>
                <div className="tiny muted">Apex Forex Trading</div>
              </div>
            </div>
            <p className="small muted">Sign in with your account. Accounts are created by the admin; ask the admin for yours.</p>
            <div className="login-field">
              <label htmlFor="login-user">Username</label>
              <input id="login-user" className="input" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="Username"
                     value={username} onChange={(e) => setUsername(e.target.value)} />
            </div>
            <div className="login-field">
              <label htmlFor="login-password">Password</label>
              <input id="login-password" className="input" type="password" autoComplete="current-password" placeholder="Password"
                     value={password} onChange={(e) => setPassword(e.target.value)} disabled={needCode} />
            </div>
            {needCode && (
              <div className="login-field">
                <label htmlFor="login-code">Code from your authenticator app</label>
                <input id="login-code" className="input mono" autoFocus inputMode="text" autoComplete="one-time-code" maxLength={11} placeholder="123456 or a recovery code"
                       value={code} onChange={(e) => setCode(e.target.value.trim())} />
              </div>
            )}
            <label className="row small muted" style={{ gap: 8, alignItems: "center", cursor: "pointer", userSelect: "none" }}>
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              Keep me signed in for 30 days
            </label>
            <div ref={turnstile.containerRef} className="turnstile" />
            {error && <p className="small down" role="alert">{error}</p>}
            <button className="btn primary" type="submit" disabled={busy || !username.trim() || !password || (needCode && code.length < 6)}>{busy ? <span className="spin" /> : needCode ? "Verify" : "Sign in"}</button>
          </form>
        </div>
      </div>
    </main>
  );
}
