"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The frame around every page: the command deck at the top (the mark, the
// pages, the clock, the account), the ticker of the watchlist under it, the
// status bar at the bottom, and on a phone a dock of the pages.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { IconAbout, IconAlerts, IconAnalysis, IconBroker, IconDesk, IconHistory, IconLive, IconModels, IconPortfolio, IconRisk, IconServer, IconSettings } from "./Icons";
import logo from "./apex-logo.png";
import { Disclaimer } from "./Disclaimer";
import { useMt5 } from "./Mt5Account";
import { useApp } from "./StateProvider";
import { BASE_PATH } from "@/lib/base";
import { ago, price, signedPct } from "@/lib/format";

// Only the owner account (fahad) sees the owner-only pages; every other account
// sees Live, History, Portfolio, Risk, its own MT5 and About. The pages
// are also enforced on the server (proxy.ts), so this only hides the links.
const OWNER = "fahad";
const PAGES = [
  { href: "/", title: "Live", long: "Live Trading", icon: IconLive, owner: false },
  { href: "/analysis", title: "Analysis", long: "AI Analysis", icon: IconAnalysis, owner: true },
  { href: "/desk", title: "Desk", long: "AI Desk", icon: IconDesk, owner: true },
  { href: "/history", title: "History", long: "Trade History", icon: IconHistory, owner: false },
  { href: "/portfolio", title: "Portfolio", long: "Portfolio", icon: IconPortfolio, owner: false },
  { href: "/risk", title: "Risk", long: "Risk Manager", icon: IconRisk, owner: false },
  { href: "/mt5", title: "MT5", long: "Your MetaTrader 5 account", icon: IconServer, owner: false },
  { href: "/alerts", title: "Alerts", long: "Alerts and the MT5 bridge", icon: IconAlerts, owner: true },
  { href: "/broker", title: "Broker", long: "Broker: cTrader", icon: IconBroker, owner: true },
  { href: "/models", title: "Models", long: "Model Panel", icon: IconModels, owner: true },
  { href: "/settings", title: "Settings", long: "Settings", icon: IconSettings, owner: true },
  { href: "/about", title: "About", long: "About", icon: IconAbout, owner: false },
];

const pagesFor = (user: string | undefined) => PAGES.filter((p) => !p.owner || user === OWNER);

// The Apex Forex Academy logo, as on the academy site (apexacademypk.com). It is
// a static import, so it is served under /_next/, which the sign-in check skips.
export function Logo({ height = 44 }: { height?: number }) {
  return (
    <img className="logo" src={logo.src} width={Math.round((height * logo.width) / logo.height)} height={height} alt="" aria-hidden draggable={false} />
  );
}

function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!now) return <span className="deck-clock mono">--:--:--</span>;
  const utc = now.toISOString().slice(11, 19);
  return (
    <span className="deck-clock mono" title={`Your time ${now.toLocaleTimeString("en-GB")} · UTC ${utc}`}>
      {now.toLocaleTimeString("en-GB")}<small>UTC {utc.slice(0, 5)}</small>
    </span>
  );
}

function signOut() {
  void fetch(`${BASE_PATH}/api/login`, { method: "DELETE" }).catch(() => undefined).finally(() => {
    window.location.href = `${BASE_PATH}/login`;
  });
}

function UserMenu({ user }: { user: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div className="user" ref={ref}>
      <button className="user-chip" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} title="The account signed in on this browser">
        <span className="avatar">{user.slice(0, 1).toUpperCase()}</span>
        <span className="user-name">{user}</span>
        <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-note">Signed in as <strong>{user}</strong></div>
          <button role="menuitem" className="menu-item" onClick={signOut}>Sign out</button>
        </div>
      )}
    </div>
  );
}

