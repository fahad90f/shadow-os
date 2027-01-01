// SPDX-License-Identifier: GPL-3.0-or-later
// Setup alerts in a Discord channel: a setup was made, its price is at the
// testing point (be ready), its trade was executed, the trade's stop moved
// (break-even, the trailing stop), the trade closed (target, stop, ...). They
// follow one account's bot (its markets, timeframes and rules), chosen on the
// admin dashboard, so that a setup several accounts trade is said once.
//
// They are posted with a webhook of the channel: it can write to that one
// channel and nothing else, so no Discord bot token is kept here. Its address
// is a secret (whoever has it can post there): it is stored encrypted
// (lib/secretbox.ts), never shown again and never written to the log.
//
// The bot's run only notes what happened (lib/bot.ts); it is sent after the
// run, so that Discord being slow or down never holds a trade up.
import { accountExists } from "./accounts";
import { atmText, SITE_NAME } from "./brand";
import { asUser, currentUser, DEFAULT_USER, getJson, log, setJson, withLock } from "./db";
import { price } from "./format";
import { displayName, TIMEFRAMES } from "./market";
import { open, seal, secretboxReady } from "./secretbox";

export const ALERT_KINDS = ["made", "test", "executed", "stop", "closed"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export const DISCORD_SWITCHES = [...ALERT_KINDS, "everyone"] as const;
type SwitchName = (typeof DISCORD_SWITCHES)[number];

interface Zone { bottom: number; top: number; label: string }
export interface SetupAlert {
  kind: "made" | "test" | "executed";
  time: number;
  symbol: string;
  interval: string;
  buy: boolean;
  model: string;
  zone: Zone | null; // where the setup is tested
  others: { model: string; zone: Zone | null }[]; // the other models on the same structure
  entry: number; // executed: the entry
  now: number; // at the testing point: the price
  stop: number;
  target: number;
  rewardRisk: number;
  note: string; // one more line ("" none)
}
export interface TradeAlert {
  kind: "stop" | "closed";
  how: string; // closed: the trade's reason (lib/core TradeReason, lib/trail.ts stoppedAs); stop: "break_even", "trailing_stop" or "first_stop"
  time: number;
  symbol: string;
  interval: string;
  buy: boolean;
  model: string; // "" when no model opened it
  entry: number;
  stop: number; // where it stands now (closed: where it stood)
  target: number;
  exit: number; // closed
  r: number | null; // in R: what the trade made, or makes at the stop now; null: it had no stop to measure by
}
type Alert = SetupAlert | TradeAlert;

interface Config extends Record<SwitchName, boolean> {
  webhook: string; // sealed; "": not connected
  channel: string; // the channel's id
  name: string; // the webhook's name in Discord
  account: string;
  timeframes: string[]; // of the account's; none chosen: all of them
  connectedAt: number;
}
interface Status { sentAt: number; sent: number; error: string; errorAt: number }
interface Waiting { alert: Alert; tries: number }

const CONFIG = "discord:alerts", STATUS = "discord:status"; // shared by every account (lib/db.ts)
const QUEUE = "discord:queue"; // the followed account's own: not sent yet
const PURPOSE = "discord-webhook";
const DEFAULTS: Config = { webhook: "", channel: "", name: "", account: DEFAULT_USER, timeframes: [], connectedAt: 0, made: true, test: true, executed: true, stop: true, closed: true, everyone: true };

// Too old to say (Discord was down): "be ready" is about now, the others are news for a while.
const LATE_MS: Record<AlertKind, number> = { made: 15 * 60_000, test: 3 * 60_000, executed: 30 * 60_000, stop: 15 * 60_000, closed: 30 * 60_000 };
const SEND_FOR_MS = 15_000; // one run sends for at most this long; the rest goes with the next
const TIMEOUT_MS = 8_000;
const TRIES = 3;

let fetcher: typeof fetch | null = null; // tests
export function setDiscordFetch(f: typeof fetch | null): void { fetcher = f; }
const call = (url: string, init: RequestInit = {}) => (fetcher ?? fetch)(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });

async function config(): Promise<Config> {
  return { ...DEFAULTS, ...(await getJson<Partial<Config> | null>(CONFIG, null)) };
}
async function status(): Promise<Status> {
  return { sentAt: 0, sent: 0, error: "", errorAt: 0, ...(await getJson<Partial<Status> | null>(STATUS, null)) };
}

