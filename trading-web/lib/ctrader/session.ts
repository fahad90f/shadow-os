// SPDX-License-Identifier: GPL-3.0-or-later
// A signed-in session on one cTrader account: the application's sign-in
// (ProtoOAApplicationAuthReq), then the account's (ProtoOAAccountAuthReq)
// with the user's access token, refreshed once when cTrader refuses it. Then
// the requests the trade copier needs.
import { Client, CtraderError, type Connect } from "./client";
import { refreshTokens, type AppKeys, type Tokens } from "./oauth";
import {
  EXEC, ORDER_TYPE_MARKET, PT, SIDE, TRENDBAR_M1, accountsOf, fromPoints, lightSymbolOf, num, positionOf, specOf, str,
  type BrokerPosition, type CtidAccount, type LightSymbol, type Message, type SymbolSpec,
} from "./proto";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface Deps { connect?: Connect; fetch?: Fetch; now?: number }

export interface Trader { balance: number; depositAssetId: number; leverage: number; login: number; broker: string; moneyDigits: number }

async function appAuth(client: Client, keys: AppKeys): Promise<void> {
  await client.request(PT.APPLICATION_AUTH_REQ, { clientId: keys.clientId, clientSecret: keys.clientSecret }, PT.APPLICATION_AUTH_RES);
}

// The cTrader accounts an access token may use (every broker of that cTrader ID).
export async function listAccounts(keys: AppKeys, accessToken: string, deps: Deps = {}): Promise<CtidAccount[]> {
  const client = await Client.open("live", deps.connect);
  try {
    await appAuth(client, keys);
    const res = await client.request(PT.GET_ACCOUNTS_BY_ACCESS_TOKEN_REQ, { accessToken }, PT.GET_ACCOUNTS_BY_ACCESS_TOKEN_RES);
    return accountsOf(res.payload);
  } finally {
    client.close();
  }
}

const tokenTrouble = (e: unknown) => e instanceof CtraderError && /TOKEN|ACCESS_DENIED|NOT_AUTHORIZED|UNAUTHORIZED/i.test(e.code);

export class AccountSession {
  private constructor(readonly client: Client, readonly accountId: number) {}

