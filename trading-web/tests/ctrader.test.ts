// SPDX-License-Identifier: GPL-3.0-or-later
// The cTrader broker connection (lib/ctrader) against a stand-in for the
// cTrader Open API server: it answers the JSON messages the site sends
// (app and account sign-in, the trader, assets, symbols, conversion,
// trendbars, orders, stop changes, closes) as the real one does, with 64-bit
// numbers as strings, and records what it was sent.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-ctrader-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");

type Json = Record<string, unknown>;

let alerts: typeof import("@/lib/alerts");
let db: typeof import("@/lib/db");
let store: typeof import("@/lib/ctrader/store");
let sync: typeof import("@/lib/ctrader/sync");
let session: typeof import("@/lib/ctrader/session");
let proto: typeof import("@/lib/ctrader/proto");

const KEYS = { clientId: "app-id", clientSecret: "app-secret-for-tests", redirectUri: "https://example.test/trading/api/ctrader/callback" };

// ---- the stand-in server ----------------------------------------------------

const SYMBOLS = [
  { symbolId: "41", symbolName: "XAUUSD", enabled: true, baseAssetId: "2", quoteAssetId: "1" },
  { symbolId: "1", symbolName: "EURUSD", enabled: true, baseAssetId: "3", quoteAssetId: "1" },
  { symbolId: "7", symbolName: "US100", enabled: true, baseAssetId: "6", quoteAssetId: "1" },
  { symbolId: "9", symbolName: "EURJPY", enabled: true, baseAssetId: "3", quoteAssetId: "5" },
  { symbolId: "10", symbolName: "USDJPY", enabled: true, baseAssetId: "1", quoteAssetId: "5" },
];
const SPECS: Record<string, Json> = {
  "41": { symbolId: "41", digits: 2, pipPosition: 1, lotSize: "10000", minVolume: "100", stepVolume: "100", maxVolume: "10000000" },
  "1": { symbolId: "1", digits: 5, pipPosition: 4, lotSize: "10000000", minVolume: "100000", stepVolume: "100000", maxVolume: "1000000000" },
  "7": { symbolId: "7", digits: 2, pipPosition: 0, lotSize: "100", minVolume: "10", stepVolume: "10", maxVolume: "100000" },
  "9": { symbolId: "9", digits: 3, pipPosition: 2, lotSize: "10000000", minVolume: "100000", stepVolume: "100000", maxVolume: "1000000000" },
};
const FILL: Record<string, number> = { "41": 3668.5, "1": 1.0702, "7": 21000.5, "9": 160.25 };

