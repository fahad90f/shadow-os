"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Admin dashboard (/admin/dashboard): every account at a glance, the open trades
// and where their stops are, the trade history, the accounts (there is no
// sign-up: the admin makes them here), their MetaTrader 5 on the Windows VPS,
// how both servers stand, and the accounts' settings. It has its own
// sign-in, ADMIN_PASSWORD in the server's environment and an authenticator's
// code, and its own frame; it is not linked from the site's menu. A manager
// (lib/managers.ts) signs in here too and gets only the pages of what the admin
// ticked; the API refuses the rest whatever the page shows.
import { useCallback, useEffect, useState } from "react";
import { Accounts } from "@/components/admin/Accounts";
import { History } from "@/components/admin/History";
import { Login } from "@/components/admin/Login";
import { Mt5Host } from "@/components/admin/Mt5Host";
import { OpenTrades } from "@/components/admin/OpenTrades";
import { Overview } from "@/components/admin/Overview";
import { callAdmin, type AdminAccount } from "@/components/admin/parts";
import { Settings } from "@/components/admin/Settings";
import { Vps } from "@/components/admin/Vps";
import { IconExit, IconGrid, IconHistory, IconLive, IconServer, IconPulse, IconSettings, IconUsers } from "@/components/Icons";
import { Logo } from "@/components/Shell";
import { useApp } from "@/components/StateProvider";
import { BASE_PATH } from "@/lib/base";
import { SITE_NAME } from "@/lib/brand";
import { may, type Power, type Staff } from "@/lib/powers";
import "@/components/admin/admin.css";

const VIEWS = [
  { id: "overview", title: "Overview", sub: "All accounts at a glance", icon: IconGrid },
  { id: "trades", title: "Open trades", sub: "What is open now, and where the stops are", icon: IconLive },
  { id: "history", title: "Trade history", sub: "Closed trades of each account", icon: IconHistory },
  { id: "accounts", title: "Accounts", sub: "Who can sign in", icon: IconUsers },
  { id: "mt5", title: "MT5 server", sub: "Your Windows VPS, with a MetaTrader 5 for every account", icon: IconServer },
  { id: "vps", title: "VPS status", sub: "Both servers, with all their figures", icon: IconPulse },
  { id: "settings", title: "Settings", sub: "How each account trades", icon: IconSettings },
] as const;
type View = (typeof VIEWS)[number]["id"];
// The pages a manager gets, each for any of these; the others are the admin's.
const FOR: Partial<Record<View, Power[]>> = { trades: ["trades"], accounts: ["accounts"], mt5: ["mt5"], settings: ["risk", "pairs", "switch"] };
const pagesOf = (me: Staff) => VIEWS.filter((v) => me.admin || FOR[v.id]?.some((p) => may(me, p)));
type Phase = { kind: "loading" } | { kind: "login"; note?: string } | { kind: "shut"; note: string } | { kind: "ready" };
const POLL_MS = 5000;

const viewIn = (hash: string): View => VIEWS.find((v) => `#${v.id}` === hash)?.id ?? "overview";
const ADMIN: Staff = { admin: true, name: "admin", can: [] };

