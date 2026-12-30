// SPDX-License-Identifier: GPL-3.0-or-later
// A stand-in for Capital.com's REST API, as it was measured to behave: the
// newest candles without an end, those up to 'to' (inclusive) with one, 404
// when there are none, at most 1,000; a session of ten minutes; a candle that
// has just ended still changes for 15 seconds (an hour's for 60), and the next
// one is not listed at once.
const MIN = 60_000, HOUR = 60 * MIN;
const STEP: Record<string, number> = { MINUTE: MIN, MINUTE_5: 5 * MIN, MINUTE_15: 15 * MIN, MINUTE_30: 30 * MIN, HOUR, HOUR_4: 4 * HOUR, DAY: 24 * HOUR };
export const BASE: Record<string, number> = {
  GOLD: 4300, SILVER: 70, EURUSD: 1.17, GBPUSD: 1.34, AUDUSD: 0.66, NZDUSD: 0.58, USDJPY: 156, USDCHF: 0.79, USDCAD: 1.37, US100: 25600, US30: 48700, OIL_CRUDE: 57,
};

const closedDay = (t: number) => new Date(t).getUTCDay() === 6; // Saturdays: no candles

export interface Bar { openTime: number; open: number; high: number; low: number; close: number }

export function capitalServer(now: () => number, days = 40) {
  const firstDay = Math.floor((now() - days * 24 * HOUR) / (24 * HOUR)) * 24 * HOUR;
  const level = (epic: string, minute: number) => {
    const m = minute % 1_000_000;
    return BASE[epic] * (1 + 0.004 * Math.sin(m / 211) + 0.0015 * Math.sin(m / 37) + 0.0006 * Math.sin(m / 5.3));
  };
  const round = (epic: string, p: number) => Number(p.toFixed(BASE[epic] > 1000 ? 2 : 5));
  // The candle of a time as it is in the end (or up to 'until', while it forms).
  function bar(epic: string, step: number, openTime: number, until = Infinity): Bar | null {
    let b: Bar | null = null;
    for (let t = openTime; t < openTime + step && t < until; t += MIN) {
      if (closedDay(t)) continue;
      const open = round(epic, level(epic, t / MIN)), close = round(epic, level(epic, t / MIN + 1));
      const spread = BASE[epic] * 0.0001;
      const high = round(epic, Math.max(open, close) + spread), low = round(epic, Math.min(open, close) - spread);
      if (!b) b = { openTime, open, high, low, close };
      else { b.high = Math.max(b.high, high); b.low = Math.min(b.low, low); b.close = close; }
    }
    return b;
  }
  const s = {
    login: "trader@example.com", key: "KEY-0123456789", password: "a custom password", account: "demo" as "demo" | "live" | "both",
    epics: Object.keys(BASE), calls: [] as { method: string; path: string; query: Record<string, string>; host: string }[],
    down: false, busy: 0, unlisted: true, // how many of the next answers are 429; the forming candle not listed for its first 10 seconds
    sessions: new Map<string, number>(), offer: 1,
    bar, price: (epic: string) => round(epic, level(epic, now() / MIN)),
    count: (path: string) => s.calls.filter((c) => c.path.startsWith(path)).length,
    async fetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const path = url.pathname.replace("/api/v1", ""), query = Object.fromEntries(url.searchParams), method = init.method ?? "GET";
      const head = new Headers(init.headers);
      s.calls.push({ method, path, query, host: url.host });
      if (s.down) throw new TypeError("fetch failed");
      const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
      const wrong = (status: number, errorCode: string) => answer({ errorCode }, status);
      if (s.busy > 0) { s.busy--; return wrong(429, "error.too-many.requests"); }
      if (path === "/session" && method === "POST") {
        const body = JSON.parse(String(init.body)) as { identifier: string; password: string };
        const here = url.host.startsWith("demo-") ? "demo" : "live";
        if (head.get("x-cap-api-key") !== s.key || (s.account !== "both" && s.account !== here)) return wrong(401, "error.invalid.api.key");
        if (body.identifier !== s.login || body.password !== s.password) return wrong(401, "error.invalid.details");
        const cst = `cst-${s.sessions.size + 1}`;
        s.sessions.set(cst, now());
        return answer({ accountInfo: { balance: 1000 } }, 200, { CST: cst, "X-SECURITY-TOKEN": `token-of-${cst}` });
      }
      const cst = head.get("cst") ?? "", used = s.sessions.get(cst);
      if (method !== "GET") return wrong(405, "error.not-allowed");
      if (used === undefined || head.get("x-security-token") !== `token-of-${cst}` || now() - used > 10 * MIN) return wrong(401, "error.invalid.session.token");
      s.sessions.set(cst, now());
      const detail = (epic: string) => ({
        instrument: { epic, name: epic, symbol: epic, currency: "USD" },
        snapshot: { marketStatus: closedDay(now()) ? "CLOSED" : "TRADEABLE", bid: s.price(epic) * s.offer, offer: s.price(epic) * s.offer * 1.0001, high: s.price(epic) * 1.01, low: s.price(epic) * 0.99, percentageChange: 0.42 },
      });
      if (path === "/markets") {
        if (query.epics) return answer({ marketDetails: query.epics.split(",").filter((e) => s.epics.includes(e)).map(detail) });
        return answer({ markets: s.epics.filter((e) => e.startsWith((query.searchTerm ?? "").slice(0, 3))).map((epic) => ({ epic, instrumentName: epic, symbol: epic })) });
      }
      const epic = decodeURIComponent(path.replace("/prices/", ""));
      if (!path.startsWith("/prices/") || !s.epics.includes(epic)) return wrong(404, "error.not-found.epic");
      const step = STEP[query.resolution], max = Number(query.max ?? 10);
      if (!step) return wrong(400, "error.invalid.resolution");
      if (max > 1000) return wrong(400, "error.invalid.max");
      const at = now(), settle = step >= HOUR ? 60_000 : 15_000;
      const to = query.to ? Date.parse(`${query.to}Z`) : at;
      if (to > at) return wrong(400, "error.invalid.daterange");
      const prices: unknown[] = [];
      for (let t = Math.floor(to / step) * step; t >= firstDay && prices.length < max; t -= step) {
        if (s.unlisted && t + 10_000 > at) continue; // not listed yet
        const b = bar(epic, step, t, at);
        if (!b) continue;
        const late = at < t + step + settle && at >= t + step; // ended, and its last prices are not in
        const side = (bid: number) => ({ bid, ask: bid * 1.0001 });
        prices.push({
          snapshotTime: "local time, not used", snapshotTimeUTC: new Date(t).toISOString().slice(0, 19), openPrice: side(b.open),
          highPrice: side(late ? (b.high + Math.max(b.open, b.close)) / 2 : b.high), lowPrice: side(b.low), closePrice: side(late ? b.close * 1.00005 : b.close), lastTradedVolume: 100,
        });
      }
      return prices.length ? answer({ prices: prices.reverse(), instrumentType: "CURRENCIES" }) : wrong(404, "error.prices.not-found");
    },
  };
  return s;
}