class Server {
  validToken = "good-token";
  sent: Json[] = [];
  urls: string[] = [];
  positions = new Map<number, { symbolId: number; volume: number }>();
  nextPosition = 777;
  reject = ""; // the next order is refused with this code
  connect = async (url: string) => {
    this.urls.push(url);
    const handlers: ((text: string) => void)[] = [];
    const reply = (m: Json) => setTimeout(() => handlers.forEach((h) => h(JSON.stringify(m))), 0);
    return {
      send: (text: string) => {
        const m = JSON.parse(text) as { clientMsgId?: string; payloadType: number; payload: Json };
        if (m.payloadType === 51) return;
        this.sent.push({ type: m.payloadType, ...m.payload });
        for (const r of this.answer(m.payloadType, m.payload)) reply({ clientMsgId: m.clientMsgId, ...r });
      },
      close: () => {},
      onMessage: (h: (text: string) => void) => { handlers.push(h); },
      onClose: () => {},
    };
  };
  private answer(type: number, p: Json): Json[] {
    const acct = { ctidTraderAccountId: String(p.ctidTraderAccountId ?? "") };
    const error = (code: string, at = 2142) => [{ payloadType: at, payload: { errorCode: code, description: `${code} (stand-in)` } }];
    switch (type) {
      case 2100: return p.clientId === KEYS.clientId && p.clientSecret === KEYS.clientSecret ? [{ payloadType: 2101, payload: {} }] : error("CH_CLIENT_AUTH_FAILURE");
      case 2149: return [{ payloadType: 2150, payload: { accessToken: p.accessToken, ctidTraderAccount: [
        { ctidTraderAccountId: "1001", isLive: false, traderLogin: "5551", brokerTitleShort: "Demo Broker" },
        { ctidTraderAccountId: "2002", isLive: true, traderLogin: "7772", brokerTitleShort: "Live Broker" },
      ] } }];
      case 2102: return p.accessToken === this.validToken ? [{ payloadType: 2103, payload: acct }] : error("CH_ACCESS_TOKEN_INVALID");
      case 2121: return [{ payloadType: 2122, payload: { ...acct, trader: { ...acct, balance: "1000000", depositAssetId: "1", moneyDigits: 2, leverageInCents: "10000", traderLogin: "5551", brokerName: "Demo Broker" } } }];
      case 2112: return [{ payloadType: 2113, payload: { ...acct, asset: [{ assetId: "1", name: "USD" }, { assetId: "2", name: "XAU" }, { assetId: "3", name: "EUR" }, { assetId: "5", name: "JPY" }, { assetId: "6", name: "US100" }] } }];
      case 2114: return [{ payloadType: 2115, payload: { ...acct, symbol: SYMBOLS } }];
      case 2116: return [{ payloadType: 2117, payload: { ...acct, symbol: (p.symbolId as unknown[]).map((id) => SPECS[String(id)]).filter(Boolean) } }];
      case 2118: return [{ payloadType: 2119, payload: { ...acct, symbol: p.firstAssetId === 5 && p.lastAssetId === 1 ? [SYMBOLS[4]] : [] } }];
      case 2137: return [{ payloadType: 2138, payload: { ...acct, period: 1, trendbar: [{ volume: "10", low: "14990000", deltaClose: "10000", utcTimestampInMinutes: 1 }] } }];
      case 2106: {
        if (this.reject) {
          const code = this.reject;
          this.reject = "";
          return [{ payloadType: 2132, payload: { ...acct, errorCode: code, description: "refused (stand-in)" } }];
        }
        const id = this.nextPosition++;
        const sid = String(p.symbolId);
        this.positions.set(id, { symbolId: Number(p.symbolId), volume: Number(p.volume) });
        const position = { positionId: String(id), tradeData: { symbolId: sid, volume: String(p.volume), tradeSide: p.tradeSide === 1 ? "BUY" : "SELL" }, positionStatus: 1, swap: "0", price: FILL[sid] };
        return [
          { payloadType: 2126, payload: { ...acct, executionType: 2, position } },
          { payloadType: 2126, payload: { ...acct, executionType: "ORDER_FILLED", position, deal: { executionPrice: FILL[sid], filledVolume: String(p.volume) } } },
        ];
      }
      case 2110: return this.positions.has(Number(p.positionId)) ? [{ payloadType: 2126, payload: { ...acct, executionType: 4 } }] : error("POSITION_NOT_FOUND", 2132);
      case 2111: {
        const id = Number(p.positionId);
        if (!this.positions.has(id)) return error("POSITION_NOT_FOUND", 2132);
        this.positions.delete(id);
        return [{ payloadType: 2126, payload: { ...acct, executionType: 3, deal: { executionPrice: 3660.1, filledVolume: String(p.volume) } } }];
      }
      default: return error("UNSUPPORTED_MESSAGE");
    }
  }
  of(type: number) {
    return this.sent.filter((m) => m.type === type);
  }
}

let server: Server;
let refreshCalls = 0;
const fetcher = async () => {
  refreshCalls++;
  return new Response(JSON.stringify({ accessToken: "good-token", refreshToken: "refresh-2", expiresIn: 2628000, tokenType: "bearer", errorCode: null, description: null }), { status: 200 });
};
const deps = () => ({ keys: KEYS, connect: server.connect, fetch: fetcher, logTo: async () => {} });

