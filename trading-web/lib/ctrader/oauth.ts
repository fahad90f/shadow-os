// SPDX-License-Identifier: GPL-3.0-or-later
// Signing in with a cTrader ID (OAuth 2.0, help.ctrader.com/open-api/account-authentication):
// the user is sent to id.ctrader.com, allows this site to trade their
// accounts, and comes back to /api/ctrader/callback with a code that is
// exchanged for an access token (about 30 days) and a refresh token (no
// expiry). The site's Open API application is set on the server only:
// CTRADER_CLIENT_ID and CTRADER_CLIENT_SECRET (and CTRADER_REDIRECT_URI when
// the callback address is not the one this site works out).

export interface Tokens { accessToken: string; refreshToken: string; expiresAt: number }

export interface AppKeys { clientId: string; clientSecret: string; redirectUri: string }

const TOKEN_URL = "https://openapi.ctrader.com/apps/token";

// The application's keys, or null when the server has none. 'site': this
// app's address (origin and base path), for the callback when
// CTRADER_REDIRECT_URI does not name it.
export function appKeys(site = ""): AppKeys | null {
  const clientId = (process.env.CTRADER_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.CTRADER_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret) return null;
  const redirectUri = (process.env.CTRADER_REDIRECT_URI ?? "").trim() || (site ? `${site}/api/ctrader/callback` : "");
  return { clientId, clientSecret, redirectUri };
}

export function authorizeUrl(keys: AppKeys, state: string): string {
  const q = new URLSearchParams({ client_id: keys.clientId, redirect_uri: keys.redirectUri, scope: "trading", product: "web", state });
  return `https://id.ctrader.com/my/settings/openapi/grantingaccess/?${q.toString()}`;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

async function tokenCall(params: Record<string, string>, method: "GET" | "POST", fetcher: Fetch, now: number): Promise<Tokens> {
  const url = `${TOKEN_URL}?${new URLSearchParams(params).toString()}`;
  let body: Record<string, unknown> = {};
  try {
    const r = await fetcher(url, { method, headers: { Accept: "application/json", "Content-Type": "application/json" }, cache: "no-store" });
    body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok && !body.errorCode) throw new Error(`cTrader answered ${r.status}.`);
  } catch (e) {
    throw new Error(`The cTrader sign-in could not be completed: ${(e as Error).message}`);
  }
  if (body.errorCode) throw new Error(`cTrader refused the sign-in: ${String(body.description || body.errorCode)}`);
  const accessToken = String(body.accessToken ?? "");
  const refreshToken = String(body.refreshToken ?? "");
  if (!accessToken || !refreshToken) throw new Error("cTrader sent no token.");
  const expiresIn = Number(body.expiresIn) > 0 ? Number(body.expiresIn) : 2_628_000;
  return { accessToken, refreshToken, expiresAt: now + expiresIn * 1000 };
}

export function exchangeCode(keys: AppKeys, code: string, fetcher: Fetch = fetch, now = Date.now()): Promise<Tokens> {
  return tokenCall({ grant_type: "authorization_code", code, redirect_uri: keys.redirectUri, client_id: keys.clientId, client_secret: keys.clientSecret }, "GET", fetcher, now);
}

// A new access token (and refresh token); the old ones stop working.
export function refreshTokens(keys: AppKeys, refreshToken: string, fetcher: Fetch = fetch, now = Date.now()): Promise<Tokens> {
  return tokenCall({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: keys.clientId, client_secret: keys.clientSecret }, "POST", fetcher, now);
}
