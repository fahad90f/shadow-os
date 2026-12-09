"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Sign in with an account's username and password. There is no sign-up: the
// admin creates the accounts (admin dashboard).
import { useState } from "react";
import { BrandMark } from "@/components/Icons";
import { BASE_PATH } from "@/lib/base";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <form className="card col" style={{ width: "min(360px, 100%)", gap: 14, padding: 24 }} onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          const r = await fetch(`${BASE_PATH}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
          if (r.ok) {
            window.location.href = `${BASE_PATH}/`;
            return;
          }
          setError((await r.json().catch(() => ({}))).error || "Wrong username or password.");
        } catch {
          setError("The server did not answer; try again.");
        }
        setBusy(false);
      }}>
        <div className="row"><BrandMark width={32} height={32} aria-hidden /><h1 style={{ fontSize: 18 }}>Shadow Trading</h1></div>
        <p className="small muted">Sign in with your account. Accounts are created by the admin; ask the admin for yours.</p>
        <input className="input" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="Username" aria-label="Username"
               value={username} onChange={(e) => setUsername(e.target.value)} />
        <input className="input" type="password" autoComplete="current-password" placeholder="Password" aria-label="Password"
               value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <p className="small down" role="alert">{error}</p>}
        <button className="btn primary" type="submit" disabled={busy || !username.trim() || !password}>{busy ? <span className="spin" /> : "Sign in"}</button>
      </form>
    </main>
  );
}
