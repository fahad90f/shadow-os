// SPDX-License-Identifier: GPL-3.0-or-later
// The server this site runs on, as the site itself can see it: its load, its
// services (systemd) and this program. Read only; nothing here takes a word
// from outside.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { databaseFile, databaseKind } from "./db";
import { databaseFigures } from "./pgstore";
import { noteLoad, type Machine } from "./vpsload";

const read = (file: string) => { try { return fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8"); } catch { return ""; } };

// ---- its load --------------------------------------------------------------------------

interface Counted { at: number; busy: number; all: number; inBytes: number; outBytes: number }
interface Rates { cpuPct: number; inBps: number; outBps: number }
interface Memory { before: Counted | null; rates: Rates | null; services: { at: number; list: SiteServices } | null; asking: Promise<SiteServices> | null; spent: Map<string, { at: number; ns: number }> }
const memory: Memory = ((globalThis as { __siteserver?: Memory }).__siteserver ??= { before: null, rates: null, services: null, asking: null, spent: new Map() });

// Bytes in and out since the start, of the network cards (not of the ones inside the server).
export function networkBytes(text: string): { inBytes: number; outBytes: number } | null {
  let inBytes = 0, outBytes = 0, found = false;
  for (const line of text.split("\n")) {
    const m = /^\s*([^:\s]+):\s*(.+)$/.exec(line);
    if (!m || /^(lo|docker|veth|br-|virbr|tun|tap|wg|dummy|ifb)/.test(m[1])) continue;
    const f = m[2].trim().split(/\s+/).map(Number);
    if (f.length < 9 || !Number.isFinite(f[0]) || !Number.isFinite(f[8])) continue;
    inBytes += f[0];
    outBytes += f[8];
    found = true;
  }
  return found ? { inBytes, outBytes } : null;
}

function count(): Counted {
  let busy = 0, all = 0;
  for (const c of os.cpus()) {
    const t = c.times.user + c.times.nice + c.times.sys + c.times.irq;
    busy += t;
    all += t + c.times.idle;
  }
  return { at: Date.now(), busy, all, ...(networkBytes(read("/proc/net/dev")) ?? { inBytes: 0, outBytes: 0 }) };
}

// Since the last look, which is at most a minute ago (the bot's timer looks too); the first time, over a quarter of a second.
async function rates(): Promise<Rates & { now: Counted }> {
  let before = memory.before, now = count();
  if (!before || now.at - before.at > 120_000) {
    before = now;
    await new Promise((r) => setTimeout(r, 250));
    now = count();
  }
  const seconds = (now.at - before.at) / 1000;
  if (seconds >= 2 || !memory.rates) {
    const per = (a: number, b: number) => (seconds > 0 ? Math.max(0, Math.round((a - b) / seconds)) : 0);
    memory.rates = {
      cpuPct: now.all > before.all ? Math.round((1000 * (now.busy - before.busy)) / (now.all - before.all)) / 10 : 0,
      inBps: per(now.inBytes, before.inBytes), outBps: per(now.outBytes, before.outBytes),
    };
    memory.before = now;
  }
  return { ...memory.rates, now };
}

const infoMb = (text: string, name: string) => { const m = new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text); return m ? Math.round(Number(m[1]) / 1024) : null; };
const GB = 1024 ** 3;

export async function siteMachine(): Promise<Machine> {
  const r = await rates();
  const info = read("/proc/meminfo"), net = r.now.inBytes + r.now.outBytes > 0;
  let diskGb: number | null = null, freeDiskGb = 0, processes: number | null = null;
  try {
    const d = fs.statfsSync(/*turbopackIgnore: true*/ process.cwd());
    diskGb = Math.round((d.blocks * d.bsize * 10) / GB) / 10;
    freeDiskGb = Math.round((d.bavail * d.bsize * 10) / GB) / 10;
  } catch { /* not told here */ }
  try { processes = fs.readdirSync(/*turbopackIgnore: true*/ "/proc").filter((n) => /^\d+$/.test(n)).length; } catch { /* not Linux */ }
  const cpus = os.cpus();
  return {
    name: os.hostname(), os: /^PRETTY_NAME="?([^"\n]+)/m.exec(read("/etc/os-release"))?.[1] ?? `${os.type()} ${os.release()}`,
    cpus: cpus.length, cpuName: cpus[0]?.model.trim() ?? "", cpuPct: r.cpuPct,
    ramMb: Math.round(os.totalmem() / 1024 ** 2), freeRamMb: infoMb(info, "MemAvailable") ?? Math.round(os.freemem() / 1024 ** 2),
    swapMb: infoMb(info, "SwapTotal"), freeSwapMb: infoMb(info, "SwapFree"), diskGb, freeDiskGb,
    bootAt: Date.now() - Math.round(os.uptime()) * 1000,
    inBps: net ? r.inBps : null, outBps: net ? r.outBps : null, inBytes: net ? r.now.inBytes : null, outBytes: net ? r.now.outBytes : null,
    processes, restartNeeded: process.platform === "linux" ? fs.existsSync("/var/run/reboot-required") : null,
  };
}

