"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BrandMark, IconAbout, IconAnalysis, IconDesk, IconHistory, IconLive, IconModels, IconPortfolio, IconRisk, IconSettings } from "./Icons";
import { useApp } from "./StateProvider";
import { BASE_PATH } from "@/lib/base";
import { ago } from "@/lib/format";

const PAGES = [
  { href: "/", title: "Live Trading", icon: IconLive },
  { href: "/analysis", title: "AI Analysis", icon: IconAnalysis },
  { href: "/desk", title: "AI Desk", icon: IconDesk },
  { href: "/history", title: "Trade History", icon: IconHistory },
  { href: "/portfolio", title: "Portfolio", icon: IconPortfolio },
  { href: "/risk", title: "Risk Manager", icon: IconRisk },
  { href: "/models", title: "Model Panel", icon: IconModels },
  { href: "/settings", title: "Settings", icon: IconSettings },
  { href: "/about", title: "About", icon: IconAbout },
];

export function Sidebar() {
  const path = usePathname();
  const { state } = useApp();
  return (
    <nav className="sidebar" aria-label="Pages">
      <div className="brand">
        <span className="brand-mark-wrap"><BrandMark className="brand-mark" aria-hidden /></span>
        <div>
          <div className="brand-name gradient-text">Shadow Trading</div>
          <div className="brand-sub">SBT strategy · paper account</div>
        </div>
      </div>
      {PAGES.map(({ href, title, icon: Icon }) => (
        <Link key={href} href={href} className={`nav-link${path === href ? " active" : ""}`} aria-current={path === href ? "page" : undefined} title={title}>
          <Icon aria-hidden />
          <span>{title}</span>
        </Link>
      ))}
      <div className="sidebar-foot small">
        {state ? (
          <div className="col" style={{ gap: 4 }}>
            <div className="row">
              <span className={`dot ${state.dataError ? "down" : "up"}`} />
              <span className="dim">{state.source.label}</span>
            </div>
            <div className="muted tiny">Bot checked {ago(state.bot.lastTick, state.now)}</div>
            <div className={`tiny ${state.bot.timer.state === "stopped" ? "down" : "muted"}`}
                 title="What runs the bot with no page open: Settings → Automation">
              {state.bot.timer.state === "never" ? "Timer: none (runs with a page open)"
                : state.bot.timer.state === "stopped" ? `Timer: stopped, last call ${ago(state.bot.timer.last, state.now)}`
                  : state.bot.timer.state === "running" ? `Timer: on, called ${ago(state.bot.timer.last, state.now)}`
                    : `Timer: last call ${ago(state.bot.timer.last, state.now)}`}
            </div>
            <div className="muted tiny">
              {state.database === "supabase" ? "Database: Supabase" : state.database === "temporary" ? "Database: JSON file, temporary (/tmp)" : state.database === "blob" ? "Database: JSON in Vercel Blob (permanent)" : "Database: JSON file"}
            </div>
            {state.signIn && (
              <div className="row tiny" style={{ gap: 6, marginTop: 4 }}>
                <span className="dim" title="The account signed in on this browser">Signed in: <strong>{state.user}</strong></span>
                <button className="btn small ghost" style={{ padding: "1px 6px" }} onClick={async () => {
                  await fetch(`${BASE_PATH}/api/login`, { method: "DELETE" }).catch(() => undefined);
                  window.location.href = `${BASE_PATH}/login`;
                }}>Sign out</button>
              </div>
            )}
          </div>
        ) : (
          <span className="muted tiny">Connecting…</span>
        )}
      </div>
    </nav>
  );
}
