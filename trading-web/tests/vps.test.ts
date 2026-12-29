// SPDX-License-Identifier: GPL-3.0-or-later
// Both servers on the admin dashboard (lib/vpsload.ts, lib/siteserver.ts,
// lib/vps.ts, /api/admin/vps). A fresh JSON database file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Machine } from "@/lib/vpsload";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-vps-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
process.env.SESSION_SECRET = "a test secret that is long enough for sealing";
process.env.ADMIN_PASSWORD = "a test admin password";
process.env.MFA_REQUIRED = "0";
process.env.MARKET_SOURCE = "demo";
delete process.env.OANDA_TOKEN;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let load: typeof import("@/lib/vpsload");
let site: typeof import("@/lib/siteserver");
let vps: typeof import("@/lib/vps");
let mt5: typeof import("@/lib/mt5host");
let db: typeof import("@/lib/db");
let route: typeof import("@/app/api/admin/vps/route");
let cookie = "";

const MIN = 60_000, HOUR = 60 * MIN;
const NOW = Math.floor(Date.now() / (5 * MIN)) * 5 * MIN;
const m = (over: Partial<Machine> = {}): Machine => ({
  name: "VPS", os: "Windows Server 2025", cpus: 4, cpuName: "", cpuPct: 10, ramMb: 8000, freeRamMb: 6000, swapMb: null, freeSwapMb: null, diskGb: 100, freeDiskGb: 60,
  bootAt: null, inBps: null, outBps: null, inBytes: null, outBytes: null, processes: null, restartNeeded: null, ...over,
});

