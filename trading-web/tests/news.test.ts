// SPDX-License-Identifier: GPL-3.0-or-later
// The news filter (lib/news.ts): the economic calendar as its publisher gives
// it, which markets a release concerns, the window around it in which no
// trade is opened, and how the server keeps its copy of the calendar.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NewsSettings } from "@/lib/settings";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-news-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// Rows of the calendar of the week of 29 November 2026, as it was published.
const WEEK = [
  { title: "OPEC-JMMC Meetings", country: "All", date: "2026-11-29T05:15:00-05:00", impact: "Medium", forecast: "", previous: "" },
  { title: "Prelim Industrial Production m/m", country: "JPY", date: "2026-11-29T18:50:00-05:00", impact: "Low", forecast: "2.0%", previous: "2.2%" },
  { title: "BOJ Gov Ueda Speaks", country: "JPY", date: "2026-11-29T20:05:00-05:00", impact: "High", forecast: "", previous: "" },
  { title: "GDP m/m", country: "CAD", date: "2026-11-30T08:30:00-05:00", impact: "High", forecast: "0.1%", previous: "-0.3%" },
  { title: "ISM Manufacturing PMI", country: "USD", date: "2026-12-01T10:00:00-05:00", impact: "Medium", forecast: "48.9", previous: "48.7" },
  { title: "CPI m/m", country: "CHF", date: "2026-12-02T02:30:00-05:00", impact: "High", forecast: "-0.1%", previous: "-0.3%" },
  { title: "ECB President Lagarde Speaks", country: "EUR", date: "2026-12-02T03:40:00-05:00", impact: "Medium", forecast: "", previous: "" },
  { title: "Bank Holiday", country: "JPY", date: "2026-12-03T00:00:00-05:00", impact: "Holiday", forecast: "", previous: "" },
  { title: "Non-Farm Employment Change", country: "USD", date: "2026-12-04T08:30:00-05:00", impact: "High", forecast: "40K", previous: "119K" },
  { title: "Unemployment Rate", country: "USD", date: "2026-12-04T08:30:00-05:00", impact: "High", forecast: "4.5%", previous: "4.4%" },
  { title: "Prelim UoM Consumer Sentiment", country: "USD", date: "2026-12-04T10:00:00-05:00", impact: "Medium", forecast: "52.0", previous: "51.0" },
];

const utc = (text: string) => Date.parse(`${text}:00Z`);
const rules = (over: Partial<NewsSettings> = {}): NewsSettings => ({ enabled: true, before_minutes: 60, after_minutes: 60, impact: "medium", ...over });

let news: typeof import("@/lib/news");
let db: typeof import("@/lib/db");
beforeAll(async () => {
  news = await import("@/lib/news");
  db = await import("@/lib/db");
});

describe("the calendar as it is published", () => {
  it("gives the medium and high impact releases, in time order", () => {
    const events = news.parseCalendar([...WEEK].reverse())!;
    expect(events.length).toBe(9); // without the low impact one and the bank holiday
    expect(events[0]).toEqual({ time: utc("2026-11-29T10:15"), currency: "All", impact: "medium", title: "OPEC-JMMC Meetings" });
    expect(events.map((e) => e.currency)).toEqual(["All", "JPY", "CAD", "USD", "CHF", "EUR", "USD", "USD", "USD"]);
    const nfp = events.find((e) => e.title === "Non-Farm Employment Change")!;
    expect([nfp.time, nfp.impact]).toEqual([utc("2026-12-04T13:30"), "high"]); // 08:30 in New York
    expect(news.newsText(nfp)).toBe("high impact news (USD Non-Farm Employment Change, 13:30 UTC)");
    expect(news.newsText(events[0])).toBe("medium impact news (all currencies OPEC-JMMC Meetings, 10:15 UTC)");
  });
  it("refuses what is not a calendar, and leaves out rows it cannot use", () => {
    expect(news.parseCalendar({ error: "Rate limited" })).toBeNull();
    expect(news.parseCalendar("<html>Request Denied</html>")).toBeNull();
    expect(news.parseCalendar([1, 2])).toBeNull();
    expect(news.parseCalendar([])).toEqual([]);
    const odd = news.parseCalendar([
      { title: "No date", country: "USD", date: "", impact: "High" },
      { title: "No currency", country: "", date: "2026-12-04T08:30:00-05:00", impact: "High" },
      { title: "  Spaced   out ", country: "usd", date: "2026-12-04T08:30:00-05:00", impact: "HIGH" },
    ])!;
    expect(odd).toEqual([{ time: utc("2026-12-04T13:30"), currency: "USD", impact: "high", title: "Spaced out" }]);
  });
});

