// SPDX-License-Identifier: GPL-3.0-or-later
// Trade alerts and the MT5 bridge (lib/alerts.ts, /api/mt5): the alerts kept in
// order, the bridge key known only by its SHA-256, and the plain text the EA
// reads. A fresh JSON database file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-alerts-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let alerts: typeof import("@/lib/alerts");
let db: typeof import("@/lib/db");
beforeAll(async () => {
  alerts = await import("@/lib/alerts");
  db = await import("@/lib/db");
});

const open = { time: 1_000, type: "open" as const, ref: 7, symbol: "XAUUSD", side: "buy" as const, lots: 0.36, units: 36, entry: 2650.5, sl: 2645.25, tp: 2662,
  riskUsd: 189, riskPct: 1, trailR: 1, model: "SBT Model 7A", interval: "5m" };

describe("alerts", () => {
  it("are kept in order, each with the next id", async () => {
    const a = await db.asUser("ann", () => alerts.pushAlert(open));
    const b = await db.asUser("ann", () => alerts.pushAlert({ ...open, type: "close", exit: 2662, reason: "take_profit", pnl: 414 }));
    expect([a.id, b.id]).toEqual([1, 2]);
    const box = await db.asUser("ann", () => alerts.alertBox());
    expect(box.next).toBe(3);
    expect(box.list.map((x) => x.type)).toEqual(["open", "close"]);
    expect((await db.asUser("bob", () => alerts.alertBox())).list).toEqual([]); // each account its own
  });

  it("are written for the EA one per line, split by |", () => {
    const text = alerts.mt5Text([{ ...open, id: 5, model: "SBT|Model 7A" }], 5, 9_000);
    const [head, line] = text.trim().split("\n");
    expect(head).toBe("OK|5|9000");
    const f = line.split("|");
    expect(f.length).toBe(20);
    expect(f.slice(0, 12)).toEqual(["A", "5", "1000", "open", "7", "XAUUSD", "buy", "0.36", "36", "2650.5", "2645.25", "2662"]);
    expect(f[14]).toBe("1"); // trail R
    expect(f[15]).toBe("SBT Model 7A"); // a | in a field never splits it
    // New fields go at the end, after the 19 an older Expert Advisor reads (it asks for "at least 19").
    expect(f[19]).toBe("0"); // break-even: off when the alert does not say
    const withBe = alerts.mt5Text([{ ...open, id: 6, bePct: 50 }], 6, 9_000).trim().split("\n")[1].split("|");
    expect(withBe.length).toBe(20);
    expect(withBe[19]).toBe("50");
    expect(withBe.slice(0, 19)).toEqual(alerts.mt5Text([{ ...open, id: 6 }], 6, 9_000).trim().split("\n")[1].split("|").slice(0, 19)); // the first 19 are as before
  });
});

describe("the bridge key", () => {
  it("is shown once, kept as its SHA-256, and says whose it is", async () => {
    const key = await db.asUser("ann", () => alerts.newBridgeKey("ann", 5_000));
    expect(key.length).toBeGreaterThanOrEqual(40);
    expect(await alerts.userOfBridgeKey(key)).toBe("ann");
    const info = await db.asUser("ann", () => alerts.keyInfo());
    expect(info).toEqual({ set: true, createdAt: 5_000, hint: key.slice(-4) });
    expect(fs.readFileSync(process.env.DATABASE_FILE!, "utf8")).not.toContain(key); // never the key itself
    // A new one replaces it; removing it stops it.
    const again = await db.asUser("ann", () => alerts.newBridgeKey("ann"));
    expect(await alerts.userOfBridgeKey(key)).toBeNull();
    expect(await alerts.userOfBridgeKey(again)).toBe("ann");
    await db.asUser("ann", () => alerts.revokeBridgeKey());
    expect(await alerts.userOfBridgeKey(again)).toBeNull();
    expect((await db.asUser("ann", () => alerts.keyInfo())).set).toBe(false);
  });
});

describe("/api/mt5", () => {
  it("gives the EA the alerts after the one it has, by its key alone", async () => {
    const { GET } = await import("@/app/api/mt5/route");
    const accounts = await import("@/lib/accounts");
    if (!(await accounts.accountExists("ann"))) expect(await accounts.createAccount("ann", "anns-long-password")).toBe("");
    const key = await db.asUser("ann", () => alerts.newBridgeKey("ann"));
    const read = async (q: string) => {
      const r = await GET(new Request(`http://x/trading/api/mt5?${q}`));
      return { status: r.status, text: await r.text() };
    };
    // The first call: only the newest id, never old trades.
    const first = await read(`key=${key}&after=-1&acct=123&server=Demo`);
    expect(first.status).toBe(200);
    expect(first.text.trim().split("\n")).toHaveLength(1);
    expect(first.text).toMatch(/^OK\|2\|\d+\n$/);
    const after1 = await read(`key=${key}&after=1`);
    expect(after1.text.trim().split("\n").slice(1).map((l) => l.split("|")[1])).toEqual(["2"]);
    expect((await read("key=not-a-key-of-this-site-at-all&after=0")).status).toBe(401);
    // The page sees when the EA last read them.
    const seen = await db.asUser("ann", () => alerts.bridgeSeen());
    expect(seen).toMatchObject({ account: "123", server: "Demo" });
  });
});
