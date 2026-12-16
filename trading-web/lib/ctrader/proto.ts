// SPDX-License-Identifier: GPL-3.0-or-later
// The part of the cTrader Open API this site uses, as JSON over WebSocket
// (wss://live.ctraderapi.com:5036 and wss://demo.ctraderapi.com:5036). Every
// message is {"clientMsgId", "payloadType", "payload"}; the payload types and
// field names are those of Spotware's openapi-proto-messages
// (OpenApiMessages.proto, OpenApiModelMessages.proto). Enums are sent as
// their numbers; replies are read whether a number comes as a number or as a
// string (the protobuf JSON mapping writes 64-bit integers as strings) and
// whether an enum comes as its number or its name.

export const HOSTS = { live: "wss://live.ctraderapi.com:5036", demo: "wss://demo.ctraderapi.com:5036" } as const;

export const PT = {
  ERROR_RES: 50,
  HEARTBEAT_EVENT: 51,
  APPLICATION_AUTH_REQ: 2100,
  APPLICATION_AUTH_RES: 2101,
  ACCOUNT_AUTH_REQ: 2102,
  ACCOUNT_AUTH_RES: 2103,
  NEW_ORDER_REQ: 2106,
  AMEND_POSITION_SLTP_REQ: 2110,
  CLOSE_POSITION_REQ: 2111,
  ASSET_LIST_REQ: 2112,
  ASSET_LIST_RES: 2113,
  SYMBOLS_LIST_REQ: 2114,
  SYMBOLS_LIST_RES: 2115,
  SYMBOL_BY_ID_REQ: 2116,
  SYMBOL_BY_ID_RES: 2117,
  SYMBOLS_FOR_CONVERSION_REQ: 2118,
  SYMBOLS_FOR_CONVERSION_RES: 2119,
  TRADER_REQ: 2121,
  TRADER_RES: 2122,
  RECONCILE_REQ: 2124,
  RECONCILE_RES: 2125,
  EXECUTION_EVENT: 2126,
  ORDER_ERROR_EVENT: 2132,
  GET_TRENDBARS_REQ: 2137,
  GET_TRENDBARS_RES: 2138,
  OA_ERROR_RES: 2142,
  ACCOUNTS_TOKEN_INVALIDATED_EVENT: 2147,
  CLIENT_DISCONNECT_EVENT: 2148,
  GET_ACCOUNTS_BY_ACCESS_TOKEN_REQ: 2149,
  GET_ACCOUNTS_BY_ACCESS_TOKEN_RES: 2150,
  ACCOUNT_DISCONNECT_EVENT: 2164,
} as const;

export const ORDER_TYPE_MARKET = 1;
export const SIDE = { BUY: 1, SELL: 2 } as const;
export const TRENDBAR_M1 = 1;

// ProtoOAExecutionType
export const EXEC = {
  ORDER_ACCEPTED: 2, ORDER_FILLED: 3, ORDER_REPLACED: 4, ORDER_CANCELLED: 5, ORDER_EXPIRED: 6,
  ORDER_REJECTED: 7, ORDER_CANCEL_REJECTED: 8, ORDER_PARTIAL_FILL: 11,
} as const;

const ENUM_NAMES: Record<string, number> = {
  BUY: 1, SELL: 2,
  ORDER_ACCEPTED: 2, ORDER_FILLED: 3, ORDER_REPLACED: 4, ORDER_CANCELLED: 5, ORDER_EXPIRED: 6, ORDER_REJECTED: 7,
  ORDER_CANCEL_REJECTED: 8, SWAP: 9, DEPOSIT_WITHDRAW: 10, ORDER_PARTIAL_FILL: 11, BONUS_DEPOSIT_WITHDRAW: 12,
  POSITION_STATUS_OPEN: 1, POSITION_STATUS_CLOSED: 2, POSITION_STATUS_CREATED: 3, POSITION_STATUS_ERROR: 4,
  SCOPE_VIEW: 0, SCOPE_TRADE: 1,
};

// A reply's number: a number, a numeric string, or (an enum) its name. NaN when none.
export function num(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    if (v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
    if (v in ENUM_NAMES) return ENUM_NAMES[v];
  }
  return Number.NaN;
}

export const str = (v: unknown): string => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));
export const bool = (v: unknown): boolean => v === true || v === "true";

// Trendbar and spot prices are integers in 1/100000 of a price unit.
export const fromPoints = (v: unknown): number => num(v) / 100000;

export interface Message { clientMsgId?: string; payloadType: number; payload?: Record<string, unknown> }

export interface CtidAccount { id: number; isLive: boolean; login: number; broker: string }

export function accountsOf(payload: Record<string, unknown> | undefined): CtidAccount[] {
  const list = Array.isArray(payload?.ctidTraderAccount) ? (payload!.ctidTraderAccount as Record<string, unknown>[]) : [];
  return list
    .map((a) => ({ id: num(a.ctidTraderAccountId), isLive: bool(a.isLive), login: num(a.traderLogin) || 0, broker: str(a.brokerTitleShort) }))
    .filter((a) => Number.isFinite(a.id) && a.id > 0);
}

export interface LightSymbol { id: number; name: string; enabled: boolean; baseAssetId: number; quoteAssetId: number }

export function lightSymbolOf(s: Record<string, unknown>): LightSymbol {
  return {
    id: num(s.symbolId), name: str(s.symbolName), enabled: s.enabled === undefined ? true : bool(s.enabled),
    baseAssetId: num(s.baseAssetId), quoteAssetId: num(s.quoteAssetId),
  };
}

// What sizing an order needs of a symbol (ProtoOASymbol). Volumes are in
// 0.01 of a unit ("cents"): 100 is one unit; lotSize is one lot in cents.
export interface SymbolSpec { id: number; digits: number; pipPosition: number; lotSize: number; minVolume: number; stepVolume: number; maxVolume: number }

export function specOf(s: Record<string, unknown>): SymbolSpec {
  const n = (v: unknown, d: number) => (Number.isFinite(num(v)) ? num(v) : d);
  return {
    id: num(s.symbolId), digits: n(s.digits, 5), pipPosition: n(s.pipPosition, 4), lotSize: n(s.lotSize, 10_000_000),
    minVolume: n(s.minVolume, 100), stepVolume: n(s.stepVolume, 100), maxVolume: n(s.maxVolume, 0),
  };
}

export interface BrokerPosition { id: number; symbolId: number; volume: number; side: "buy" | "sell"; price: number; sl: number; tp: number; comment: string; label: string }

export function positionOf(p: Record<string, unknown>): BrokerPosition {
  const t = (p.tradeData ?? {}) as Record<string, unknown>;
  return {
    id: num(p.positionId), symbolId: num(t.symbolId), volume: num(t.volume), side: num(t.tradeSide) === SIDE.SELL ? "sell" : "buy",
    price: num(p.price) || 0, sl: num(p.stopLoss) || 0, tp: num(p.takeProfit) || 0, comment: str(t.comment), label: str(t.label),
  };
}