// Once a minute, with the bot's timer: the last 24 hours are known whether a page is open or not.
export async function noteSite(now = Date.now()): Promise<void> {
  try {
    await noteLoad("site", await siteMachine(), now);
  } catch (e) {
    console.error("the server's load:", e); // never in the way of the bot
  }
}

// ---- its services ------------------------------------------------------------------------

export interface Service { name: string; unit: string; state: "running" | "starting" | "stopped" | "failed"; since: number; ramMb: number | null; cpuPct: number | null; restarts: number }
export interface Job { name: string; unit: string; state: "waiting" | "running" | "off" | "failed"; last: number; next: number; every: number }
export interface SiteServices { services: Service[]; jobs: Job[] }

const SERVICES: [string, string][] = [
  ["apexforex-bot.service", "Trading website and bot"],
  ["apexacademy-site.service", "Academy website"],
  ["apexacademy-bot.service", "Discord bot"],
  ["apexacademy-worker.service", "Lesson videos"],
  ["postgresql@*.service", "Database (PostgreSQL)"],
  ["caddy.service", "Web server (Caddy)"],
];
const HOUR = 3_600_000;
// every: how often it is due; 0: it does not matter when it last ran.
const JOBS: [string, string, number][] = [
  ["apexforex-tick", "Bot run", 60_000],
  ["apexforex-backup", "Backup of the trading site", 6 * HOUR],
  ["apexacademy-backup", "Backup of the academy site", 24 * HOUR],
  ["apexforex-update", "New versions of the trading site", 0],
  ["apexacademy-update", "New versions of the academy site", 0],
  ["apexacademy-jobs", "Academy housekeeping", HOUR],
  ["apexforex-lock", "Cloudflare's addresses", 7 * 24 * HOUR],
];

type Unit = Record<string, string>;
// "@1798580732" (--timestamp=unix) or, for the timers' own times, "Tue 2026-12-29 17:18:37 UTC".
export function unitTime(text = ""): number {
  if (/^@\d+/.test(text)) return Number(text.slice(1)) * 1000;
  const m = /(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC$/.exec(text);
  return m ? Date.parse(`${m[1]}T${m[2]}Z`) : 0;
}
export const parseUnits = (text: string): Unit[] =>
  text.split(/\n\s*\n/).map((block) => Object.fromEntries(block.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]))).filter((u) => u.Id && u.LoadState !== "not-found");

const whole = (v = "") => (/^\d{1,18}$/.test(v) ? Number(v) : null);

