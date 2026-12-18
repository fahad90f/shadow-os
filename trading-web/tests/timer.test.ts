// SPDX-License-Identifier: GPL-3.0-or-later
// The timer that runs the bot with no page open (lib/timer.ts, /api/tick):
// who may call it, what the site remembers of its calls and shows of them,
// and the script that makes a timer's key.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-timer-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
delete process.env.DATABASE_SAVE_MINUTES;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const KEY = "kq3vX0m9Zt1uYw7AaBbCcDdEeFfGgHhIiJjKkLlMmNn"; // 43 characters, as the script makes them
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// The route with this test's key in place of the site's own, and without the bot's work.
vi.mock("@/lib/timer-keys", () => ({ TIMER_KEY_HASHES: [createHash("sha256").update("kq3vX0m9Zt1uYw7AaBbCcDdEeFfGgHhIiJjKkLlMmNn", "utf8").digest("hex")] }));
const ran = vi.fn(async () => ({ ran: true, error: "", intervals: ["15m"], accounts: ["fahad"] }));
vi.mock("@/lib/bot", () => ({ tickScheduled: () => ran() }));

let timer: typeof import("@/lib/timer");
let db: typeof import("@/lib/db");
let route: typeof import("@/app/api/tick/route");
beforeAll(async () => {
  timer = await import("@/lib/timer");
  db = await import("@/lib/db");
  route = await import("@/app/api/tick/route");
});
afterEach(() => {
  delete process.env.CRON_SECRET;
  delete process.env.APP_PASSWORD;
  ran.mockClear();
});

const call = (query = "", headers: Record<string, string> = {}) => new Request(`https://site.test/trading/api/tick${query}`, { headers });

describe("a timer key", () => {
  it("is accepted by its SHA-256 alone", () => {
    expect(timer.keyAccepted(KEY, [sha(KEY)])).toBe(true);
    expect(timer.keyAccepted(KEY, [sha("another key of the same length, 43 chars..."), sha(KEY)])).toBe(true);
  });
  it("is refused when it is another key, a part of it, or the hash itself", () => {
    const list = [sha(KEY)];
    expect(timer.keyAccepted(`${KEY.slice(0, -1)}x`, list)).toBe(false);
    expect(timer.keyAccepted(KEY.slice(0, 30), list)).toBe(false);
    expect(timer.keyAccepted(sha(KEY), list)).toBe(false); // what the repository shows opens nothing
    expect(timer.keyAccepted("", list)).toBe(false);
    expect(timer.keyAccepted("short", [sha("short")])).toBe(false);
    expect(timer.keyAccepted("x".repeat(500), [sha("x".repeat(500))])).toBe(false);
  });
  it("is refused when the list is empty or holds something that is not a SHA-256", () => {
    expect(timer.keyAccepted(KEY, [])).toBe(false);
    expect(timer.keyAccepted(KEY, ["", "not a hash", KEY])).toBe(false);
  });
});