/** A webhook's address as Discord gives it, in one form; "" for anything else (nothing but Discord is ever called). */
export function webhookOf(text: string): string {
  const m = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks\/(\d{15,22})\/([\w-]{40,120})\/?$/.exec(text.trim());
  return m ? `https://discord.com/api/webhooks/${m[1]}/${m[2]}` : "";
}

// ---- what the admin dashboard does ---------------------------------------------------

export interface DiscordView extends Record<SwitchName, boolean> {
  connected: boolean; channel: string; name: string; account: string; timeframes: string[]; sentAt: number; sent: number; error: string;
}

export async function discordView(): Promise<DiscordView> {
  const c = await config(), s = await status();
  return { connected: !!c.webhook, channel: c.channel, name: c.name, account: c.account, timeframes: c.timeframes,
           made: c.made, test: c.test, executed: c.executed, stop: c.stop, closed: c.closed, everyone: c.everyone, sentAt: s.sentAt, sent: s.sent, error: s.error };
}

/** Connect a channel's webhook, after asking Discord whether it is one. "" when done. */
export async function connectDiscord(text: string, now = Date.now()): Promise<string> {
  const url = webhookOf(text);
  if (!url) return "That is not a Discord webhook address. It starts with https://discord.com/api/webhooks/.";
  if (!secretboxReady()) return "The server has no SESSION_SECRET, so the address cannot be kept safely.";
  let hook: { channel_id?: unknown; name?: unknown };
  try {
    const r = await call(url);
    if (r.status === 401 || r.status === 404) return "Discord does not know this webhook. Copy its address again.";
    if (!r.ok) return `Discord answered with an error (${r.status}); try again in a moment.`;
    hook = (await r.json()) as typeof hook;
  } catch {
    return "Discord did not answer; try again in a moment.";
  }
  await setJson(CONFIG, { ...(await config()), webhook: seal(url, PURPOSE), channel: String(hook.channel_id ?? "").replace(/\D/g, "").slice(0, 22), name: String(hook.name ?? "").slice(0, 80), connectedAt: now });
  await setJson(STATUS, { sentAt: 0, sent: 0, error: "", errorAt: 0 });
  return "";
}

export async function disconnectDiscord(): Promise<void> {
  await setJson(CONFIG, { ...(await config()), webhook: "", channel: "", name: "", connectedAt: 0 });
}

export async function changeDiscord(name: string, value: unknown): Promise<string> {
  const c = await config();
  if (name === "account") {
    const user = String(value ?? "").trim().toLowerCase();
    if (!user || !(await accountExists(user))) return "There is no such account.";
    c.account = user;
  } else if (name === "timeframes") {
    if (!Array.isArray(value) || value.some((v) => !(TIMEFRAMES as readonly unknown[]).includes(v))) return "Unknown timeframe.";
    c.timeframes = TIMEFRAMES.filter((t) => value.includes(t));
  } else {
    const which = DISCORD_SWITCHES.find((s) => s === name);
    if (!which) return "Unknown setting.";
    if (typeof value !== "boolean") return "Expected on or off.";
    c[which] = value;
  }
  await setJson(CONFIG, c);
  return "";
}

/** One message to see that it arrives; it pings nobody. */
export async function testDiscord(): Promise<string> {
  const c = await config();
  const url = c.webhook ? open(c.webhook, PURPOSE) : null;
  if (!url) return "Connect a channel first.";
  const sent = await post(url, { content: "Test message: setup alerts will be posted in this channel.", allowed_mentions: { parse: [] } });
  await setJson(STATUS, sent.ok ? { ...(await status()), error: "", errorAt: 0 } : { ...(await status()), error: sent.error, errorAt: Date.now() });
  return sent.ok ? "" : sent.error;
}

// ---- what the bot's run notes --------------------------------------------------------

const noted = new Map<string, Alert[]>(); // by account, during its run

/** Which alerts this account's run on a timeframe is to note; null: it is not one followed, or no channel is connected. */
export async function discordWants(interval: string): Promise<Record<AlertKind, boolean> | null> {
  const c = await config();
  const followed = c.webhook && c.account === currentUser().toLowerCase() && (!c.timeframes.length || c.timeframes.includes(interval));
  return followed ? { made: c.made, test: c.test, executed: c.executed, stop: c.stop, closed: c.closed } : null;
}

export function noteAlert(a: Alert): void {
  const user = currentUser().toLowerCase();
  noted.set(user, [...(noted.get(user) ?? []), a]);
}