  // 'tokens' may be replaced (refreshed): 'onTokens' is told the new ones.
  static async open(keys: AppKeys, account: CtidAccount, tokens: Tokens, onTokens: (t: Tokens) => Promise<void>, deps: Deps = {}): Promise<AccountSession> {
    const now = deps.now ?? Date.now();
    let current = tokens;
    // Renewed ahead of time (it lasts about 30 days).
    if (current.expiresAt - now < 3 * 86_400_000) {
      current = await refreshTokens(keys, current.refreshToken, deps.fetch, now);
      await onTokens(current);
    }
    const client = await Client.open(account.isLive ? "live" : "demo", deps.connect);
    try {
      await appAuth(client, keys);
      try {
        await client.request(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: account.id, accessToken: current.accessToken }, PT.ACCOUNT_AUTH_RES);
      } catch (e) {
        if (!tokenTrouble(e)) throw e;
        current = await refreshTokens(keys, current.refreshToken, deps.fetch, now);
        await onTokens(current);
        await client.request(PT.ACCOUNT_AUTH_REQ, { ctidTraderAccountId: account.id, accessToken: current.accessToken }, PT.ACCOUNT_AUTH_RES);
      }
      return new AccountSession(client, account.id);
    } catch (e) {
      client.close();
      throw e;
    }
  }

  close(): void {
    this.client.close();
  }

  private ask(payloadType: number, payload: Record<string, unknown>, expect: number): Promise<Message> {
    return this.client.request(payloadType, { ctidTraderAccountId: this.accountId, ...payload }, expect);
  }

  async trader(): Promise<Trader> {
    const t = ((await this.ask(PT.TRADER_REQ, {}, PT.TRADER_RES)).payload?.trader ?? {}) as Record<string, unknown>;
    const moneyDigits = Number.isFinite(num(t.moneyDigits)) ? num(t.moneyDigits) : 2;
    return {
      balance: num(t.balance) / 10 ** moneyDigits, depositAssetId: num(t.depositAssetId), leverage: (num(t.leverageInCents) || 0) / 100,
      login: num(t.traderLogin) || 0, broker: str(t.brokerName), moneyDigits,
    };
  }

  async assets(): Promise<Map<number, string>> {
    const list = ((await this.ask(PT.ASSET_LIST_REQ, {}, PT.ASSET_LIST_RES)).payload?.asset ?? []) as Record<string, unknown>[];
    return new Map(list.map((a) => [num(a.assetId), str(a.displayName) || str(a.name)]));
  }

  async symbols(): Promise<LightSymbol[]> {
    const list = ((await this.ask(PT.SYMBOLS_LIST_REQ, { includeArchivedSymbols: false }, PT.SYMBOLS_LIST_RES)).payload?.symbol ?? []) as Record<string, unknown>[];
    return list.map(lightSymbolOf).filter((s) => Number.isFinite(s.id) && s.name);
  }

  async specs(ids: number[]): Promise<SymbolSpec[]> {
    const list = ((await this.ask(PT.SYMBOL_BY_ID_REQ, { symbolId: ids }, PT.SYMBOL_BY_ID_RES)).payload?.symbol ?? []) as Record<string, unknown>[];
    return list.map(specOf);
  }

  // The newest one-minute close of a symbol.
  async lastPrice(symbolId: number, now = Date.now()): Promise<number> {
    const res = await this.ask(PT.GET_TRENDBARS_REQ, { symbolId, period: TRENDBAR_M1, fromTimestamp: now - 7 * 86_400_000, toTimestamp: now, count: 1 }, PT.GET_TRENDBARS_RES);
    const bars = (res.payload?.trendbar ?? []) as Record<string, unknown>[];
    const last = bars.at(-1);
    if (!last) throw new Error("cTrader has no recent price for the conversion.");
    return fromPoints(num(last.low) + (num(last.deltaClose) || 0));
  }

  // What one unit of 'from' is worth in 'to' (the quote currency in the
  // account's), along cTrader's own chain of conversion symbols.
  async rate(fromAssetId: number, toAssetId: number, now = Date.now()): Promise<number> {
    if (fromAssetId === toAssetId) return 1;
    const res = await this.ask(PT.SYMBOLS_FOR_CONVERSION_REQ, { firstAssetId: fromAssetId, lastAssetId: toAssetId }, PT.SYMBOLS_FOR_CONVERSION_RES);
    const chain = ((res.payload?.symbol ?? []) as Record<string, unknown>[]).map(lightSymbolOf);
    if (!chain.length) throw new Error("cTrader has no conversion to the account's currency.");
    let rate = 1;
    let asset = fromAssetId;
    for (const s of chain) {
      const price = await this.lastPrice(s.id, now);
      if (!(price > 0)) throw new Error("cTrader has no price for the conversion.");
      if (s.baseAssetId === asset) {
        rate *= price;
        asset = s.quoteAssetId;
      } else if (s.quoteAssetId === asset) {
        rate /= price;
        asset = s.baseAssetId;
      } else {
        throw new Error("cTrader's conversion chain does not connect.");
      }
    }
    if (asset !== toAssetId) throw new Error("cTrader's conversion chain does not reach the account's currency.");
    return rate;
  }

  async positions(): Promise<BrokerPosition[]> {
    const list = ((await this.ask(PT.RECONCILE_REQ, {}, PT.RECONCILE_RES)).payload?.position ?? []) as Record<string, unknown>[];
    return list.map(positionOf);
  }

  // A market order with its stop and target as distances from the fill
  // (cTrader takes no absolute ones on a market order): 'relSl' and 'relTp'
  // in 1/100000 of a price unit. The filled position.
  async marketOrder(o: { symbolId: number; side: "buy" | "sell"; volume: number; relSl: number; relTp: number; label: string; comment: string }): Promise<{ positionId: number; price: number; volume: number }> {
    const payload: Record<string, unknown> = {
      ctidTraderAccountId: this.accountId, symbolId: o.symbolId, orderType: ORDER_TYPE_MARKET,
      tradeSide: o.side === "buy" ? SIDE.BUY : SIDE.SELL, volume: o.volume, label: o.label, comment: o.comment,
    };
    if (o.relSl > 0) payload.relativeStopLoss = o.relSl;
    if (o.relTp > 0) payload.relativeTakeProfit = o.relTp;
    const res = await this.client.request(PT.NEW_ORDER_REQ, payload, executed([EXEC.ORDER_FILLED, EXEC.ORDER_PARTIAL_FILL]), 15_000);
    const p = positionOf((res.payload?.position ?? {}) as Record<string, unknown>);
    const deal = (res.payload?.deal ?? {}) as Record<string, unknown>;
    return { positionId: p.id, price: num(deal.executionPrice) || p.price, volume: num(deal.filledVolume) || p.volume || o.volume };
  }

  async amend(positionId: number, sl: number, tp: number): Promise<void> {
    const payload: Record<string, unknown> = { ctidTraderAccountId: this.accountId, positionId };
    if (sl > 0) payload.stopLoss = sl;
    if (tp > 0) payload.takeProfit = tp;
    await this.client.request(PT.AMEND_POSITION_SLTP_REQ, payload, executed([EXEC.ORDER_REPLACED, EXEC.ORDER_ACCEPTED, EXEC.ORDER_FILLED]));
  }

  async closePosition(positionId: number, volume: number): Promise<number> {
    const res = await this.client.request(PT.CLOSE_POSITION_REQ, { ctidTraderAccountId: this.accountId, positionId, volume },
      executed([EXEC.ORDER_FILLED, EXEC.ORDER_PARTIAL_FILL]), 15_000);
    const deal = (res.payload?.deal ?? {}) as Record<string, unknown>;
    return num(deal.executionPrice) || 0;
  }
}

// An execution event settles an order: one of 'ok' is done, a rejection is an error, the rest are on the way.
function executed(ok: number[]) {
  return (m: Message): "done" | "wait" | Error => {
    if (m.payloadType !== PT.EXECUTION_EVENT) return "wait";
    const type = num(m.payload?.executionType);
    if (ok.includes(type)) return "done";
    if (type === EXEC.ORDER_REJECTED || type === EXEC.ORDER_CANCELLED || type === EXEC.ORDER_EXPIRED || type === EXEC.ORDER_CANCEL_REJECTED) {
      const code = str(m.payload?.errorCode) || "ORDER_REJECTED";
      return new CtraderError(code, `cTrader rejected the order: ${code}`);
    }
    return "wait";
  };
}