async function connected(over: Partial<import("@/lib/ctrader/store").CtraderState> = {}, token = "good-token") {
  const s = store.emptyState();
  s.tokens = store.seal({ accessToken: token, refreshToken: "refresh-1", expiresAt: Date.now() + 20 * 86_400_000 }, KEYS.clientSecret);
  s.accounts = [{ id: 1001, isLive: false, login: 5551, broker: "Demo Broker" }, { id: 2002, isLive: true, login: 7772, broker: "Live Broker" }];
  s.accountId = 1001;
  s.copy = true;
  s.cursor = (await alerts.alertBox()).next - 1;
  Object.assign(s, over);
  await store.saveState(s);
}

const open = (over: Partial<import("@/lib/alerts").Alert> = {}) => alerts.pushAlert({
  time: Date.now(), type: "open", ref: 98, symbol: "XAUUSD", side: "sell", lots: 0.076, units: 7.63, entry: 3668.385, sl: 3683.96,
  tp: 3657.745, riskUsd: 118.81, riskPct: 1, trailR: 1, model: "SBT Model 2", interval: "5m", ...over,
});

beforeAll(async () => {
  alerts = await import("@/lib/alerts");
  db = await import("@/lib/db");
  store = await import("@/lib/ctrader/store");
  sync = await import("@/lib/ctrader/sync");
  session = await import("@/lib/ctrader/session");
  proto = await import("@/lib/ctrader/proto");
});

beforeEach(async () => {
  server = new Server();
  refreshCalls = 0;
  await db.setJson("account", { account: { positions: [] } });
});

describe("cTrader: the pieces", () => {
  it("seals the tokens so that only the server's secret opens them", () => {
    const t = { accessToken: "a", refreshToken: "r", expiresAt: 5 };
    const sealed = store.seal(t, "secret-one");
    expect(sealed.startsWith("v1:")).toBe(true);
    expect(sealed).not.toContain("refresh");
    expect(store.unseal(sealed, "secret-one")).toEqual(t);
    expect(store.unseal(sealed, "secret-two")).toBeNull();
    expect(store.unseal("", "secret-one")).toBeNull();
  });

  it("reads numbers and enums whether they come as numbers, strings or names", () => {
    expect(proto.num("1001")).toBe(1001);
    expect(proto.num(7)).toBe(7);
    expect(proto.num("ORDER_FILLED")).toBe(3);
    expect(proto.num("SELL")).toBe(2);
    expect(proto.num(undefined)).toBeNaN();
  });

  it("finds the broker's name for a market", () => {
    const list = [
      { id: 1, name: "GOLD", enabled: true, baseAssetId: 0, quoteAssetId: 0 },
      { id: 2, name: "EURUSD.r", enabled: true, baseAssetId: 0, quoteAssetId: 0 },
      { id: 3, name: "USTEC", enabled: true, baseAssetId: 0, quoteAssetId: 0 },
      { id: 4, name: "GBPUSD", enabled: false, baseAssetId: 0, quoteAssetId: 0 },
      { id: 5, name: "EURUSDLONGNAME", enabled: true, baseAssetId: 0, quoteAssetId: 0 },
    ];
    expect(sync.matchSymbol("XAUUSD", list)?.id).toBe(1);
    expect(sync.matchSymbol("EURUSD", list)?.id).toBe(2); // a short suffix, not a long one
    expect(sync.matchSymbol("NAS100", list)?.id).toBe(3);
    expect(sync.matchSymbol("GBPUSD", list)).toBeNull(); // disabled
    expect(sync.matchSymbol("XAUUSD", list, "eurusd.r")?.id).toBe(2); // the name set on the page wins
  });

  it("sizes on the symbol's step and limits, and keeps stops on its digits", () => {
    const spec = { id: 1, digits: 5, pipPosition: 4, lotSize: 10_000_000, minVolume: 100_000, stepVolume: 100_000, maxVolume: 50_000_000 };
    expect(sync.volumeFor(26_148.86, spec)).toEqual({ volume: 2_600_000, why: "" }); // 0.26 lot
    expect(sync.volumeFor(900, spec).volume).toBe(0); // under 0.01 lot
    expect(sync.volumeFor(900, spec).why).toContain("0.01 lot");
    expect(sync.volumeFor(10_000_000, spec).volume).toBe(50_000_000); // the broker's largest order
    expect(sync.relative(15.575, 2)).toBe(1_558_000);
    expect(sync.relative(0.000437, 5)).toBe(44);
  });

  it("lists the cTrader accounts of a sign-in (every broker of the cTrader ID)", async () => {
    const list = await session.listAccounts(KEYS, "good-token", { connect: server.connect });
    expect(list).toEqual([
      { id: 1001, isLive: false, login: 5551, broker: "Demo Broker" },
      { id: 2002, isLive: true, login: 7772, broker: "Live Broker" },
    ]);
    expect(server.urls).toEqual(["wss://live.ctraderapi.com:5036"]);
  });
});

