"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The admin's sign-in: the password, then a code from the authenticator app
// (set up at the first sign-in, with recovery codes shown once).
import { useState } from "react";
import { Logo } from "../Shell";
import { callAdmin } from "./parts";

export function Login({ note, onDone }: { note?: string; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"password" | "code" | "setup">("password");
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  if (codes)
    return (
      <div className="adm-gate">
        <div className="adm-gate-card">
          <h1>Two-step sign-in is on</h1>
          <p className="adm-text">Keep these recovery codes in a password manager. Each one signs the admin in once without the phone. They are shown only now.</p>
          <pre className="adm-codes mono">{codes.join("\n")}</pre>
          <button type="button" className="adm-btn" onClick={() => { void navigator.clipboard?.writeText(codes.join("\n")); setCopied(true); }}>{copied ? "Copied" : "Copy the codes"}</button>
          <button type="button" className="adm-btn primary" onClick={() => { setCodes(null); onDone(); }}>I have saved them</button>
        </div>
      </div>
    );

  return (
    <div className="adm-gate">
      <form className="adm-gate-card" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        const r = await callAdmin("login", step === "code" ? { password, code } : step === "setup" ? { password, setupCode: code } : { password });
        setBusy(false);
        if (!r.ok) return setError(r.error);
        if (r.body.mfa === "code") { setStep("code"); setCode(""); return; }
        if (r.body.mfaSetup) { setSetup({ secret: String(r.body.secret), qr: String(r.body.qr) }); setStep("setup"); setCode(""); return; }
        setPassword("");
        setCode("");
        if (Array.isArray(r.body.recoveryCodes)) setCodes(r.body.recoveryCodes as string[]);
        else onDone();
      }}>
        <div className="adm-gate-brand"><Logo height={36} /><span>Admin</span></div>
        <div>
          <h1>{step === "password" ? "Sign in" : step === "setup" ? "Set up the second step" : "Enter your code"}</h1>
          <p className="adm-text">
            {step === "password" ? "Accounts, open trades and trade history are managed here."
              : step === "setup" ? "Scan this with an authenticator app, then type the 6-digit code it shows."
                : "The 6-digit code from your authenticator app, or a recovery code."}
          </p>
        </div>
        {step === "password" && (
          <label className="adm-field"><span>Admin password</span>
            <input className="adm-input" type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        )}
        {step === "setup" && setup && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="adm-qr" src={setup.qr} alt="QR code for the authenticator app" width={184} height={184} />
            <p className="adm-text small">Or type this key: <code className="mono">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code></p>
          </>
        )}
        {step !== "password" && (
          <label className="adm-field"><span>Code</span>
            <input key={step} className="adm-input mono" autoFocus inputMode="text" autoComplete="one-time-code" maxLength={11} value={code} onChange={(e) => setCode(e.target.value.trim())} /></label>
        )}
        {(error || note) && <p className="adm-error" role="alert">{error || note}</p>}
        <button className="adm-btn primary" type="submit" disabled={busy || !password || (step !== "password" && code.length < 6)}>
          {busy ? <span className="spin" /> : step === "password" ? "Continue" : step === "setup" ? "Turn on and sign in" : "Sign in"}
        </button>
        {step !== "password" && <button type="button" className="adm-link" onClick={() => { setStep("password"); setCode(""); setError(""); }}>Use another password</button>}
      </form>
    </div>
  );
}
