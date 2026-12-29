// SPDX-License-Identifier: GPL-3.0-or-later
// How busy the two servers are: the Windows VPS that runs MetaTrader 5 (its
// program says it with every question, lib/mt5host.ts) and the server this site
// runs on (lib/siteserver.ts). The figures of the moment, and those of the last
// 24 hours in steps of five minutes, for the admin dashboard (lib/vps.ts).
import { getJson, setJson } from "./db";

// null: not known (an older program on the VPS does not say it).
export interface Machine {
  name: string;
  os: string;
  cpus: number;
  cpuName: string; // "": not known
  cpuPct: number;
  ramMb: number;
  freeRamMb: number;
  swapMb: number | null; // memory kept on the disk (Windows: the page file)
  freeSwapMb: number | null;
  diskGb: number | null;
  freeDiskGb: number;
  bootAt: number | null; // when the server was started
  inBps: number | null; // network, bytes a second
  outBps: number | null;
  inBytes: number | null; // since the server was started
  outBytes: number | null;
  processes: number | null;
  restartNeeded: boolean | null; // to finish installing updates
}

export const LOAD_STEP = 5 * 60_000;
export const LOAD_SPAN = 24 * 3_600_000;
const MINUTE = 60_000;
const SAVE_MS = 60_000;

// Five minutes: t, its start; n readings; the processor's average and highest, memory and disk in
// use, all in %; in how many of its minutes the server was heard, and the last of them.
interface Step { t: number; n: number; cpu: number; top: number; ram: number; disk: number; heard: number; minute: number }
export type Server = "mt5" | "site";
interface Kept { steps: Step[]; saved: number }
const memory: Record<Server, Kept | null> = ((globalThis as { __vpsload?: Record<Server, Kept | null> }).__vpsload ??= { mt5: null, site: null });

const KEY: Record<Server, string> = { mt5: "vps:load:mt5", site: "vps:load:site" };
const FIELDS = ["t", "n", "cpu", "top", "ram", "disk", "heard", "minute"] as const;
const round = (v: number) => Math.round(v * 10) / 10;
const used = (all: number | null, free: number) => (all && all > 0 ? Math.min(100, Math.max(0, 100 * (1 - free / all))) : 0);
export const ramUsed = (m: Machine) => used(m.ramMb, m.freeRamMb);
export const diskUsed = (m: Machine) => (m.diskGb ? used(m.diskGb, m.freeDiskGb) : null);

async function kept(server: Server): Promise<Kept> {
  const have = memory[server];
  if (have) return have;
  const rows = await getJson<unknown>(KEY[server], []);
  const steps = (Array.isArray(rows) ? rows : []).filter((r): r is number[] => Array.isArray(r) && r.length === FIELDS.length && r.every((v) => Number.isFinite(v)))
    .map((r) => Object.fromEntries(FIELDS.map((f, i) => [f, r[i]])) as unknown as Step);
  return (memory[server] ??= { steps, saved: 0 });
}

// Only for the tests: as after a restart of this site.
export function forgetLoad(): void {
  memory.mt5 = memory.site = null;
}

export async function noteLoad(server: Server, m: Machine, now = Date.now()): Promise<void> {
  if (!(m.ramMb > 0)) return;
  const k = await kept(server);
  const t = Math.floor(now / LOAD_STEP) * LOAD_STEP, minute = Math.floor(now / MINUTE);
  let s = k.steps.at(-1);
  if (!s || s.t < t) {
    k.steps = k.steps.filter((x) => x.t > now - LOAD_SPAN - LOAD_STEP);
    k.steps.push((s = { t, n: 0, cpu: 0, top: 0, ram: 0, disk: 0, heard: 0, minute: 0 }));
  }
  s.n++;
  s.cpu += (m.cpuPct - s.cpu) / s.n;
  s.top = Math.max(s.top, m.cpuPct);
  s.ram += (ramUsed(m) - s.ram) / s.n;
  s.disk = diskUsed(m) ?? 0;
  if (minute > s.minute) {
    s.heard++;
    s.minute = minute;
  }
  if (now - k.saved < SAVE_MS) return;
  k.saved = now;
  await setJson(KEY[server], k.steps.map((x) => FIELDS.map((f) => (f === "cpu" || f === "ram" || f === "disk" || f === "top" ? round(x[f]) : x[f]))));
}

export interface LoadPoint { t: number; cpu: number; top: number; ram: number }
export interface LoadView {
  points: LoadPoint[]; // the oldest first; none where the server was not heard
  answered: number | null; // in % of the minutes of these 24 hours (of the time it is known); null: not yet known
  cpu: number | null; // the averages and the highest of these hours
  top: number | null;
  ram: number | null;
}

export async function loadView(server: Server, now = Date.now()): Promise<LoadView> {
  const steps = (await kept(server)).steps.filter((s) => s.t > now - LOAD_SPAN);
  // Only whole steps count: not the one under way, nor the one it was first heard in.
  const from = steps.length ? steps[0].t + LOAD_STEP : 0, to = Math.floor(now / LOAD_STEP) * LOAD_STEP;
  const minutes = (to - from) / MINUTE;
  const heard = steps.reduce((sum, s) => sum + (s.t >= from && s.t < to ? s.heard : 0), 0);
  const mean = (f: "cpu" | "ram") => (steps.length ? round(steps.reduce((sum, s) => sum + s[f], 0) / steps.length) : null);
  return {
    points: steps.map((s) => ({ t: s.t, cpu: round(s.cpu), top: round(s.top), ram: round(s.ram) })),
    answered: steps.length && minutes > 0 ? Math.min(100, Math.floor((1000 * heard) / minutes) / 10) : null,
    cpu: mean("cpu"), ram: mean("ram"), top: steps.length ? round(Math.max(...steps.map((s) => s.top))) : null,
  };
}
