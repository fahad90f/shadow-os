// SPDX-License-Identifier: GPL-3.0-or-later
// Commands for the Windows VPS from the admin dashboard (lib/vpscommands.ts,
// /api/admin/vps/commands), the VPS played through /api/mt5host. A fresh JSON
// database file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CommandsView } from "@/lib/vpscommands";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "st-vpscmd-"));
process.env.DATABASE_FILE = path.join(dir, "test.json");
process.env.SESSION_SECRET = "a test secret that is long enough for sealing";
process.env.ADMIN_PASSWORD = "a test admin password";
process.env.MFA_REQUIRED = "0";
process.env.MARKET_SOURCE = "demo";
delete process.env.OANDA_TOKEN;
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let cmd: typeof import("@/lib/vpscommands");
let mt5: typeof import("@/lib/mt5host");
let db: typeof import("@/lib/db");
let auth: typeof import("@/lib/authstore");
let route: typeof import("@/app/api/admin/vps/commands/route");
let host: typeof import("@/app/api/mt5host/route");
let cookie = "", key = "";

const SEC = 1000, MIN = 60 * SEC;
const URL_ = "http://localhost/trading/api/admin/vps/commands";
const headers = (as = cookie) => ({ "Content-Type": "application/json", cookie: as });
type Body = { error?: string; until?: number; refused?: string; mfa?: string; commands?: CommandsView | null };
const read = async (r: Response) => ({ status: r.status, ...((await r.json()) as Body) });
const post = async (body: unknown, as?: string) => read(await route.POST(new Request(URL_, { method: "POST", headers: headers(as), body: JSON.stringify(body) })));
const get = async (id = "", as?: string) => read(await route.GET(new Request(`${URL_}?id=${id}`, { headers: headers(as) })));
const signIn = async () => ((await (await import("@/app/api/admin/login/route")).POST(new Request("http://localhost/trading/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }) }))).headers.get("set-cookie") ?? "").split(";")[0];

type Told = { command?: { id: string; text: string; seconds: number }; stop?: string; every: number };
const NEW = { commands: { on: true, folder: "C:\\Users\\Administrator" } };
// One round of the VPS's program.
const vps = async (command: Record<string, unknown> | null = null, agent: Record<string, unknown> = NEW): Promise<Told> => {
  const r = await host.POST(new Request("http://localhost/trading/api/mt5host", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ ask: "work", now: Date.now(), version: "1.4", machine: { name: "VPS", cpus: 1, ramMb: 8000, freeRamMb: 4000 }, agent, command, accounts: {} }) }));
  expect(r.status).toBe(200);
  return (await r.json()) as Told;
};

beforeAll(async () => {
  [cmd, mt5, db, auth, route, host] = await Promise.all([import("@/lib/vpscommands"), import("@/lib/mt5host"), import("@/lib/db"), import("@/lib/authstore"), import("@/app/api/admin/vps/commands/route"), import("@/app/api/mt5host/route")]);
  cookie = await signIn();
  const made = await (await import("@/app/api/admin/mt5/route")).POST(new Request("http://localhost/trading/api/admin/mt5", { method: "POST", headers: headers(), body: JSON.stringify({ action: "key" }) }));
  key = ((await made.json()) as { key: string }).key;
});
beforeEach(async () => {
  cmd.forgetCommands();
  await db.deleteKey("vps:command");
  await db.deleteKey("vps:commands");
});
const unlock = () => post({ action: "unlock", password: process.env.ADMIN_PASSWORD });

describe("who may", () => {
  it("nobody without the admin's sign-in, and a signed-in admin only after the password once more", async () => {
    await vps();
    expect((await get("", "")).status).toBe(401);
    expect((await post({ action: "run", text: "hostname" }, "")).status).toBe(401);
    expect(await get()).toMatchObject({ status: 200, until: 0, commands: null });
    for (const action of ["run", "stop", "clear"]) expect(await post({ action, text: "hostname" })).toMatchObject({ status: 403, until: 0 });
    expect(await post({ action: "unlock", password: "wrong" })).toMatchObject({ status: 403, error: "That is not the admin password." });
    expect((await get()).until).toBe(0);
    const open = await unlock();
    expect(open.status).toBe(200);
    expect(open.until! - Date.now()).toBeGreaterThan(14 * MIN);
    expect(open.commands).toEqual({ busy: false, list: [], shown: null });
    // Another sign-in of the same admin is still locked.
    expect((await get("", await signIn())).until).toBe(0);
    expect((await post({ action: "lock" })).until).toBe(0);
    expect((await post({ action: "run", text: "hostname" })).status).toBe(403);
    expect((await vps()).command).toBeUndefined();
  });

  it("locks itself a quarter of an hour after the last command", async () => {
    await unlock();
    const sid = cookie.slice(cookie.indexOf("=") + 1);
    expect(await auth.consoleUntil(sid, Date.now() + 14 * MIN)).toBeGreaterThan(0);
    expect(await auth.consoleUntil(sid, Date.now() + 16 * MIN)).toBe(0);
  });

  it("asks for the authenticator's code when that is on, and shuts out who guesses", async () => {
    await post({ action: "lock" });
    process.env.MFA_REQUIRED = "1";
    try {
      const { codeAt, stepOf } = await import("@/lib/totp");
      const secret = await auth.startMfa("admin", "admin"), step = stepOf();
      expect(await auth.finishMfa("admin", "admin", codeAt(secret, step - 1))).not.toBeNull();
      expect(await unlock()).toMatchObject({ status: 200, mfa: "code" });
      expect((await get()).until).toBe(0);
      expect(await post({ action: "unlock", password: process.env.ADMIN_PASSWORD, code: "000000" })).toMatchObject({ status: 403, mfa: "code" });
      expect((await post({ action: "unlock", password: process.env.ADMIN_PASSWORD, code: codeAt(secret, step) })).until).toBeGreaterThan(0);
      await post({ action: "lock" });
      for (let i = 0; i < 5; i++) await post({ action: "unlock", password: "guess" });
      expect((await unlock()).status).toBe(429);
    } finally {
      process.env.MFA_REQUIRED = "0";
      await auth.removeMfa("admin", "admin");
      await auth.noteSuccess([{ kind: "admin", id: auth.requestInfo(new Headers()).ip }]);
    }
  }, 20_000);
});

describe("a command", () => {
  beforeEach(async () => { await vps(); await unlock(); });

  it("goes to the VPS, and what it writes comes back", async () => {
    expect((await vps()).every).toBe(2);
    const sent = await post({ action: "run", text: "  Get-Date\r\nhostname " });
    expect(sent.commands).toMatchObject({ busy: true, list: [{ text: "Get-Date\nhostname", state: "waiting" }] });
    const { command, every } = await vps();
    expect(command).toEqual({ id: sent.commands!.list[0].id, text: "Get-Date\nhostname", seconds: 600 });
    expect(every).toBe(1);
    const id = command!.id;
    // Handed out until the VPS says that it has it.
    expect((await vps()).command?.id).toBe(id);
    expect((await vps({ id, state: "starting", code: null, began: 0, ended: 0, note: "" })).command).toBeUndefined();
    const began = Date.now();
    await vps({ id, state: "running", code: null, began, ended: 0, note: "", output: "Tuesday\n", cut: false });
    expect((await get()).commands).toMatchObject({ busy: true, list: [{ state: "running" }], shown: { id, output: "Tuesday\n" } });
    expect((await post({ action: "run", text: "whoami" }))).toMatchObject({ status: 400, error: expect.stringMatching(/still at work/) });
    await vps({ id, state: "running", code: null, began, ended: 0, note: "" }); // nothing new written
    expect((await get()).commands!.shown!.output).toBe("Tuesday\n");
    expect((await vps({ id, state: "done", code: 0, began, ended: began + 1500, note: "", output: "Tuesday\r\n\u001b[32mVPS-1\u001b[0m\n", cut: false })).every).toBe(2);
    const v = (await get()).commands!;
    expect(v).toMatchObject({ busy: false, list: [{ state: "done", code: 0 }], shown: { output: "Tuesday\nVPS-1\n", cut: false } });
    expect(v.list[0].ended! - v.list[0].began!).toBe(1500);
    expect(Math.abs(v.list[0].began! - began)).toBeLessThan(1000); // (the clocks are compared across the network)
    // The VPS goes on saying how its last one stands: nothing changes, and nothing is run again.
    for (let i = 0; i < 3; i++) expect((await vps({ id, state: "done", code: 0, began, ended: began + 1500, note: "", output: "other" })).command).toBeUndefined();
    cmd.forgetCommands(); // (this site was started again)
    await vps({ id, state: "done", code: 0, began, ended: began + 1500, note: "", output: "other" });
    expect((await get()).commands).toEqual(v);
  });

  it("is stopped: at once while it waits, otherwise by the VPS", async () => {
    await post({ action: "run", text: "one" });
    expect((await post({ action: "stop" })).commands).toMatchObject({ busy: false, list: [{ state: "stopped", began: null }] });
    expect((await vps()).command).toBeUndefined();
    await post({ action: "run", text: "two" });
    const id = (await vps()).command!.id;
    expect((await post({ action: "stop" })).commands).toMatchObject({ busy: true, list: [{ stopping: true }, {}] });
    expect((await vps({ id, state: "running", began: 1 })).stop).toBe(id);
    await vps({ id, state: "stopped", began: Date.now(), ended: Date.now(), code: null });
    expect((await get()).commands).toMatchObject({ busy: false, list: [{ text: "two", state: "stopped" }, { text: "one" }] });
    expect(await post({ action: "stop" })).toMatchObject({ status: 400 });
  });

  it("not taken within a minute, it never runs", async () => {
    const now = Date.now();
    await cmd.runCommand("late", now);
    expect((await cmd.commandsView("", now + 61 * SEC)).list).toMatchObject([{ state: "missed", given: false }]);
    expect(await cmd.commandRound(null, true, now + 62 * SEC)).toEqual({});
    await cmd.runCommand("late too", now);
    expect(await cmd.commandRound(null, true, now + 61 * SEC)).toEqual({});
    expect((await cmd.commandsView("", now)).list.map((c) => c.state)).toEqual(["missed", "missed"]);
  });

  it("given up here but run there after all: what the VPS says is taken", async () => {
    const now = Date.now();
    const { id } = await cmd.runCommand("slow", now);
    expect((await cmd.commandRound(null, true, now + 50 * SEC)).command?.id).toBe(id);
    expect((await cmd.commandsView("", now + 61 * SEC)).list).toMatchObject([{ state: "missed", given: true }]);
    await cmd.commandRound({ id, state: "done", code: 0, began: now + 51 * SEC, ended: now + 90 * SEC, output: "ran" }, true, now + 100 * SEC);
    expect(await cmd.commandsView("", now)).toMatchObject({ list: [{ state: "done" }], shown: { output: "ran" } });
  });

  it("a VPS that knows nothing of it any more: cut short, with what it wrote", async () => {
    const now = Date.now(), { id } = await cmd.runCommand("Restart-Computer", now);
    await cmd.commandRound(null, true, now);
    await cmd.commandRound({ id, state: "running", began: now, output: "so far" }, true, now);
    await cmd.commandRound(null, true, now + 30 * SEC);
    expect((await cmd.commandsView("", now)).busy).toBe(true); // not at the first word
    await cmd.commandRound(null, true, now + 51 * SEC);
    expect(await cmd.commandsView("", now)).toMatchObject({ busy: false, list: [{ state: "lost" }], shown: { output: "so far" } });
  });

  it("times are ours, though the VPS's clock is ahead", async () => {
    const now = Date.now(), ahead = 90 * SEC, { id } = await cmd.runCommand("x", now);
    await cmd.commandRound(null, true, now, ahead);
    await cmd.commandRound({ id, state: "done", code: 5, began: now + ahead + 1000, ended: now + ahead + 3000, output: "" }, true, now + 4000, ahead);
    expect((await cmd.commandsView()).list[0]).toMatchObject({ began: now + 1000, ended: now + 3000, code: 5 });
  });

  it("only the end of a long answer is kept, and the last 25 commands", async () => {
    for (let i = 0; i < 27; i++) {
      const { id } = await cmd.runCommand(`c${i}`);
      await cmd.commandRound(null, true);
      await cmd.commandRound({ id, state: "done", code: 0, output: i === 26 ? `${"x".repeat(70_000)}end` : `out ${i}` }, true);
    }
    const v = (await get()).commands!;
    expect(v.list).toHaveLength(25);
    expect([v.shown!.output.length, v.shown!.output.endsWith("end"), v.shown!.cut]).toEqual([60_000, true, true]);
    const old = v.list.find((c) => c.text === "c5")!;
    expect((await get(old.id)).commands!.shown).toEqual({ id: old.id, output: "out 5", cut: false });
    expect((await post({ action: "clear" })).commands!.list).toEqual([]);
  });

  it("is refused where it cannot run", async () => {
    expect((await post({ action: "run", text: "   " })).error).toMatch(/Type a command/);
    expect((await post({ action: "run", text: "x".repeat(8001) })).error).toMatch(/at most 8,000/);
    expect((await post({ action: "run", text: 5 })).status).toBe(400);
    expect((await post({ action: "nonsense" })).status).toBe(400);
    await vps(null, {});
    expect(await post({ action: "run", text: "x" })).toMatchObject({ status: 409, error: expect.stringMatching(/too old/) });
    await vps(null, { commands: { on: false, folder: "C:\\" } });
    expect(await post({ action: "run", text: "x" })).toMatchObject({ status: 409, error: expect.stringMatching(/switched off/) });
    expect(await mt5.commandsRefused(Date.now() + 2 * MIN)).toMatch(/does not answer/);
    // Switched off there after it was sent: it is not handed out.
    await vps();
    await post({ action: "run", text: "x" });
    expect((await vps(null, { commands: { on: false, folder: "C:\\" } })).command).toBeUndefined();
  });

  it("neither the command nor its answer can be read in the database, nor put in there", async () => {
    await post({ action: "run", text: "net user secret-name" });
    const { id } = (await vps()).command!;
    const kept = JSON.stringify(await db.getJson("vps:command", null));
    await vps({ id, state: "done", code: 0, output: "secret-answer" });
    expect(kept + JSON.stringify(await db.getJson("vps:commands", null))).not.toMatch(/secret-(name|answer)/);
    await db.setJson("vps:command", { id: "11111111-1111", at: Date.now(), text: "format C:", state: "waiting", given: 0, stop: false, began: null, ended: null, code: null, note: "" });
    expect((await vps()).command).toBeUndefined();
    expect((await get()).commands).toMatchObject({ busy: false, list: [{ state: "failed" }, { state: "done" }] });
  });

  it("the accounts' alerts come with every answer, command or not", async () => {
    await post({ action: "run", text: "x" });
    expect(await vps()).toMatchObject({ accounts: [], command: { text: "x" } });
  });
});

describe("what a program writes", () => {
  it("becomes plain text", () => {
    expect(cmd.plain("a\u001b[1;31mb\u001b[0m\u001b]0;title\u0007c\r\n10 %\r20 %\u0000\tend")).toBe("abc\n10 %\n20 %\tend");
  });
});