describe("the markets a release concerns", () => {
  it("a pair by its two currencies, everything else by the dollar", () => {
    expect(news.currenciesOf("EURUSD")).toEqual(["EUR", "USD"]);
    expect(news.currenciesOf("USDJPY")).toEqual(["USD", "JPY"]);
    for (const m of ["XAUUSD", "XAGUSD", "PAXGUSD", "XAUTUSD", "NAS100", "US30", "USOIL"]) expect(news.currenciesOf(m)).toEqual(["USD"]);
  });
});

describe("no trade around news", () => {
  let events: import("@/lib/news").NewsEvent[];
  beforeAll(() => { events = news.parseCalendar(WEEK)!; });

  it("from an hour before a release to an hour after it, on the markets it concerns", () => {
    // Swiss CPI, high impact, 07:30 UTC on 2 December.
    const at = (t: string, m: string, r = rules({ impact: "high" })) => news.newsNear(events, m, r, utc(`2026-12-02T${t}`))?.title ?? null;
    expect(at("06:29", "USDCHF")).toBeNull();
    expect(at("06:30", "USDCHF")).toBe("CPI m/m");
    expect(at("07:30", "USDCHF")).toBe("CPI m/m");
    expect(at("08:30", "USDCHF")).toBe("CPI m/m");
    expect(at("08:31", "USDCHF")).toBeNull();
    // Not the franc's markets.
    for (const m of ["EURUSD", "XAUUSD", "USDJPY", "NAS100"]) expect(at("07:30", m)).toBeNull();
    // Medium impact counts too by default: the ECB's president at 08:40 holds the euro from 07:40.
    expect(at("07:45", "EURUSD", rules())).toBe("ECB President Lagarde Speaks");
    expect(at("07:45", "EURUSD", rules({ impact: "high" }))).toBeNull();
    expect(at("07:45", "GBPUSD", rules())).toBeNull();
  });
  it("on gold, the indexes and every dollar pair at US news; on every market at news for all currencies", () => {
    const nfp = utc("2026-12-04T13:30");
    for (const m of ["XAUUSD", "XAGUSD", "PAXGUSD", "NAS100", "US30", "USOIL", "EURUSD", "USDJPY", "USDCAD"])
      expect(news.newsNear(events, m, rules(), nfp - 30 * 60_000)?.currency).toBe("USD");
    const opec = utc("2026-11-29T10:15");
    for (const m of ["XAUUSD", "EURUSD", "USDJPY", "USOIL"]) expect(news.newsNear(events, m, rules(), opec)?.title).toBe("OPEC-JMMC Meetings");
    expect(news.newsNear(events, "XAUUSD", rules({ impact: "high" }), opec)).toBeNull(); // medium impact
  });
  it("by the minutes set, and not at all when it is off", () => {
    const cpi = utc("2026-12-02T07:30");
    const short = rules({ impact: "high", before_minutes: 30, after_minutes: 15 });
    expect(news.newsNear(events, "USDCHF", short, cpi - 31 * 60_000)).toBeNull();
    expect(news.newsNear(events, "USDCHF", short, cpi - 30 * 60_000)).not.toBeNull();
    expect(news.newsNear(events, "USDCHF", short, cpi + 15 * 60_000)).not.toBeNull();
    expect(news.newsNear(events, "USDCHF", short, cpi + 16 * 60_000)).toBeNull();
    expect(news.newsNear(events, "USDCHF", rules({ enabled: false }), cpi)).toBeNull();
    expect(news.heldUntil(events, "USDCHF", rules({ enabled: false }), cpi)).toBe(0);
  });
  it("says until when: windows that follow on one another are one", () => {
    // 4 December: the jobs report at 13:30 (high), consumer sentiment at 15:00 (medium).
    const t = utc("2026-12-04T13:00");
    expect(news.heldUntil(events, "XAUUSD", rules(), t)).toBe(utc("2026-12-04T16:00"));
    expect(news.heldUntil(events, "XAUUSD", rules({ impact: "high" }), t)).toBe(utc("2026-12-04T14:30"));
    expect(news.heldUntil(events, "XAUUSD", rules(), utc("2026-12-04T12:00"))).toBe(0); // not yet
    expect(news.heldUntil(events, "XAUUSD", rules(), utc("2026-12-04T16:01"))).toBe(0); // over
    expect(news.newsNear(events, "XAUUSD", rules(), utc("2026-12-04T14:50"))?.title).toBe("Prelim UoM Consumer Sentiment"); // the nearer one
  });
  it("lists what is coming for the watchlist, with the markets each release concerns", () => {
    const coming = news.comingNews(events, ["XAUUSD", "EURUSD", "USDJPY"], rules(), utc("2026-12-01T16:30"), 4);
    expect(coming.map((e) => [e.title, e.markets])).toEqual([
      ["ECB President Lagarde Speaks", ["EURUSD"]], // ISM (15:00) ended at 16:00; the Swiss CPI concerns none of these
      ["Non-Farm Employment Change", ["XAUUSD", "EURUSD", "USDJPY"]],
      ["Unemployment Rate", ["XAUUSD", "EURUSD", "USDJPY"]],
      ["Prelim UoM Consumer Sentiment", ["XAUUSD", "EURUSD", "USDJPY"]],
    ]);
    expect(news.comingNews(events, ["XAUUSD"], rules(), utc("2026-12-01T15:30"), 1)[0].title).toBe("ISM Manufacturing PMI"); // still in its window
    expect(news.heldText(events[4], "USDCHF", rules())).toBe(
      "Not traded: high impact news (CHF CPI m/m, 07:30 UTC). No trade on USD/CHF from 60 min before a release to 60 min after it.");
  });
});