export function servicesOf(units: Unit[], now: number, spent = memory.spent): SiteServices {
  const byId = new Map(units.map((u) => [u.Id, u]));
  const services: Service[] = [], jobs: Job[] = [];
  for (const [id, name] of SERVICES) {
    const like = new RegExp(`^${id.replace(/[.]/g, "\\.").replace("*", ".+")}$`);
    for (const u of units.filter((x) => like.test(x.Id))) {
      const ns = whole(u.CPUUsageNSec), had = spent.get(u.Id), bytes = whole(u.MemoryCurrent);
      const seconds = had ? (now - had.at) / 1000 : 0;
      if (ns !== null) spent.set(u.Id, { at: now, ns });
      services.push({
        name, unit: u.Id, since: unitTime(u.ActiveEnterTimestamp), restarts: whole(u.NRestarts) ?? 0, ramMb: bytes === null ? null : Math.round(bytes / 1024 ** 2),
        state: u.ActiveState === "active" ? "running" : u.ActiveState === "failed" ? "failed" : /activating|reloading/.test(u.ActiveState) ? "starting" : "stopped",
        cpuPct: ns !== null && had && seconds > 0 && ns >= had.ns ? Math.round((ns - had.ns) / seconds / 1e6) / 10 : null, // of one core
      });
    }
  }
  for (const [id, name, every] of JOBS) {
    const timer = byId.get(`${id}.timer`), job = byId.get(`${id}.service`);
    if (!timer) continue;
    const off = timer.ActiveState !== "active";
    if (off && !every) continue; // switched off on purpose
    jobs.push({
      name, unit: `${id}.timer`, last: unitTime(timer.LastTriggerUSec), next: unitTime(timer.NextElapseUSecRealtime), every,
      state: job?.ActiveState === "failed" ? "failed" : off ? "off" : /^(active|activating)$/.test(job?.ActiveState ?? "") ? "running" : "waiting",
    });
  }
  return { services, jobs };
}

const NONE: SiteServices = { services: [], jobs: [] };
const SHOWN = "Id,LoadState,ActiveState,ActiveEnterTimestamp,MemoryCurrent,CPUUsageNSec,NRestarts,LastTriggerUSec,NextElapseUSecRealtime";

function askServices(): Promise<SiteServices> {
  const units = [...SERVICES.map(([u]) => u), ...JOBS.flatMap(([u]) => [`${u}.timer`, `${u}.service`])];
  return new Promise((done) => {
    execFile("systemctl", ["show", "--no-pager", "--timestamp=unix", "-p", SHOWN, ...units], { timeout: 4000, maxBuffer: 1_000_000, env: { PATH: "/usr/bin:/bin", TZ: "UTC", LC_ALL: "C" } as unknown as NodeJS.ProcessEnv },
      (error, out) => done(error ? NONE : servicesOf(parseUnits(out), Date.now())));
  });
}

// Asked at most every 10 seconds, and once at a time.
export async function siteServices(now = Date.now()): Promise<SiteServices> {
  if (process.platform !== "linux") return NONE;
  if (memory.services && now - memory.services.at < 10_000) return memory.services.list;
  memory.asking ??= askServices().finally(() => { memory.asking = null; });
  const list = await memory.asking;
  memory.services = { at: now, list };
  return list;
}

// ---- this program and its database ----------------------------------------------------------

export interface SiteApp { version: string; since: number; ramMb: number; node: string; load: number[] }
export function siteApp(): SiteApp {
  return {
    version: read(path.join(process.cwd(), ".apex-sha")).trim().slice(0, 12), since: Date.now() - Math.round(process.uptime() * 1000),
    ramMb: Math.round(process.memoryUsage().rss / 1024 ** 2), node: process.version, load: os.loadavg().map((v) => Math.round(v * 100) / 100),
  };
}

export interface SiteDatabase { kind: string; ok: boolean; sizeMb: number | null; answerMs: number | null; connections: number | null; version: string; since: number }
export async function siteDatabase(): Promise<SiteDatabase> {
  const kind = databaseKind(), none = { sizeMb: null, answerMs: null, connections: null, version: "", since: 0 };
  if (kind === "postgres") {
    const began = performance.now();
    try {
      const f = await databaseFigures();
      return { kind, ok: true, answerMs: Math.round((performance.now() - began) * 10) / 10, sizeMb: Math.round((f.bytes * 10) / 1024 ** 2) / 10, connections: f.connections, version: f.version.split(" ")[0], since: f.since };
    } catch (e) {
      console.error("the database's figures:", e);
      return { kind, ok: false, ...none };
    }
  }
  if (kind !== "file" && kind !== "temporary") return { kind, ok: true, ...none };
  try { return { kind, ok: true, ...none, sizeMb: Math.round((fs.statSync(/*turbopackIgnore: true*/ databaseFile()).size * 10) / 1024 ** 2) / 10 }; } catch { return { kind, ok: true, ...none }; }
}
