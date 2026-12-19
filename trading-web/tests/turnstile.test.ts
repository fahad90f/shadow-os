// SPDX-License-Identifier: GPL-3.0-or-later
// Cloudflare Turnstile on the sign-in (lib/turnstile.ts): the server's check of
// the widget's token, with siteverify answered by a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientIp, turnstileEnabled, verifyTurnstile } from "@/lib/turnstile";

const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe("turnstile", () => {
  beforeEach(() => {
    vi.stubEnv("TURNSTILE_SECRET", "test-secret");
    vi.stubEnv("TURNSTILE_HOSTNAMES", "trading.apexacademypk.com, localhost");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("is on only with a secret", () => {
    expect(turnstileEnabled()).toBe(true);
    vi.stubEnv("TURNSTILE_SECRET", "  ");
    expect(turnstileEnabled()).toBe(false);
  });

  it("passes a good token, and sends the secret, the token and the address", async () => {
    const fetch = reply({ success: true, action: "login", hostname: "trading.apexacademypk.com" });
    vi.stubGlobal("fetch", fetch);
    expect(await verifyTurnstile("tok", "login", "1.2.3.4")).toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    const sent = new URLSearchParams(String(init.body));
    expect([sent.get("secret"), sent.get("response"), sent.get("remoteip")]).toEqual(["test-secret", "tok", "1.2.3.4"]);
  });

  it("accepts the hostname however it was configured (full URL, mixed case, spaces)", async () => {
    vi.stubEnv("TURNSTILE_HOSTNAMES", " https://Trading.ApexAcademyPK.com/trading/login , localhost ");
    vi.stubGlobal("fetch", reply({ success: true, action: "login", hostname: "trading.apexacademypk.com" }));
    expect(await verifyTurnstile("tok", "login")).toBe(true);
  });

  it("refuses a failed check, another action, or another hostname", async () => {
    vi.stubGlobal("fetch", reply({ success: false, "error-codes": ["timeout-or-duplicate"] }));
    expect(await verifyTurnstile("tok", "login")).toBe(false);
    vi.stubGlobal("fetch", reply({ success: true, action: "contact", hostname: "trading.apexacademypk.com" }));
    expect(await verifyTurnstile("tok", "login")).toBe(false);
    vi.stubGlobal("fetch", reply({ success: true, action: "login", hostname: "evil.example" }));
    expect(await verifyTurnstile("tok", "login")).toBe(false);
  });

  it("fails closed: siteverify down, an error status, no hostnames, a missing or oversized token", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect(await verifyTurnstile("tok", "login")).toBe(false);
    vi.stubGlobal("fetch", reply({ success: true, action: "login", hostname: "trading.apexacademypk.com" }, 500));
    expect(await verifyTurnstile("tok", "login")).toBe(false);
    const fetch = reply({ success: true, action: "login", hostname: "trading.apexacademypk.com" });
    vi.stubGlobal("fetch", fetch);
    expect(await verifyTurnstile("", "login")).toBe(false);
    expect(await verifyTurnstile(undefined, "login")).toBe(false);
    expect(await verifyTurnstile("x".repeat(2049), "login")).toBe(false);
    vi.stubEnv("TURNSTILE_HOSTNAMES", "");
    expect(await verifyTurnstile("tok", "login")).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reads the visitor's address from Cloudflare, then the proxies", () => {
    expect(clientIp(new Headers({ "cf-connecting-ip": "9.9.9.9", "x-forwarded-for": "1.1.1.1" }))).toBe("9.9.9.9");
    expect(clientIp(new Headers({ "x-forwarded-for": " 1.1.1.1 , 2.2.2.2" }))).toBe("1.1.1.1");
    expect(clientIp(new Headers())).toBeUndefined();
  });
});