describe("cTrader: signing in with a cTrader ID", () => {
  it("sends the user to id.ctrader.com with the trading scope and this site's callback", async () => {
    const { authorizeUrl } = await import("@/lib/ctrader/oauth");
    const url = new URL(authorizeUrl(KEYS, "nonce-1"));
    expect(url.origin + url.pathname).toBe("https://id.ctrader.com/my/settings/openapi/grantingaccess/");
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: "app-id", redirect_uri: KEYS.redirectUri, scope: "trading", product: "web", state: "nonce-1" });
  });

  it("exchanges the code for tokens, and says why when cTrader refuses", async () => {
    const { exchangeCode } = await import("@/lib/ctrader/oauth");
    let asked = "";
    const ok = async (url: string) => {
      asked = url;
      return new Response(JSON.stringify({ accessToken: "A", refreshToken: "R", expiresIn: 100, errorCode: null }), { status: 200 });
    };
    expect(await exchangeCode(KEYS, "the-code", ok, 1_000)).toEqual({ accessToken: "A", refreshToken: "R", expiresAt: 101_000 });
    const q = new URL(asked).searchParams;
    expect([q.get("grant_type"), q.get("code"), q.get("redirect_uri"), q.get("client_id")]).toEqual(["authorization_code", "the-code", KEYS.redirectUri, "app-id"]);
    const refused = async () => new Response(JSON.stringify({ errorCode: "ACCESS_DENIED", description: "The code has expired" }), { status: 400 });
    await expect(exchangeCode(KEYS, "old", refused)).rejects.toThrow("The code has expired");
  });

  it("accepts the sign-in coming back only once, from the browser that started it, within ten minutes", async () => {
    const web = await import("@/lib/ctrader/web");
    const nonce = await web.startSignIn(1_000);
    expect(await web.finishSignIn("someone-else", 2_000)).toBe(false); // and it is spent
    const again = await web.startSignIn(1_000);
    expect(await web.finishSignIn(again, 2_000)).toBe(true);
    expect(await web.finishSignIn(again, 2_000)).toBe(false);
    const late = await web.startSignIn(1_000);
    expect(await web.finishSignIn(late, 1_000 + 11 * 60_000)).toBe(false);
    expect(nonce).not.toBe(again);
  });
});

