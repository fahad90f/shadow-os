// SPDX-License-Identifier: GPL-3.0-or-later
// A new version starts at once (lib/shutdown.ts): on SIGTERM the running one
// ends although a proxy keeps connections to it, one used again and again and
// one never used, and a request under way (a run of the bot) gets its whole
// answer first.
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");
const started: ChildProcess[] = [];
const sockets: net.Socket[] = [];
let polling = false;
afterEach(() => {
  polling = false;
  for (const s of sockets.splice(0)) s.destroy();
  for (const p of started.splice(0)) p.kill("SIGKILL");
});

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const says = (p: ChildProcess, what: RegExp) => new Promise<string>((done) => {
  let text = "";
  p.stdout!.on("data", (d) => { text += String(d); const m = what.exec(text); if (m) done(m[1] ?? m[0]); });
});
async function start(how: "quick" | "plain") {
  const p = spawn(process.execPath, ["--import", "tsx", "tests/fixtures/stop-server.ts", how], { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
  started.push(p);
  return { p, port: Number(await says(p, /port (\d+)\n/)), ended: new Promise<number | null>((done) => p.on("exit", done)) };
}
const get = (port: number, url: string, agent?: http.Agent) => new Promise<{ body: string; connection?: string } | null>((done) => {
  http.get({ host: "127.0.0.1", port, path: url, agent }, (r) => {
    let body = "";
    r.on("data", (d) => { body += String(d); });
    r.on("end", () => done({ body, connection: r.headers.connection }));
    r.on("error", () => done(null));
  }).on("error", () => done(null));
});
// What Caddy does: connections used by open pages every moment, and one it opened but never used.
async function likeAProxy(port: number) {
  polling = true;
  for (let i = 0; i < 2; i++) {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    void (async () => { while (polling) { await get(port, "/", agent); await wait(20); } })();
  }
  sockets.push(net.connect(port, "127.0.0.1").on("error", () => undefined));
  await wait(200);
}

describe("ending when the service is stopped", () => {
  it("answers what is under way, then ends although a proxy keeps its connections", async () => {
    const { p, port, ended } = await start("quick");
    await likeAProxy(port);
    const asked = says(p, /slow/);
    const slow = get(port, "/slow", new http.Agent({ keepAlive: true }));
    await asked;
    const at = Date.now();
    p.kill("SIGTERM");
    expect(await ended).toBe(143);
    expect(Date.now() - at).toBeGreaterThan(300); // not before the answer
    expect(await slow).toEqual({ body: "the whole answer", connection: "close" });
  }, 15_000);

  it("would stay without it", async () => {
    const { p, port, ended } = await start("plain");
    await likeAProxy(port);
    p.kill("SIGTERM");
    expect(await Promise.race([ended, wait(1500).then(() => "still running")])).toBe("still running");
  }, 15_000);
});
