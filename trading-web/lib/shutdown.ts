// SPDX-License-Identifier: GPL-3.0-or-later
// Ending quickly when the service is stopped (SIGTERM: every new version).
//
// Next.js then takes no new connection, waits until every connection is gone,
// and ends. A web server in front (Caddy) keeps its connections: one used
// again and again by open pages is never idle for long enough to be dropped,
// and one it opened and never used is not dropped at all. The old version so
// stayed until systemd killed it 90 seconds later, and the bot was away for
// that long. Here every request under way still gets its whole answer (a run
// of the bot is one), told to be the last on its connection; what is left open
// after that is closed.
import { subscribe } from "node:diagnostics_channel";
import type { Server, ServerResponse } from "node:http";

const LOOK_EVERY_MS = 100;

let started = false;

export function endQuickly(): void {
  if (started) return;
  started = true;
  let server: Server | null = null;
  let stopping = false;
  const open = new Set<ServerResponse>(); // being answered

  const last = (response: ServerResponse) => { if (!response.headersSent) response.setHeader("Connection", "close"); };
  subscribe("http.server.request.start", (message) => {
    const { response, server: from } = message as { response: ServerResponse; server: Server };
    server = from;
    open.add(response);
    response.once("close", () => open.delete(response));
    if (stopping) last(response);
  });

  const letGo = () => {
    if (open.size === 0) server?.closeAllConnections(); // also the ones never used
    else server?.closeIdleConnections();
  };
  process.once("SIGTERM", () => {
    stopping = true;
    for (const response of open) last(response);
    // After Next.js's own handler, whichever was added first: it closes the door.
    setImmediate(letGo);
    setInterval(letGo, LOOK_EVERY_MS).unref();
  });
}
