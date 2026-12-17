// SPDX-License-Identifier: GPL-3.0-or-later
// The trading hours, Pakistan time (lib/hours.ts): no new trade on a currency
// pair from 22:00, none on any market from 00:00, until 05:00; the setting.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HOURS_DEFAULTS, hoursHold, hoursUntil, isCurrencyPair, pakistanMinutes, setTestClock, utcOf } from "@/lib/hours";
import { MIDDAY_PAKISTAN } from "./setup";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-hours-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");

// A moment at 'h':'m' Pakistan time on 17 December 2026 (UTC+5).
const pk = (h: number, m = 0) => Date.UTC(2026, 11, 17, h - 5, m);

beforeAll(() => setTestClock(null)); // these tests give the time themselves
afterAll(() => {
  setTestClock(() => MIDDAY_PAKISTAN);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("trading hours", () => {
  it("knows the currency pairs from gold, silver, the indexes, oil and crypto", () => {
    for (const s of ["EURUSD", "GBPUSD", "USDCHF", "USDJPY", "AUDUSD", "NZDUSD", "USDCAD", "EURGBP"]) expect(isCurrencyPair(s)).toBe(true);
    for (const s of ["XAUUSD", "XAUGBP", "XAGUSD", "PAXGUSD", "XAUTUSD", "NAS100", "US30", "USOIL", "BTCUSD"]) expect(isCurrencyPair(s)).toBe(false);
  });

  it("reads Pakistan time as UTC+5, all year", () => {
    expect(pakistanMinutes(pk(22))).toBe(22 * 60);
    expect(pakistanMinutes(Date.UTC(2026, 6, 1, 17, 0))).toBe(22 * 60); // summer: no change
    expect([utcOf("22:00"), utcOf("00:00"), utcOf("05:00")]).toEqual(["17:00", "19:00", "00:00"]);
  });

  it("holds currency pairs from 22:00 and every market from 00:00, until 05:00", () => {
    const rules = { ...HOURS_DEFAULTS };
    const pair = "Not traded: no new trade on currency pairs from 22:00 to 05:00 Pakistan time (17:00 – 00:00 UTC).";
    const all = "Not traded: no new trade on any market from 00:00 to 05:00 Pakistan time (19:00 – 00:00 UTC).";
    expect(hoursHold("EURUSD", rules, pk(21, 59))).toBeNull();
    expect(hoursHold("EURUSD", rules, pk(22))).toBe(pair);
    expect(hoursHold("GBPUSD", rules, pk(23, 59))).toBe(pair);
    expect(hoursHold("USDCHF", rules, pk(0, 30))).toBe(pair);
    expect(hoursHold("EURUSD", rules, pk(4, 59))).toBe(pair);
    expect(hoursHold("EURUSD", rules, pk(5))).toBeNull();
    expect(hoursHold("EURUSD", rules, pk(12))).toBeNull();
    expect(hoursHold("XAUUSD", rules, pk(22))).toBeNull(); // gold trades on until midnight
    expect(hoursHold("XAUUSD", rules, pk(23, 59))).toBeNull();
    expect(hoursHold("XAUUSD", rules, pk(0))).toBe(all);
    expect(hoursHold("NAS100", rules, pk(4, 59))).toBe(all);
    expect(hoursHold("US30", rules, pk(5))).toBeNull();
    expect(hoursHold("EURUSD", { ...rules, enabled: false }, pk(23))).toBeNull(); // off
    expect(hoursHold("EURUSD", undefined, pk(23))).toBeNull();
  });

  it("says when a held market may trade again", () => {
    expect(hoursUntil("EURUSD", HOURS_DEFAULTS, pk(22, 30))).toBe(Date.UTC(2026, 11, 18, 0, 0)); // 05:00 PKT the next day
    expect(hoursUntil("XAUUSD", HOURS_DEFAULTS, pk(1, 15))).toBe(Date.UTC(2026, 11, 17, 0, 0)); // 05:00 PKT the same day
    expect(hoursUntil("XAUUSD", HOURS_DEFAULTS, pk(22, 30))).toBe(0);
    expect(hoursUntil("EURUSD", HOURS_DEFAULTS, pk(9))).toBe(0);
  });

  it("is a setting: on by default, times of day only", async () => {
    const settings = await import("@/lib/settings");
    expect((await settings.loadSettings()).hours).toEqual({ enabled: true, currencies_from: "22:00", all_from: "00:00", until: "05:00" });
    expect(await settings.changeSetting("hours", "until", "6:30")).toBe("");
    expect((await settings.loadSettings()).hours.until).toBe("06:30");
    expect(await settings.changeSetting("hours", "until", "25:00")).toBe("Expected a time of day, such as 22:00.");
    expect(await settings.changeSetting("hours", "all_from", 0)).toBe("Expected a time of day, such as 22:00.");
    expect(await settings.changeSetting("hours", "enabled", "yes")).toBe("Expected on or off.");
    expect(await settings.changeSetting("hours", "enabled", false)).toBe("");
    expect(await settings.changeSetting("hours", "lunch", "13:00")).toBe("Unknown setting.");
    const s = await settings.loadSettings();
    expect(s.hours).toEqual({ enabled: false, currencies_from: "22:00", all_from: "00:00", until: "06:30" });
  });
});