/** After a run: send what it noted, and what could not be sent before. False: another run is sending just now. */
export async function sendNoted(): Promise<boolean> {
  const user = currentUser().toLowerCase();
  const c = await config();
  if (!c.webhook || c.account !== user) { noted.delete(user); return true; }
  return (await withLock("discord", 60_000, async () => {
    const before = await getJson<Waiting[]>(QUEUE, []);
    const fresh = noted.get(user) ?? [];
    noted.delete(user);
    const waiting: Waiting[] = [...before, ...fresh.map((alert) => ({ alert, tries: 0 }))].filter((w) => Date.now() - w.alert.time <= LATE_MS[w.alert.kind] && c[w.alert.kind]);
    if (!waiting.length) {
      if (before.length) await setJson(QUEUE, []);
      return true;
    }
    const url = open(c.webhook, PURPOSE);
    const s = await status();
    const end = Date.now() + SEND_FOR_MS;
    const left: Waiting[] = [];
    let error = url ? "" : "The webhook's address cannot be read any more; connect the channel again.";
    while (waiting.length && !error && Date.now() < end) {
      const w = waiting.shift()!;
      const r = await post(url!, messageOf(w.alert, c.everyone));
      if (r.ok) { s.sent++; s.sentAt = Date.now(); s.error = ""; s.errorAt = 0; continue; }
      if (r.waitMs > 0 && Date.now() + r.waitMs < end) { // Discord's own limit: as long as it says
        waiting.unshift(w);
        await new Promise((done) => setTimeout(done, r.waitMs));
        continue;
      }
      if (r.waitMs > 0 || ++w.tries < TRIES) left.push(w);
      error = r.error;
    }
    if (error) {
      if (s.error !== error) await log("error", `Discord: ${error}`); // once, not at every run
      Object.assign(s, { error, errorAt: Date.now() });
    }
    await setJson(QUEUE, [...left, ...waiting].slice(-50));
    await setJson(STATUS, s);
    return true;
  })) ?? false;
}

/** After a scheduler's round, and after something done by hand: the followed account's. It never fails. */
export async function sendDiscord(): Promise<void> {
  try {
    const c = await config();
    if (c.webhook) await asUser(c.account, async () => {
      for (let i = 0; i < 20 && !(await sendNoted()); i++) await new Promise((done) => setTimeout(done, 250));
    });
  } catch (e) {
    await log("error", `Discord: ${(e as Error).message}`).catch(() => {});
  }
}

// ---- the message ---------------------------------------------------------------------

const TITLES: Record<SetupAlert["kind"], (what: string) => string> = {
  made: (what) => `🧩 Setup made: ${what}`,
  test: (what) => `⚠️ Be ready: ${what} is on its testing point`,
  executed: (what) => `✅ Trade executed: ${what}`,
};
const MOVED: Record<string, (what: string, stop: string) => string> = {
  break_even: (what) => `🛡️ Break-even: ${what}, the stop is at the entry now`,
  trailing_stop: (what, stop) => `🔒 Trailing stop: ${what}, the stop is at ${stop} now`,
  first_stop: (what, stop) => `↩️ Stop loss: ${what}, back at its first place, ${stop}`,
};
const CLOSED: Record<string, (what: string) => string> = {
  take_profit: (what) => `🎯 Take profit hit: ${what}`,
  stop_loss: (what) => `🛑 Stop loss hit: ${what}`,
  break_even: (what) => `🛡️ Closed at break-even: ${what}`,
  trailing_stop: (what) => `🔒 Trailing stop hit: ${what}`,
  signal_flip: (what) => `🔁 Closed, the signal turned: ${what}`,
  manual: (what) => `✋ Closed by hand: ${what}`,
};
const COLOR = { made: 0x3b82f6, test: 0xf59e0b, buy: 0x16a34a, sell: 0xdc2626, even: 0x94a3b8 };

// "+1.85R"; a hair off nothing is nothing.
const inR = (r: number) => (Math.abs(r) < 0.005 ? "0.00R" : `${r > 0 ? "+" : ""}${r.toFixed(2)}R`);

const span = (z: Zone) => (z.top > z.bottom ? `${price(z.bottom)} – ${price(z.top)}` : `${/below/.test(z.label) ? "below " : /above/.test(z.label) ? "above " : ""}${price(z.top)}`);

export function messageOf(a: Alert, everyone: boolean): Record<string, unknown> {
  return "how" in a ? tradeMessage(a, everyone) : setupMessage(a, everyone);
}