beforeAll(async () => {
  load = await import("@/lib/vpsload");
  site = await import("@/lib/siteserver");
  vps = await import("@/lib/vps");
  mt5 = await import("@/lib/mt5host");
  db = await import("@/lib/db");
  route = await import("@/app/api/admin/vps/route");
  const accounts = await import("@/lib/accounts");
  for (const name of ["ann", "bob"]) expect(await accounts.createAccount(name, "a long password 1")).toBe("");
  const signIn = await (await import("@/app/api/admin/login/route")).POST(new Request("http://localhost/trading/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }) }));
  cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0];
});
beforeEach(async () => {
  load.forgetLoad();
  await db.deleteKey("vps:load:mt5");
  await db.deleteKey("vps:load:site");
});

describe("the last 24 hours of a server", () => {
  it("keeps an average of every five minutes, and the highest", async () => {
    await load.noteLoad("mt5", m({ cpuPct: 10 }), NOW);
    await load.noteLoad("mt5", m({ cpuPct: 50, freeRamMb: 4000 }), NOW + 60_000);
    await load.noteLoad("mt5", m({ cpuPct: 90 }), NOW + 5 * MIN);
    const v = await load.loadView("mt5", NOW + 6 * MIN);
    expect(v.points).toEqual([{ t: NOW, cpu: 30, top: 50, ram: 37.5 }, { t: NOW + 5 * MIN, cpu: 90, top: 90, ram: 25 }]);
    expect([v.cpu, v.top]).toEqual([60, 90]);
    expect(v.answered).toBeNull(); // no whole step after the first one yet
    expect((await load.loadView("site", NOW)).points).toEqual([]);
  });

  it("forgets what is older than a day, and nothing at a restart of this site", async () => {
    for (let t = NOW - 26 * HOUR; t <= NOW; t += 5 * MIN) await load.noteLoad("mt5", m(), t);
    load.forgetLoad();
    const v = await load.loadView("mt5", NOW);
    expect(v.points).toHaveLength(288);
    expect(v.points[0].t).toBeGreaterThan(NOW - 24 * HOUR);
    expect(((await db.asUser("", () => db.getJson<unknown[]>("vps:load:mt5", []))) as unknown[]).length).toBeLessThanOrEqual(290);
  });

  it("says how much of the time the server was heard", async () => {
    for (let t = NOW - 2 * HOUR; t < NOW; t += 20_000) if (t < NOW - HOUR || t >= NOW - 30 * MIN) await load.noteLoad("mt5", m(), t);
    // Of the 115 minutes after the first five, 30 without a word.
    expect((await load.loadView("mt5", NOW)).answered).toBeCloseTo(73.9, 1);
  });

  it("takes no figure that is none", async () => {
    await load.noteLoad("mt5", m({ ramMb: 0 }), NOW);
    expect((await load.loadView("mt5", NOW)).points).toEqual([]);
    await db.setJson("vps:load:mt5", [["x"], 5, [1, 2]]);
    load.forgetLoad();
    expect((await load.loadView("mt5", NOW)).points).toEqual([]);
  });
});

describe("the website's server", () => {
  it("counts the network cards, not what is inside the server", () => {
    const text = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 125464872  188387    0    0    0     0          0         0 125464872  188387    0    0    0     0       0          0
  eth0: 1000  457948    0    0    0     0          0         0 500  1    0    0    0     0       0          0
docker0: 7 1 0 0 0 0 0 0 7 1 0 0 0 0 0 0`;
    expect(site.networkBytes(text)).toEqual({ inBytes: 1000, outBytes: 500 });
    expect(site.networkBytes("")).toBeNull();
  });

  // As systemd 255 answered on the server.
  const UNITS = `NRestarts=2
MemoryCurrent=263536640
CPUUsageNSec=78000000000
Id=apexforex-bot.service
LoadState=loaded
ActiveState=active
ActiveEnterTimestamp=@1798580732

NRestarts=0
MemoryCurrent=[not set]
CPUUsageNSec=[not set]
Id=apexforex-backup.service
LoadState=loaded
ActiveState=inactive
ActiveEnterTimestamp=

NextElapseUSecRealtime=Tue 2026-12-29 23:21:04 UTC
LastTriggerUSec=Tue 2026-12-29 17:18:37 UTC
Id=apexforex-backup.timer
LoadState=loaded
ActiveState=active
ActiveEnterTimestamp=@1798568292

Id=apexacademy-worker.service
LoadState=not-found
ActiveState=inactive

Id=postgresql@16-main.service
LoadState=loaded
ActiveState=failed

NextElapseUSecRealtime=
LastTriggerUSec=
Id=apexacademy-update.timer
LoadState=loaded
ActiveState=inactive
`;
  it("reads what systemd says of its programs and timed jobs", () => {
    const spent = new Map([["apexforex-bot.service", { at: NOW - 10_000, ns: 77_000_000_000 }]]);
    const { services, jobs } = site.servicesOf(site.parseUnits(UNITS), NOW, spent);
    expect(services).toEqual([
      { name: "Trading website and bot", unit: "apexforex-bot.service", since: 1798580732000, restarts: 2, ramMb: 251, state: "running", cpuPct: 10 },
      { name: "Database (PostgreSQL)", unit: "postgresql@16-main.service", since: 0, restarts: 0, ramMb: null, state: "failed", cpuPct: null },
    ]);
    // One that is switched off on purpose is no job.
    expect(jobs).toEqual([{ name: "Backup of the trading site", unit: "apexforex-backup.timer", last: Date.UTC(2026, 11, 29, 17, 18, 37), next: Date.UTC(2026, 11, 29, 23, 21, 4), every: 6 * HOUR, state: "waiting" }]);
  });

  it("a job that failed, is off, or is long overdue needs a look", () => {
    const job = { name: "Backup", unit: "b.timer", state: "waiting" as const, last: NOW - 6 * HOUR, next: 0, every: 6 * HOUR };
    expect(vps.jobTroubles([job, { ...job, every: 0, last: 1 }, { ...job, last: 0 }], NOW)).toEqual([]);
    expect(vps.jobTroubles([{ ...job, last: NOW - 14 * HOUR }], NOW)[0]).toContain("has not run for 14 hours");
    expect(vps.jobTroubles([{ ...job, state: "failed" }], NOW)[0]).toContain("failed");
    expect(vps.jobTroubles([{ ...job, state: "off" }], NOW)[0]).toContain("switched off");
  });

  it("a full disk, a full memory, and a processor full for a while need a look", () => {
    const none = { points: [], answered: null, cpu: null, top: null, ram: null };
    const full = { ...none, points: [3, 2, 1].map((n) => ({ t: NOW - n * 5 * MIN + 1, cpu: 95, top: 100, ram: 1 })) };
    expect(vps.machineTroubles("X", m(), none, NOW)).toEqual([]);
    expect(vps.machineTroubles("X", m({ diskGb: null, freeDiskGb: 31 }), none, NOW)).toEqual([]);
    expect(vps.machineTroubles("X", m({ freeDiskGb: 9 }), none, NOW)[0]).toContain("disk");
    expect(vps.machineTroubles("X", m({ freeRamMb: 300 }), none, NOW)[0]).toContain("memory");
    expect(vps.machineTroubles("X", m(), full, NOW)[0]).toContain("processor");
  });
});

describe("the page", () => {
  const report = (rev: string, more = "") => `S|${rev}|1.06|${Math.round(NOW / 1000)}|5012345|Demo-Server|A Broker|demo|USD|10000.00|10012.50|9000.00||1|3|0|1|GOLD${more}\n`;
  const old = { name: "WIN-1", os: "Windows Server 2025", cpus: 4, cpuPct: 5, ramMb: 8192, freeRamMb: 5000, freeDiskGb: 60 };

  it("is only for the admin, and shows no secret", async () => {
    expect((await route.GET(new Request("http://localhost/trading/api/admin/vps"))).status).toBe(401);
    const key = await mt5.newHostKey(NOW);
    await mt5.setLogin("ann", { login: "5012345", server: "Demo-Server", password: "pä;ss=1 #x" });
    const r = await route.GET(new Request("http://localhost/trading/api/admin/vps", { headers: { cookie } }));
    expect(r.status).toBe(200);
    const text = await r.text();
    for (const secret of [key, "ss=1 #x", process.env.SESSION_SECRET!, process.env.ADMIN_PASSWORD!]) expect(text).not.toContain(secret);
    const v = JSON.parse(text).vps;
    expect(v.site.machine.ramMb).toBeGreaterThan(0);
    expect(v.site.database).toMatchObject({ kind: "file", ok: true });
    expect(v.troubles[0]).toContain("has not answered yet");
  });

  it("takes an older program's few figures, and leaves out what it does not say", async () => {
    await mt5.hear({ now: NOW, version: "1.2", machine: old, accounts: { ann: { state: "running", status: report("r") } } }, NOW);
    const v = await vps.vpsView(NOW);
    expect(v.mt5).toMatchObject({ online: true, version: "1.2", latest: mt5.VPS_VERSION, machine: { name: "WIN-1", diskGb: null, bootAt: null, inBps: null, restartNeeded: null } });
    expect(v.mt5.load.points).toHaveLength(1);
    expect(v.mt5.terminals).toMatchObject([{ user: "ann", login: "5012345", ramMb: null, ping: null, build: 0, since: null }]);
  });

  it("takes all of the newest program's, by this site's clock", async () => {
    const rev = (await mt5.hear({ now: NOW }, NOW)).accounts[0].rev;
    const ahead = 30_000, boot = NOW - 5 * HOUR;
    await mt5.hear({
      now: NOW + ahead, version: mt5.VPS_VERSION, agent: { since: boot + ahead, ramMb: 80, answerMs: 45 },
      machine: { ...old, cpuName: "A CPU", diskGb: 100, bootAt: boot + ahead, inBps: 100, outBps: 50, inBytes: 1000, outBytes: 500, processes: 90, restartNeeded: true, swapMb: 2048, freeSwapMb: 2000 },
      accounts: { ann: { state: "running", status: report(rev, "|1234|5260").replace(String(Math.round(NOW / 1000)), String(Math.round((NOW + ahead) / 1000))), usage: { ramMb: 300, cpuPct: 1.5, since: boot + ahead, screen: false } }, constructor: { usage: { ramMb: 1 } } } as never,
    }, NOW);
    const v = await vps.vpsView(NOW);
    expect(v.mt5.machine).toMatchObject({ cpuName: "A CPU", diskGb: 100, bootAt: boot, inBps: 100, processes: 90, restartNeeded: true });
    expect(v.mt5.agent).toEqual({ since: boot, ramMb: 80, answerMs: 45, aheadMs: ahead, commands: null });
    expect(v.mt5.terminals).toEqual([expect.objectContaining({ user: "ann", health: "running", ramMb: 300, cpuPct: 1.5, since: boot, screen: false, ping: 1.2, build: 5260, seen: NOW, open: 0 })]);
    expect(v.troubles.filter((t) => /MT5/.test(t))).toEqual([]);
  });

  it("says that the VPS does not answer, and what of an MT5 is wrong", async () => {
    await mt5.hear({ now: NOW, version: mt5.VPS_VERSION, machine: old, accounts: { ann: { state: "failed", error: "No room." } } }, NOW);
    expect((await vps.vpsView(NOW)).troubles).toContain("MT5 of ann: No room.");
    const v = await vps.vpsView(NOW + 2 * MIN);
    expect(v.mt5.online).toBe(false);
    expect(v.troubles[0]).toContain("does not answer");
    expect(v.mt5.terminals[0].ramMb).toBeNull();
  });
});