export default function AdminDashboard() {
  const { toast } = useApp();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [view, setView] = useState<View>("overview");
  const [who, setWho] = useState(""); // the account looked at; "": all of them, or the first
  const [data, setData] = useState<{ now: number; accounts: AdminAccount[]; me: Staff } | null>(null);
  const [lost, setLost] = useState(""); // why the last read failed, while older figures are shown

  const update = useCallback((body: Record<string, unknown>) => {
    if (Array.isArray(body.accounts)) setData({ now: Number(body.now) || Date.now(), accounts: body.accounts as AdminAccount[], me: (body.me as Staff | undefined) ?? ADMIN });
  }, []);
  const expired = useCallback(() => setPhase((p) => (p.kind === "ready" ? { kind: "login", note: "Your sign-in has ended. Sign in again." } : { kind: "login" })), []);
  const load = useCallback(async () => {
    const a = await callAdmin("positions");
    if (a.status === 503) return setPhase({ kind: "shut", note: a.error });
    if (a.status === 401) return expired();
    if (!a.ok) {
      setLost(a.error);
      setPhase((p) => (p.kind === "loading" ? { kind: "login", note: a.error } : p));
      return;
    }
    setLost("");
    update(a.body);
    setPhase({ kind: "ready" });
  }, [expired, update]);

  useEffect(() => {
    void load();
    const follow = () => setView(viewIn(window.location.hash));
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [load]);
  const ready = phase.kind === "ready";
  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [ready, load]);

  const go = (to: View, account?: string) => {
    if (account !== undefined) setWho(account);
    window.location.hash = to;
    window.scrollTo({ top: 0 });
  };
  const signOut = async () => {
    await callAdmin("login", undefined, "DELETE");
    setData(null);
    setPhase({ kind: "login" });
  };

  if (phase.kind === "loading") return <div className="adm"><div className="adm-gate"><span className="spin" /></div></div>;
  if (phase.kind === "shut") return <div className="adm"><div className="adm-gate"><div className="adm-gate-card"><h1>The admin dashboard is shut</h1><p className="adm-text">{phase.note}</p></div></div></div>;
  if (phase.kind === "login") return <div className="adm"><Login note={phase.note} onDone={() => void load()} /></div>;

  const accounts = data?.accounts ?? [], now = data?.now ?? Date.now(), me = data?.me ?? ADMIN;
  const pages = pagesOf(me);
  const here = pages.find((v) => v.id === view) ?? pages[0];
  const open = accounts.reduce((s, a) => s + a.positions.length, 0);
  return (
    <div className="adm adm-frame">
      <aside className="adm-nav">
        <div className="adm-brand"><Logo height={32} /><span>{SITE_NAME}<small>{me.admin ? "Admin" : me.name}</small></span></div>
        <nav aria-label="Admin pages">
          {pages.map(({ id, title, icon: Icon }) => (
            <a key={id} href={`#${id}`} className={id === here.id ? "on" : ""} aria-current={id === here.id ? "page" : undefined}>
              <Icon aria-hidden /><span>{title}</span>{id === "trades" && open > 0 && <em>{open}</em>}
            </a>
          ))}
        </nav>
        <div className="adm-nav-foot">
          <a href={`${BASE_PATH}/`}><IconLive aria-hidden /><span>Trading site</span></a>
          <button type="button" onClick={() => void signOut()}><IconExit aria-hidden /><span>Sign out</span></button>
        </div>
      </aside>
      <main className="adm-main">
        <header className="adm-head">
          <div><h1>{here.title}</h1><p>{here.sub}</p></div>
          <span className={`adm-live${lost ? " lost" : ""}`} role="status">{lost ? "Not up to date: the server did not answer" : "Up to date"}</span>
        </header>
        {here.id === "overview" && <Overview accounts={accounts} now={now} openAccount={(u) => go("history", u)} openTrades={(u) => go("trades", u)} />}
        {here.id === "trades" && <OpenTrades me={me} accounts={accounts} who={who} setWho={setWho} now={now} update={update} expired={expired} toast={toast} />}
        {here.id === "history" && <History accounts={accounts} who={who} setWho={setWho} expired={expired} changed={() => void load()} toast={toast} />}
        {here.id === "accounts" && <Accounts me={me} accounts={accounts} now={now} expired={expired} changed={() => void load()} openTrades={(u) => go("history", u)} openSettings={(u) => go("settings", u)} toast={toast} />}
        {here.id === "mt5" && <Mt5Host me={me} expired={expired} toast={toast} />}
        {here.id === "vps" && <Vps expired={expired} toast={toast} />}
        {here.id === "settings" && <Settings me={me} accounts={accounts} who={who} setWho={setWho} expired={expired} changed={() => void load()} toast={toast} />}
      </main>
    </div>
  );
}