describe("who may run the bot", () => {
  const hashes = [sha(KEY)];
  const may = (req: Request, env: Record<string, string>) => timer.timerCaller(req, env, hashes).allowed;
  it("the timer with its key in the Authorization header only, never in the address", async () => {
    const env = { APP_PASSWORD: "the site's password" };
    expect(may(call("", { authorization: `Bearer ${KEY}` }), env)).toBe(true);
    expect(may(call(`?key=${KEY}`), env)).toBe(false); // an address ends up in logs
    expect(may(call(), env)).toBe(false);
    expect(may(call("", { authorization: "Bearer the-site-password-is-not-a-timer-key" }), env)).toBe(false);
    expect(timer.timerCaller(call(), env, hashes).why).toMatch(/needs its key/);
    expect(timer.timerCaller(call("", { authorization: "Bearer wrong-key-wrong-key-wrong-key" }), env, hashes).why).toMatch(/not one of this site's/);
    expect((await vi.importActual<typeof import("@/lib/timer-keys")>("@/lib/timer-keys")).TIMER_KEY_HASHES).toEqual([]); // the earlier hosts' timer keys are retired
  });
  it("a scheduler with the CRON_SECRET in the Authorization header", () => {
    const env = { CRON_SECRET: "a secret set in the server's environment", APP_PASSWORD: "p" };
    expect(may(call("", { authorization: `Bearer ${env.CRON_SECRET}` }), env)).toBe(true);
    expect(may(call(`?secret=${encodeURIComponent(env.CRON_SECRET)}`), env)).toBe(false);
    expect(may(call("", { authorization: "Bearer another secret" }), env)).toBe(false);
    expect(may(call(), env)).toBe(false);
    // With the secret set, a site without a password is not open either.
    expect(may(call(), { CRON_SECRET: env.CRON_SECRET })).toBe(false);
  });
  it("anyone on a site with no password and no secret (your own computer), but never with a wrong key; never anyone in production", () => {
    expect(may(call(), {})).toBe(true);
    expect(may(call("", { authorization: "Bearer wrong-key-wrong-key-wrong-key" }), {})).toBe(false);
    expect(may(call(), { NODE_ENV: "production" })).toBe(false);
  });
});

describe("/api/tick", () => {
  it("runs the bot for the timer and records the call", async () => {
    process.env.APP_PASSWORD = "the site's password";
    process.env.CRON_SECRET = "the timer's secret, at least this long";
    const before = Date.now();
    const reply = await route.GET(call("", { authorization: `Bearer ${process.env.CRON_SECRET}` }));
    expect(reply.status).toBe(200);
    expect(reply.headers.get("cache-control")).toBe("no-store");
    expect(await reply.json()).toMatchObject({ ok: true, ran: true, intervals: ["15m"] });
    expect(ran).toHaveBeenCalledTimes(1);
    const seen = await timer.timerSeen();
    expect(seen.calls).toBe(1);
    expect(seen.last).toBeGreaterThanOrEqual(before);
  });
  it("refuses everyone else, without running the bot or recording a call", async () => {
    process.env.APP_PASSWORD = "the site's password";
    const was = await timer.timerSeen();
    for (const req of [call(), call("?key=wrong-key-wrong-key-wrong-key"), call("?secret=x"), call("", { authorization: "Bearer nothing" })]) {
      const reply = await route.GET(req);
      expect(reply.status).toBe(401);
      expect((await reply.json()).error).toBeTruthy();
    }
    expect(ran).not.toHaveBeenCalled();
    expect(await timer.timerSeen()).toEqual(was);
    // POST is the same door.
    expect((await route.POST(call())).status).toBe(401);
  });
});

describe("what the site knows of the timer", () => {
  const T0 = Date.UTC(2026, 11, 7, 8, 0, 0);
  it("nothing before the first call", async () => {
    await db.setJson("bot:timer", null);
    const view = timer.timerView(await timer.timerSeen(), T0);
    expect(view).toEqual({ last: 0, since: 0, everySeconds: 0, state: "never" });
  });
  it("how often it calls, and since when without a pause", async () => {
    await db.setJson("bot:timer", null);
    await timer.noteTimerCall(T0);
    expect(timer.timerView(await timer.timerSeen(), T0 + 5_000)).toEqual({ last: T0, since: T0, everySeconds: 0, state: "running" });
    await timer.noteTimerCall(T0 + 61_000);
    await timer.noteTimerCall(T0 + 120_000);
    const seen = await timer.timerSeen();
    expect(seen).toEqual({ last: T0 + 120_000, before: T0 + 61_000, first: T0, calls: 3 });
    expect(timer.timerView(seen, T0 + 150_000)).toEqual({ last: T0 + 120_000, since: T0, everySeconds: 59, state: "running" });
  });
  it("late after three minutes, stopped after an hour and a half", async () => {
    const seen = await timer.timerSeen();
    expect(timer.timerView(seen, seen.last + 3 * 60_000).state).toBe("running");
    expect(timer.timerView(seen, seen.last + 3 * 60_000 + 1).state).toBe("late");
    expect(timer.timerView(seen, seen.last + 90 * 60_000).state).toBe("late"); // no longer than the database is saved apart
    expect(timer.timerView(seen, seen.last + 90 * 60_000 + 1).state).toBe("stopped");
  });
  it("a call after a pause starts a new run", async () => {
    const was = await timer.timerSeen();
    await timer.noteTimerCall(was.last + 11 * 60_000);
    expect(await timer.timerSeen()).toEqual({ last: was.last + 11 * 60_000, before: 0, first: was.last + 11 * 60_000, calls: 1 });
  });
  it("reads a record that is not one as no timer", async () => {
    await db.setJson("bot:timer", { last: "yesterday", before: -5, calls: Number.NaN });
    expect(await timer.timerSeen()).toEqual({ last: 0, before: 0, first: 0, calls: 0 });
  });
});

describe("how often the database is uploaded", () => {
  it("every 30 minutes while a page is open, every 60 while only the timer runs the bot", () => {
    const now = Date.UTC(2026, 11, 7, 8, 0, 0);
    db.resetForTests();
    expect(db.saveEveryMs(now)).toBe(60 * 60_000);
    db.noteLooking(now);
    expect(db.saveEveryMs(now + 9 * 60_000)).toBe(30 * 60_000);
    expect(db.saveEveryMs(now + 11 * 60_000)).toBe(60 * 60_000); // the page was closed
  });
  it("DATABASE_SAVE_MINUTES sets one time for both", () => {
    process.env.DATABASE_SAVE_MINUTES = "10";
    try {
      const now = Date.now();
      expect(db.saveEveryMs(now)).toBe(10 * 60_000);
      db.noteLooking(now);
      expect(db.saveEveryMs(now)).toBe(10 * 60_000);
    } finally {
      delete process.env.DATABASE_SAVE_MINUTES;
    }
  });
});

describe("scripts/timer-key.mjs", () => {
  const script = path.join(__dirname, "..", "scripts", "timer-key.mjs");
  const keys = path.join(dir, "timer-keys.ts");
  const out = path.join(dir, "address.txt");
  const hashesIn = () => [...fs.readFileSync(keys, "utf8").matchAll(/"([0-9a-f]{64})"/g)].map((m) => m[1]);
  const run = (...args: string[]) => execFileSync(process.execPath, [script, "--keys", keys, ...args], { encoding: "utf8" });
  const addressIn = () => /^https:\/\/\S+$/m.exec(fs.readFileSync(out, "utf8"))![0];

  it("makes a key the site accepts, writes only its SHA-256 to the list and never shows the key with --out", () => {
    fs.writeFileSync(keys, "// the list\nexport const TIMER_KEY_HASHES: readonly string[] = [\n];\n");
    const said = run("--site", "https://my-site.test/trading/", "--out", out);
    const address = addressIn();
    expect(address.startsWith("https://my-site.test/trading/api/tick?key=")).toBe(true);
    const key = new URL(address).searchParams.get("key")!;
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashesIn()).toEqual([sha(key)]);
    expect(fs.readFileSync(keys, "utf8")).not.toContain(key);
    expect(said).not.toContain(key);
    expect(timer.keyAccepted(key, hashesIn())).toBe(true);
    expect(fs.statSync(out).mode & 0o077).toBe(0); // readable by its owner only
  });
  it("a new key replaces the old one; --keep keeps both", () => {
    const first = new URL(addressIn()).searchParams.get("key")!;
    run("--site", "https://my-site.test/trading", "--out", out);
    const second = new URL(addressIn()).searchParams.get("key")!;
    expect(second).not.toBe(first);
    expect(hashesIn()).toEqual([sha(second)]);
    expect(timer.keyAccepted(first, hashesIn())).toBe(false);
    run("--site", "https://my-site.test/trading", "--out", out, "--keep");
    const third = new URL(addressIn()).searchParams.get("key")!;
    expect(hashesIn()).toEqual([sha(second), sha(third)]);
  });
  it("asks for the site's address", () => {
    expect(() => execFileSync(process.execPath, [script, "--keys", keys], { encoding: "utf8", stdio: "pipe" })).toThrow(/--site/);
  });
});