describe("cTrader: copying the bot's trades", () => {
  it("does nothing, and opens no connection, when there is nothing new", async () => {
    await connected();
    expect(await sync.ctraderSync(deps())).toEqual({ handled: 0 });
    expect(server.urls).toEqual([]);
  });

  it("risks the fixed amount where the account has one, at most 5 % of the cTrader balance", async () => {
    await connected();
    await open({ riskPct: 0.4, riskFixed: 50 });
    await sync.ctraderSync(deps());
    expect(server.of(2106)[0]).toMatchObject({ volume: 300 }); // 50 at a 15.575 stop = 3.2 oz
    await open({ ref: 99, riskPct: 5, riskFixed: 5000 });
    await sync.ctraderSync(deps());
    expect(server.of(2106)[1]).toMatchObject({ volume: 3200 }); // 500 = 32.1 oz
  });

  it("copies an open, sized by the risk per trade of the cTrader balance, then its trailing stop and its close", async () => {
    await connected();
    const a = await open();
    await sync.ctraderSync(deps());
    expect(server.urls).toEqual(["wss://demo.ctraderapi.com:5036"]); // a demo account
    const [order] = server.of(2106);
    // 1 % of 10,000.00 USD at a 15.575 stop = 6.42 oz -> 6.00 (the step is 1 oz)
    expect(order).toMatchObject({ ctidTraderAccountId: 1001, symbolId: 41, orderType: 1, tradeSide: 2, volume: 600, relativeStopLoss: 1_558_000, relativeTakeProfit: 1_064_000, comment: `AFB ${a.ref}` });
    let s = await store.loadState();
    expect(s.cursor).toBe(a.id);
    expect(s.open).toHaveLength(1);
    expect(s.open[0]).toMatchObject({ ref: 98, positionId: 777, brokerSymbol: "XAUUSD", side: "sell", volume: 600, entry: 3668.5, sl: 3684.08, tp: 3657.86, paperSl: 3683.96 });
    expect(s.open[0].lots).toBeCloseTo(0.06, 10);
    expect(s.activity.at(-1)?.text).toContain("copied SELL XAU/USD");

    // The paper trade's trailing stop moves: the copy's stop goes to the same price.
    await db.setJson("account", { account: { positions: [{ id: 98, stop: 3660.004, take_profit: 3657.745 }] } });
    await sync.ctraderSync(deps());
    expect(server.of(2110)).toEqual([{ type: 2110, ctidTraderAccountId: 1001, positionId: 777, stopLoss: 3660, takeProfit: 3657.86 }]);
    s = await store.loadState();
    expect(s.open[0]).toMatchObject({ sl: 3660, paperSl: 3660.004 });
    await sync.ctraderSync(deps()); // nothing moved since: no second change
    expect(server.of(2110)).toHaveLength(1);

    // The website closes the trade: so does the copy.
    await alerts.pushAlert({ ...a, time: Date.now(), type: "close", exit: 3657.745, reason: "take_profit", pnl: 81.17 } as Omit<import("@/lib/alerts").Alert, "id">);
    await sync.ctraderSync(deps());
    expect(server.of(2111)).toEqual([{ type: 2111, ctidTraderAccountId: 1001, positionId: 777, volume: 600 }]);
    s = await store.loadState();
    expect(s.open).toEqual([]);
    expect(s.activity.at(-1)?.text).toContain("closed the sell XAU/USD copy");
  });

  it("a stop set by hand moves the copy's stop, further away too, and does not close it", async () => {
    await connected();
    const a = await open();
    await sync.ctraderSync(deps());
    await db.setJson("account", { account: { positions: [{ id: 98, stop: 3668.385, take_profit: 3657.745 }] } });
    await alerts.pushAlert({ ...a, time: Date.now(), type: "stop", sl: 3668.385, reason: "be" } as Omit<import("@/lib/alerts").Alert, "id">);
    await sync.ctraderSync(deps());
    await db.setJson("account", { account: { positions: [{ id: 98, stop: 3683.96, take_profit: 3657.745 }] } });
    await alerts.pushAlert({ ...a, time: Date.now(), type: "stop", sl: 3683.96, reason: "sl" } as Omit<import("@/lib/alerts").Alert, "id">);
    await sync.ctraderSync(deps());
    expect(server.of(2111)).toEqual([]); // not closed
    expect(server.of(2110).map((m) => m.stopLoss)).toEqual([3668.39, 3683.96]);
    expect((await store.loadState()).open).toHaveLength(1);
  });

  it("converts the risk to the account's currency through cTrader's conversion symbols", async () => {
    await connected();
    // EUR/JPY: the stop 0.500 JPY away; JPY -> USD through USDJPY at 150.000.
    await open({ ref: 5, symbol: "EURJPY", side: "buy", entry: 160.2, sl: 159.7, tp: 160.7, units: 1 });
    await sync.ctraderSync(deps());
    expect(server.of(2118)).toEqual([{ type: 2118, ctidTraderAccountId: 1001, firstAssetId: 5, lastAssetId: 1 }]);
    // 100 USD / (0.5 JPY x 1/150 USD per JPY) = 30,000 EUR = 0.30 lot
    expect(server.of(2106)[0]).toMatchObject({ symbolId: 9, tradeSide: 1, volume: 3_000_000, relativeStopLoss: 50_000, relativeTakeProfit: 50_000 });
  });

  it("can copy the website's own lots instead", async () => {
    await connected({ sizing: "same" });
    await open({ ref: 6, symbol: "NAS100", side: "buy", entry: 21000, sl: 20980, tp: 21030, units: 2.5 });
    await sync.ctraderSync(deps());
    // NAS100 is the broker's US100; 2.5 index units = 250 in cTrader's 0.01 units.
    expect(server.of(2106)[0]).toMatchObject({ symbolId: 7, volume: 250, relativeStopLoss: 2_000_000, relativeTakeProfit: 3_000_000 });
  });

  it("does not copy an open it sees too late, a market the broker lacks, or one the broker refuses; nothing twice", async () => {
    await connected();
    await open({ ref: 7, time: Date.now() - 5 * 60_000 });
    await open({ ref: 8, symbol: "XAGUSD" });
    await sync.ctraderSync(deps());
    expect(server.of(2106)).toEqual([]);
    let s = await store.loadState();
    expect(s.activity.map((x) => x.text).join("\n")).toMatch(/too late to copy/);
    expect(s.activity.map((x) => x.text).join("\n")).toMatch(/has no XAGUSD symbol/);
    server.reject = "NOT_ENOUGH_MONEY";
    await open({ ref: 9 });
    await sync.ctraderSync(deps());
    s = await store.loadState();
    expect(s.open).toEqual([]);
    expect(s.activity.at(-1)?.text).toContain("NOT_ENOUGH_MONEY");
    await sync.ctraderSync(deps()); // handled already: not sent again
    expect(server.of(2106)).toHaveLength(1);
  });

  it("takes a copy the broker closed already as closed", async () => {
    await connected({ open: [{ ref: 11, positionId: 4242, symbol: "XAUUSD", brokerSymbol: "XAUUSD", symbolId: 41, side: "buy", volume: 100, lots: 0.01, entry: 1, sl: 0.5, tp: 2, paperSl: 0.5, digits: 2, openedAt: 1 }] });
    await alerts.pushAlert({ time: Date.now(), type: "close", ref: 11, symbol: "XAUUSD", side: "buy", lots: 0.01, units: 1, entry: 1, sl: 0.5, tp: 2, riskUsd: 1, riskPct: 1, trailR: 0, model: "SBT Model 1", interval: "5m", reason: "stop_loss" });
    await sync.ctraderSync(deps());
    const s = await store.loadState();
    expect(s.open).toEqual([]);
    expect(s.activity.at(-1)?.text).toContain("already closed on the broker");
  });

  it("refreshes a token cTrader refuses, keeps the new one, and goes on", async () => {
    await connected({}, "stale-token");
    await open({ ref: 12 });
    await sync.ctraderSync(deps());
    expect(refreshCalls).toBe(1);
    expect(server.of(2102).map((m) => m.accessToken)).toEqual(["stale-token", "good-token"]);
    expect(server.of(2106)).toHaveLength(1);
    const s = await store.loadState();
    expect(store.unseal(s.tokens, KEYS.clientSecret)).toMatchObject({ accessToken: "good-token", refreshToken: "refresh-2" });
  });

  it("copies nothing while copying is off", async () => {
    await connected({ copy: false });
    await open({ ref: 13 });
    expect(await sync.ctraderSync(deps())).toEqual({ handled: 0 });
    expect(server.urls).toEqual([]);
  });
});