const field = (name: string, value: string) => ({ name, value, inline: true });
const message = (title: string, everyone: boolean, time: number, color: number, fields: { name: string; value: string; inline: boolean }[], note = ""): Record<string, unknown> => ({
  content: `${everyone ? "@everyone " : ""}**${title}**`,
  allowed_mentions: { parse: everyone ? ["everyone"] : [] },
  embeds: [{ ...(note ? { description: atmText(note) } : {}), fields, timestamp: new Date(time).toISOString(), footer: { text: `${SITE_NAME} trading bot` }, color }],
});

// What became of a trade: its stop moved, or it closed. In R, not in money: that is the account's own.
function tradeMessage(a: TradeAlert, everyone: boolean): Record<string, unknown> {
  const pair = displayName(a.symbol), side = a.buy ? "BUY" : "SELL", closed = a.kind === "closed";
  const what = [side, pair, a.interval].filter(Boolean).join(" ");
  const title = closed ? (CLOSED[a.how] ?? ((w: string) => `Trade closed: ${w}`))(what) : (MOVED[a.how] ?? MOVED.trailing_stop)(what, price(a.stop));
  const fields = [field("Pair", pair), field("Side", side)]; // Discord refuses a message with an empty field
  if (a.interval) fields.push(field("Timeframe", a.interval));
  if (a.model) fields.push(field("Model", atmText(a.model)));
  fields.push(field("Entry", price(a.entry)));
  if (closed) fields.push(field("Exit", price(a.exit)));
  if (a.stop > 0) fields.push(field(closed ? "Stop loss" : "Stop loss now", price(a.stop)));
  if (a.target > 0) fields.push(field("Take profit", price(a.target)));
  if (a.r !== null) fields.push(field(closed ? "Result" : "Result at the stop", inR(a.r)));
  const r = a.r ?? 0;
  return message(title, everyone, a.time, !closed ? COLOR.made : Math.abs(r) < 0.005 ? COLOR.even : r > 0 ? COLOR.buy : COLOR.sell, fields);
}

function setupMessage(a: SetupAlert, everyone: boolean): Record<string, unknown> {
  const pair = displayName(a.symbol), side = a.buy ? "BUY" : "SELL";
  const title = TITLES[a.kind](`${side} ${pair} ${a.interval}`);
  const planned = a.kind === "executed" ? "" : " (planned)";
  const fields = [field("Pair", pair), field("Side", side), field("Timeframe", a.interval), field("Model", atmText(a.model))];
  if (a.kind === "executed") fields.push(field("Entry", price(a.entry)));
  if (a.kind === "test") fields.push(field("Price now", price(a.now)));
  if (a.kind !== "executed" && a.zone) fields.push(field(a.zone.label, span(a.zone)));
  if (a.stop > 0) fields.push(field(`Stop loss${planned}`, price(a.stop)));
  if (a.target > 0) fields.push(field(`Take profit${planned}`, price(a.target)));
  if (a.rewardRisk > 0) fields.push(field("Reward to risk", `${a.rewardRisk.toFixed(2)} : 1`));
  if (a.others.length) fields.push({ name: "Also on this structure", value: atmText(a.others.map((o) => o.model + (o.zone ? `: ${span(o.zone)}` : "")).join("\n")).slice(0, 1000), inline: false });
  return message(title, everyone, a.time, a.kind === "executed" ? (a.buy ? COLOR.buy : COLOR.sell) : COLOR[a.kind], fields, a.note);
}

// What went wrong is said without the address: it is a secret.
async function post(url: string, body: unknown): Promise<{ ok: boolean; error: string; waitMs: number }> {
  try {
    const r = await call(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return { ok: true, error: "", waitMs: 0 };
    if (r.status === 429) {
      const said = Number(((await r.json().catch(() => ({}))) as { retry_after?: unknown }).retry_after);
      return { ok: false, error: "Discord asks to post more slowly.", waitMs: Math.min(60_000, Math.max(500, (Number.isFinite(said) ? said : 5) * 1000 + 100)) };
    }
    if (r.status === 401 || r.status === 404) return { ok: false, error: "The webhook is gone (deleted in Discord?); connect the channel again.", waitMs: 0 };
    return { ok: false, error: `Discord refused the message (${r.status}).`, waitMs: 0 };
  } catch {
    return { ok: false, error: "Discord did not answer.", waitMs: 0 };
  }
}
