"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from "react";
import { BrandMark } from "@/components/Icons";
import { BASE_PATH } from "@/lib/base";

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <form className="card col" style={{ width: "min(360px, 100%)", gap: 14, padding: 24 }} onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        const r = await fetch(`${BASE_PATH}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
        setBusy(false);
        if (r.ok) window.location.href = `${BASE_PATH}/`;
        else setError((await r.json().catch(() => ({}))).error || "That is not the password.");
      }}>
        <div className="row"><BrandMark width={32} height={32} aria-hidden /><h1 style={{ fontSize: 18 }}>Shadow Trading</h1></div>
        <p className="small muted">This site is protected with a password (APP_PASSWORD on the server).</p>
        <input className="input" type="password" autoFocus autoComplete="current-password" placeholder="Password" aria-label="Password"
               value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <p className="small down">{error}</p>}
        <button className="btn primary" type="submit" disabled={busy || !password}>{busy ? <span className="spin" /> : "Sign in"}</button>
      </form>
    </main>
  );
}