function Deck() {
  const path = usePathname();
  const { state } = useApp();
  const rail = useRef<HTMLDivElement>(null);
  // The light under the page that is open slides to it.
  useLayoutEffect(() => {
    const place = () => {
      const r = rail.current;
      const on = r?.querySelector<HTMLElement>(".rail-link.active");
      if (!r) return;
      if (!on) { r.style.setProperty("--w", "0px"); return; }
      r.style.setProperty("--x", `${on.offsetLeft}px`);
      r.style.setProperty("--w", `${on.offsetWidth}px`);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [path, state?.user]);
  const live = state && !state.dataError;
  return (
    <header className="deck">
      <Link href="/" className="deck-brand" aria-label="Apex Forex Trading: Live Trading">
        <Logo />
        <span className="deck-word">APEX<b>FOREX</b></span>
      </Link>
      <nav className="rail" ref={rail} aria-label="Pages">
        <span className="rail-light" aria-hidden />
        {pagesFor(state?.user).map(({ href, title, long, icon: Icon }) => (
          <Link key={href} href={href} className={`rail-link${path === href ? " active" : ""}`} aria-current={path === href ? "page" : undefined} title={long}>
            <Icon aria-hidden />
            <span>{title}</span>
          </Link>
        ))}
      </nav>
      <div className="deck-right">
        <span className={`live-pill${live ? "" : " off"}`} title={state ? state.dataError || `Prices: ${state.source.label}` : "Connecting"}>
          <span className="dot" />{state ? (state.dataError ? "No prices" : state.source.demo ? "Demo" : "Live") : "…"}
        </span>
        <Clock />
        {state?.signIn && <UserMenu user={state.user} />}
      </div>
    </header>
  );
}

function Ticker() {
  const { state, setChart } = useApp();
  const router = useRouter();
  const path = usePathname();
  if (!state || !state.watchlist.length) return <div className="ticker" aria-hidden />;
  const items = state.watchlist;
  const go = (symbol: string) => {
    void setChart({ symbol });
    if (path !== "/") router.push("/");
  };
  const row = (copy: number) => items.map((w) => (
    <button key={`${copy}-${w.symbol}`} className={`tick${w.symbol === state.chart.symbol ? " on" : ""}`} onClick={() => go(w.symbol)}
            tabIndex={copy ? -1 : 0} aria-hidden={copy ? true : undefined} title={`Chart ${w.name}`}>
      <span className="tick-name">{w.name}</span>
      <span className="mono">{price(w.price)}</span>
      <span className={`mono ${w.changePct >= 0 ? "up" : "down"}`}>{w.changePct >= 0 ? "▲" : "▼"} {signedPct(w.changePct)}</span>
    </button>
  ));
  return (
    <div className="ticker" aria-label="Watchlist prices">
      <div className="ticker-track" style={{ animationDuration: `${Math.max(24, items.length * 7)}s` }}>
        {row(0)}{row(1)}
      </div>
    </div>
  );
}

function StatusBar() {
  const { state } = useApp();
  const mt5 = useMt5();
  if (!state) return <footer className="statusbar"><span className="muted">Connecting…</span></footer>;
  const t = state.bot.timer;
  return (
    <footer className="statusbar">
      <span className={state.dataError ? "down" : "up"}><span className="dot" /> {state.source.label}</span>
      <span>Bot checked {ago(state.bot.lastTick, state.now)}</span>
      <span className={t.state === "stopped" ? "down" : ""} title="What runs the bot with no page open: Settings → Automation">
        {t.state === "never" ? "Timer: none (runs with a page open)"
          : t.state === "stopped" ? `Timer: stopped, last call ${ago(t.last, state.now)}`
            : t.state === "running" ? `Timer: on, called ${ago(t.last, state.now)}`
              : `Timer: last call ${ago(t.last, state.now)}`}
      </span>
      <span>
        {state.database === "postgres" ? "Database: PostgreSQL (this server)" : state.database === "supabase" ? "Database: Supabase" : state.database === "temporary" ? "Database: JSON file, temporary (/tmp)" : state.database === "blob" ? "Database: JSON in Vercel Blob" : "Database: JSON file"}
      </span>
      <span className="spacer" />
      <span>{mt5 ? `MT5 account ${mt5.login}` : "Paper account"} · {state.settings.autoTrade ? "auto trade on" : "auto trade off"}</span>
    </footer>
  );
}

function Dock() {
  const path = usePathname();
  const { state } = useApp();
  return (
    <nav className="dock" aria-label="Pages">
      {pagesFor(state?.user).map(({ href, title, long, icon: Icon }) => (
        <Link key={href} href={href} className={`dock-link${path === href ? " active" : ""}`} aria-current={path === href ? "page" : undefined} title={long}>
          <Icon aria-hidden /><span>{title}</span>
        </Link>
      ))}
    </nav>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  // The admin dashboard has its own sign-in and its own frame (components/admin).
  return usePathname().startsWith("/admin") ? <>{children}</> : <Frame>{children}</Frame>;
}

function Frame({ children }: { children: ReactNode }) {
  // A soft light follows the pointer across the page.
  useEffect(() => {
    if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let frame = 0;
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        document.documentElement.style.setProperty("--cx", `${e.clientX}px`);
        document.documentElement.style.setProperty("--cy", `${e.clientY}px`);
      });
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => { cancelAnimationFrame(frame); window.removeEventListener("pointermove", move); };
  }, []);
  return (
    <div className="app">
      <div className="spotlight" aria-hidden />
      <Deck />
      <Disclaimer />
      <Ticker />
      <main className="stage">{children}</main>
      <StatusBar />
      <Dock />
    </div>
  );
}
