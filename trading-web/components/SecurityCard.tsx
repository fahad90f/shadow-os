"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Settings → Sign-in security: the second step (authenticator app), its
// recovery codes, and the devices signed in to this account (app/api/security).
import { useCallback, useEffect, useState } from "react";
import { Card } from "./ui";
import { BASE_PATH } from "@/lib/base";
import { stamp } from "@/lib/format";

interface SessionView { current: boolean; created: number; lastSeen: number; ip: string; country: string; agent: string }
interface Security { mfa: { available: boolean; required: boolean; enabled: boolean; recoveryLeft: number }; sessions: SessionView[] }

const API = `${BASE_PATH}/api/security`;
const post = (body: Record<string, unknown>) => fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// "Chrome on Windows" from a browser's user agent, roughly.
function device(agent: string): string {
  const browser = /Edg\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Chrome\//.test(agent) ? "Chrome" : /Firefox\//.test(agent) ? "Firefox" : /Safari\//.test(agent) ? "Safari" : "A browser";
  const os = /Windows/.test(agent) ? "Windows" : /Android/.test(agent) ? "Android" : /iPhone|iPad/.test(agent) ? "iOS" : /Mac OS X/.test(agent) ? "macOS" : /Linux/.test(agent) ? "Linux" : "";
  return os ? `${browser} on ${os}` : browser;
}

export function SecurityCard({ toast }: { toast: (text: string, kind?: "info" | "success" | "error") => void }) {
  const [data, setData] = useState<Security | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(API, { cache: "no-store" });
    if (r.ok) setData(await r.json());
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      const r = await post(body);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) toast(j.error || "That did not work.", "error");
      else {
        if (Array.isArray(j.recoveryCodes)) setCodes(j.recoveryCodes);
        toast(typeof j.ended === "number" ? `${j.ended} other device${j.ended === 1 ? "" : "s"} signed out.` : done, "success");
        await load();
      }
    } catch {
      toast("The server did not answer; try again.", "error");
    }
    setBusy(false);
  };

  if (!data) return null;
  const { mfa } = data;
  return (
    <Card title="Sign-in security">
      <div className="col" style={{ gap: 10 }}>
        <p className="small" style={{ lineHeight: 1.5 }}>
          Two-step sign-in:{" "}
          {mfa.enabled ? <b className="up">on</b> : mfa.available ? <b className="down">off</b> : <span className="muted">not available on this server yet</span>}
          {mfa.enabled && <span className="muted"> — {mfa.recoveryLeft} recovery code{mfa.recoveryLeft === 1 ? "" : "s"} left</span>}
          {mfa.required && <span className="muted"> (required for every account)</span>}
        </p>
        <div className="row wrap" style={{ gap: 8 }}>
          {!mfa.enabled && mfa.available && <a className="btn primary" href={`${BASE_PATH}/mfa-setup`}>Set up</a>}
          {mfa.enabled && (
            <button className="btn" disabled={busy} onClick={() => {
              const code = window.prompt("New recovery codes (the old ones stop working). Type a code from your authenticator app:");
              if (code) void act({ action: "recovery", code }, "New recovery codes made.");
            }}>New recovery codes</button>
          )}
          {mfa.enabled && !mfa.required && (
            <button className="btn danger" disabled={busy} onClick={() => {
              const password = window.prompt("Turn two-step sign-in off. Your password:");
              const code = password ? window.prompt("And a code from your authenticator app:") : null;
              if (password && code) void act({ action: "disable", password, code }, "Two-step sign-in turned off.");
            }}>Turn off</button>
          )}
          <button className="btn" disabled={busy || data.sessions.length < 2} onClick={() => {
            if (window.confirm("Sign out every other device signed in to this account?")) void act({ action: "signout-others" }, "Other devices signed out.");
          }}>Sign out other devices</button>
        </div>
        {codes && (
          <div className="col" style={{ gap: 6 }}>
            <p className="small"><b>Your new recovery codes</b> — keep them somewhere safe; each signs you in once. Shown only now.</p>
            <pre className="mono" style={{ columns: 2, background: "rgba(255,255,255,.06)", padding: 12, borderRadius: 8 }}>{codes.join("\n")}</pre>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn small" onClick={() => navigator.clipboard?.writeText(codes.join("\n"))}>Copy</button>
              <button className="btn small" onClick={() => setCodes(null)}>I have saved them</button>
            </div>
          </div>
        )}
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Device</th><th>Where</th><th>Signed in</th><th>Last used</th></tr></thead>
            <tbody>
              {data.sessions.map((s, i) => (
                <tr key={i}>
                  <td className="small">{device(s.agent)}{s.current && <span className="badge" style={{ marginLeft: 8 }}>this one</span>}</td>
                  <td className="small muted">{s.country || "?"} · {s.ip}</td>
                  <td className="small muted">{stamp(s.created)}</td>
                  <td className="small muted">{stamp(s.lastSeen)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="tiny muted">A sign-in lasts 7 days at most, and ends after 24 hours unused. Changing the password signs out everywhere.</p>
      </div>
    </Card>
  );
}
