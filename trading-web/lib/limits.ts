// SPDX-License-Identifier: GPL-3.0-or-later
// Fair use per account, so that one account (or a script with its session)
// cannot use up what every account shares: the paid AI key, the price
// services' limits, the server's time. Kept in memory: the VPS runs one
// server process, and a restart only forgets the last minute.
//   take("desk", user, { perMinute: 6, inFlight: 1 }) -> a release function, or
//   null when the account must wait.
const hits = new Map<string, number[]>();
const running = new Map<string, number>();

export interface Rule { perMinute: number; inFlight?: number }

export const RULES = {
  desk: { perMinute: 6, inFlight: 1 }, // a question to the AI desk: a paid call that can take minutes
  review: { perMinute: 60, inFlight: 8 }, // one review asks about 20 models, 6 at a time
  models: { perMinute: 30, inFlight: 3 }, // testing the panel's models
  candles: { perMinute: 240 }, // a chart asks every 5 seconds; several charts and tabs fit
  replay: { perMinute: 60, inFlight: 4 }, // the setups of a bar replay: the strategy read over thousands of candles
  broker: { perMinute: 60, inFlight: 4 }, // the strategy on the broker's candles, for the chart that shows them
  forcedRun: { perMinute: 6 }, // a bot run asked for by a settings change
} satisfies Record<string, Rule>;

export function take(kind: keyof typeof RULES | string, user: string, rule: Rule, now = Date.now()): (() => void) | null {
  const key = `${kind}|${user}`;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= rule.perMinute) { hits.set(key, recent); return null; }
  const busy = running.get(key) ?? 0;
  if (rule.inFlight !== undefined && busy >= rule.inFlight) return null;
  recent.push(now);
  hits.set(key, recent);
  running.set(key, busy + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    running.set(key, Math.max(0, (running.get(key) ?? 1) - 1));
  };
}

// For what is slow or matters elsewhere (an MT5 started again on the VPS, a sign-in at a
// broker): at most 'many' an hour. 'wait' > 0: not now; undo(): it was not done after all.
const hours = new Map<string, number[]>();
export function hourly(kind: string, user: string, many: number, now = Date.now()): { wait: number; undo: () => void } {
  const key = `${kind}|${user}`;
  const recent = (hours.get(key) ?? []).filter((t) => now - t < 3_600_000);
  hours.set(key, recent);
  if (recent.length >= many) return { wait: recent[0] + 3_600_000 - now, undo: () => undefined };
  recent.push(now);
  return { wait: 0, undo: () => { const list = hours.get(key) ?? [], at = list.lastIndexOf(now); if (at >= 0) list.splice(at, 1); } };
}

export const tooMany = (what: string) => `Too many ${what} at once: wait a minute and try again.`;

export function resetLimitsForTests(): void {
  hits.clear();
  running.clear();
  hours.clear();
}

// A route handler (run as an account, lib/session.ts) under a rule; 'counts'
// says which requests count (all of them when absent).
export function limited(kind: string, rule: Rule, handler: (req: Request) => Promise<Response>, counts?: (req: Request) => Promise<boolean>) {
  return async (req: Request): Promise<Response> => {
    if (counts && !(await counts(req.clone()))) return handler(req);
    const { currentUser } = await import("./db");
    const release = take(kind, currentUser(), rule);
    if (!release) return Response.json({ error: tooMany(kind === "candles" ? "chart requests" : "AI requests") }, { status: 429, headers: { "Retry-After": "60" } });
    try {
      return await handler(req);
    } finally {
      release();
    }
  };
}
