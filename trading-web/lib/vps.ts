// SPDX-License-Identifier: GPL-3.0-or-later
// Both servers for the admin dashboard's VPS page: the Windows VPS that runs
// MetaTrader 5 (as its program last said) and the server this site runs on (as
// the site sees it), and what about them needs a look.
import { mt5View, VPS_VERSION, type Mt5Account, type Mt5Agent, type Mt5Usage } from "./mt5host";
import { siteApp, siteDatabase, siteMachine, siteServices, type Job, type Service, type SiteApp, type SiteDatabase } from "./siteserver";
import { timerSeen, timerView, type TimerView } from "./timer";
import { diskUsed, loadView, noteLoad, ramUsed, type LoadView, type Machine } from "./vpsload";

export interface Terminal extends Mt5Usage {
  user: string;
  login: string;
  server: string; // the broker's
  health: Mt5Account["health"];
  text: string;
  seen: number; // when its EA last wrote; 0: not yet
  ping: number | null; // to the broker, in ms
  build: number; // of the MetaTrader 5; 0: not known
  version: string; // of the EA
  open: number; // trades
}
export interface VpsView {
  now: number;
  mt5: {
    set: boolean; online: boolean; lastSeen: number; since: number; version: string; latest: string; problem: string;
    machine: Machine | null; agent: Mt5Agent | null; load: LoadView; terminals: Terminal[];
  };
  site: { machine: Machine; load: LoadView; app: SiteApp; database: SiteDatabase; services: Service[]; jobs: Job[]; bot: TimerView };
  troubles: string[]; // what needs a look, in words
}

const BUSY_MS = 15 * 60_000;

// What is wrong with a server's own figures.
export function machineTroubles(name: string, m: Machine, load: LoadView, now: number): string[] {
  const out: string[] = [], disk = diskUsed(m), ram = ramUsed(m);
  if (m.freeDiskGb < 3 || (disk !== null && disk >= 90)) out.push(`${name}: the disk is almost full (${m.freeDiskGb} GB free).`);
  if (ram >= 92) out.push(`${name}: the memory is almost full (${Math.round(ram)} % in use).`);
  const last = load.points.filter((p) => p.t > now - BUSY_MS);
  if (last.length >= 3 && last.every((p) => p.cpu >= 90)) out.push(`${name}: the processor has been full for ${Math.round(BUSY_MS / 60_000)} minutes.`);
  return out;
}

const HOUR = 3_600_000;
export function jobTroubles(jobs: Job[], now: number): string[] {
  return jobs.flatMap((j) => {
    if (j.state === "failed") return [`Website server: "${j.name}" failed the last time.`];
    if (j.state === "off") return [`Website server: "${j.name}" is switched off.`];
    // Twice its time without a run; an hour of grace (a new version goes in, the server was restarted).
    return j.every && j.last && now - j.last > 2 * j.every + HOUR ? [`Website server: "${j.name}" has not run for ${Math.round((now - j.last) / HOUR)} hours.`] : [];
  });
}

export async function vpsView(now = Date.now()): Promise<VpsView> {
  const [view, machine, own, database, seen] = await Promise.all([mt5View(now), siteMachine(), siteServices(now), siteDatabase(), timerSeen()]);
  await noteLoad("site", machine, now);
  const [mt5Load, siteLoad] = await Promise.all([loadView("mt5", now), loadView("site", now)]);
  const h = view.host, bot = timerView(seen, now);
  const terminals = view.accounts.filter((a) => a.login).map((a): Terminal => {
    const u = h.online ? h.usage[a.user] : undefined, s = a.status;
    return {
      user: a.user, login: a.login, server: s?.server || a.server, health: a.health, text: a.text, seen: s?.at ?? 0, ping: a.health === "running" ? s?.ping ?? null : null,
      build: s?.build ?? 0, version: s?.version ?? "", open: s?.positions.length ?? 0,
      ramMb: u?.ramMb ?? null, cpuPct: u?.cpuPct ?? null, since: u?.since ?? null, screen: u?.screen ?? null,
    };
  });
  const troubles: string[] = [];
  if (h.set && !h.online) troubles.push(h.lastSeen ? "MT5 VPS: it does not answer. No new trade reaches MetaTrader 5 until it does." : "MT5 VPS: it has not answered yet. Run the setup on it.");
  if (h.online && h.machine) troubles.push(...machineTroubles("MT5 VPS", h.machine, mt5Load, now));
  if (h.online) for (const t of terminals) if (t.health === "problem") troubles.push(`MT5 of ${t.user}: ${t.text}.`);
  troubles.push(...machineTroubles("Website server", machine, siteLoad, now));
  if (!database.ok) troubles.push("Website server: the database does not answer.");
  if (bot.state === "late" || bot.state === "stopped") troubles.push("The bot has not run for some minutes: its timer does not call.");
  for (const s of own.services) if (s.state === "failed" || s.state === "stopped") troubles.push(`Website server: "${s.name}" ${s.state === "failed" ? "has failed" : "is not running"}.`);
  troubles.push(...jobTroubles(own.jobs, now));
  return {
    now,
    mt5: { set: h.set, online: h.online, lastSeen: h.lastSeen, since: h.since, version: h.version, latest: VPS_VERSION, problem: h.problem, machine: h.machine, agent: h.agent, load: mt5Load, terminals },
    site: { machine, load: siteLoad, app: siteApp(), database, ...own, bot },
    troubles: troubles.map((t) => t.replace(/\.\.$/, ".")),
  };
}