describe("the server's copy of the calendar", () => {
  it("is read at most once an hour, kept in the database, and kept when a read fails", async () => {
    let asked = 0;
    let answer: () => unknown = () => WEEK;
    news.setTestNews(async () => { asked++; return answer(); });
    const t0 = utc("2026-12-01T12:00");
    const first = await news.loadCalendar(t0);
    expect([asked, first.read, first.error, first.events.length]).toEqual([1, t0, "", 9]);
    // Within the hour: the copy, also for a server instance that kept nothing itself.
    expect((await news.loadCalendar(t0 + 59 * 60_000)).read).toBe(t0);
    expect(asked).toBe(1);
    expect((await news.keptCalendar()).events.length).toBe(9);
    expect((await db.getJson<{ events: unknown[] } | null>("news:calendar", null))?.events.length).toBe(9);
    // An hour later it is read again; this time the calendar does not answer.
    answer = () => { throw new Error("the calendar answered with error 429"); };
    const failed = await news.loadCalendar(t0 + 60 * 60_000);
    expect(asked).toBe(2);
    expect([failed.read, failed.error, failed.events.length]).toEqual([t0, "the calendar answered with error 429", 9]); // the copy stays
    // Tried again ten minutes later, not before.
    await news.loadCalendar(t0 + 69 * 60_000);
    expect(asked).toBe(2);
    answer = () => "<html>Request Denied</html>";
    const page = await news.loadCalendar(t0 + 70 * 60_000);
    expect([asked, page.error, page.events.length]).toEqual([3, "the answer is not a calendar", 9]);
    answer = () => WEEK.slice(0, 3);
    const again = await news.loadCalendar(t0 + 80 * 60_000);
    expect([asked, again.read, again.error, again.events.length]).toEqual([4, t0 + 80 * 60_000, "", 2]);
  });
  it("with no copy at all there is nothing to hold a trade back by, and it says why", async () => {
    await db.deleteKey("news:calendar");
    news.setTestNews(async () => { throw Object.assign(new Error("aborted"), { name: "TimeoutError" }); });
    const none = await news.loadCalendar(utc("2026-12-01T12:00"));
    expect(none).toEqual({ read: 0, tried: utc("2026-12-01T12:00"), error: "it did not answer in time", events: [] });
    expect(news.newsNear(none.events, "XAUUSD", rules(), utc("2026-12-04T13:30"))).toBeNull();
    news.setTestNews(null);
    // The tests never ask the real calendar.
    await db.deleteKey("news:calendar");
    expect((await news.loadCalendar(utc("2026-12-01T12:00"))).events).toEqual([]);
  });
});

describe("the news filter in the settings", () => {
  it("is on by default, an hour each side, medium and high impact; and can be changed", async () => {
    const settings = await import("@/lib/settings");
    expect((await settings.loadSettings()).news).toEqual({ enabled: true, before_minutes: 60, after_minutes: 60, impact: "medium" });
    expect(await settings.changeSetting("news", "before_minutes", 90)).toBe("");
    expect(await settings.changeSetting("news", "after_minutes", 30.7)).toBe("");
    expect(await settings.changeSetting("news", "impact", "high")).toBe("");
    expect(await settings.changeSetting("news", "enabled", false)).toBe("");
    expect((await settings.loadSettings()).news).toEqual({ enabled: false, before_minutes: 90, after_minutes: 30, impact: "high" });
    expect(await settings.changeSetting("news", "before_minutes", 721)).toBe("That value is outside the allowed range (0 to 720).");
    expect(await settings.changeSetting("news", "impact", "low")).toBe("Medium and high impact news, or high impact only.");
    expect(await settings.changeSetting("news", "enabled", "yes")).toBe("Expected on or off.");
    expect(await settings.changeSetting("news", "colour", 1)).toBe("Unknown setting.");
    expect(settings.normalize({ news: { enabled: true, before_minutes: -5, after_minutes: 9999, impact: "x" } as never }).news)
      .toEqual({ enabled: true, before_minutes: 60, after_minutes: 60, impact: "medium" });
  });
});
