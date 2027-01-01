"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The frame around every page: the pages at the left (icons only on a narrow
// window, a bar at the bottom on a phone), a header with the page's name, the
// prices' state, the clock and the account, the watchlist's prices under it,
// and the status bar at the bottom.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { IconAbout, IconAlerts, IconAnalysis, IconBroker, IconDesk, IconHistory, IconLive, IconModels, IconPortfolio, IconRisk, IconServer, IconSettings } from "./Icons";
import logo from "./apex-logo.png";
import { Disclaimer } from "./Disclaimer";
import { useMt5 } from "./Mt5Account";
import { useApp } from "./StateProvider";
import { BASE_PATH } from "@/lib/base";
import { SITE_NAME } from "@/lib/brand";
import { ago, price, signedPct } from "@/lib/format";

// Only the owner account (fahad) sees the owner-only pages; every other account
// sees Live, History, Portfolio, Risk, its own MT5 and About. The pages
// are also enforced on the server (proxy.ts), so this only hides the links.
const OWNER = "fahad";
// The menu, in groups: trading, the broker's side, the AI, the site itself.
const PAGES = [
  { href: "/", title: "Live", long: "Live Trading", icon: IconLive, owner: false, group: 0 },
  { href: "/history", title: "History", long: "Trade History", icon: IconHistory, owner: false, group: 0 },
  { href: "/portfolio", title: "Portfolio", long: "Portfolio", icon: IconPortfolio, owner: false, group: 0 },
  { href: "/risk", title: "Risk", long: "Risk Manager", icon: IconRisk, owner: false, group: 0 },
  { href: "/mt5", title: "MT5", long: "MetaTrader 5", icon: IconServer, owner: false, group: 1 },
  { href: "/broker", title: "Broker", long: "Broker", icon: IconBroker, owner: true, group: 1 },
  { href: "/alerts", title: "Alerts", long: "Alerts", icon: IconAlerts, owner: true, group: 1 },
  { href: "/analysis", title: "Analysis", long: "AI Analysis", icon: IconAnalysis, owner: true, group: 2 },
  { href: "/desk", title: "Desk", long: "AI Desk", icon: IconDesk, owner: true, group: 2 },
  { href: "/models", title: "Models", long: "Model Panel", icon: IconModels, owner: true, group: 2 },
  { href: "/settings", title: "Settings", long: "Settings", icon: IconSettings, owner: true, group: 3 },
  { href: "/about", title: "About", long: "About", icon: IconAbout, owner: false, group: 3 },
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
  if (!now) return <span className="clock mono">--:--:--</span>;
  const utc = now.toISOString().slice(11, 19);
  return (
    <span className="clock mono" title={`Your time ${now.toLocaleTimeString("en-GB")} · UTC ${utc}`}>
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

function Side() {
  const path = usePathname();
  const { state } = useApp();
  const pages = pagesFor(state?.user);
  return (
    <aside className="side">
      <Link href="/" className="brand" aria-label={`${SITE_NAME}: Live Trading`}><Logo height={32} /><span>{SITE_NAME}</span></Link>
      <nav aria-label="Pages">
        {pages.map(({ href, title, long, icon: Icon, group }, i) => (
          <Fragment key={href}>
            {i > 0 && pages[i - 1].group !== group && <hr />}
            <Link href={href} className={`side-link${path === href ? " active" : ""}`} aria-current={path === href ? "page" : undefined} title={long}>
              <Icon aria-hidden /><span>{title}</span>
            </Link>
          </Fragment>
        ))}
      </nav>
    </aside>
  );
}

function Header() {
  const path = usePathname();
  const { state } = useApp();
  const feed = !state ? "" : state.dataError ? " off" : state.source.demo ? " demo" : "";
  return (
    <header className="head">
      <Link href="/" className="head-brand" aria-label={`${SITE_NAME}: Live Trading`}><Logo height={32} /></Link>
      <h1>{PAGES.find((p) => p.href === path)?.long ?? SITE_NAME}</h1>
      {state && (
        <span className={`feed${feed}`} title={state.dataError || `Prices: ${state.source.label}`}>
          <span className="dot" />{state.dataError ? "No prices" : state.source.demo ? "Demo prices" : "Live prices"}
        </span>
      )}
      <Clock />
      {state?.signIn && <UserMenu user={state.user} />}
    </header>
  );
}

// The watchlist's prices under the header; one opens its chart. The Live page
// has them in its own watchlist.
function Quotes() {
  const { state, setChart } = useApp();
  const router = useRouter();
  if (usePathname() === "/" || !state?.watchlist.length) return null;
  return (
    <div className="quotes" aria-label="Watchlist prices">
      {state.watchlist.map((w) => (
        <button key={w.symbol} className="quote" title={`Open the chart of ${w.name}`}
                onClick={() => { void setChart({ symbol: w.symbol }); router.push("/"); }}>
          <b>{w.name}</b><span>{price(w.price)}</span><span className={w.changePct >= 0 ? "up" : "down"}>{signedPct(w.changePct)}</span>
        </button>
      ))}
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
      <span className={state.dataError ? "down" : ""}>Prices: {state.source.label}</span>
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
  const bar = useRef<HTMLElement>(null);
  // More pages than fit: the open one is brought into sight.
  useEffect(() => {
    const on = bar.current?.querySelector<HTMLElement>(".active");
    if (bar.current && on) bar.current.scrollLeft = on.offsetLeft - (bar.current.clientWidth - on.offsetWidth) / 2;
  }, [path, state?.user]);
  return (
    <nav className="dock" aria-label="Pages" ref={bar}>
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
  return (
    <div className="app">
      <Side />
      <div className="column">
        <Header />
        <Disclaimer />
        <Quotes />
        <main className="stage">{children}</main>
        <StatusBar />
      </div>
      <Dock />
    </div>
  );
}
