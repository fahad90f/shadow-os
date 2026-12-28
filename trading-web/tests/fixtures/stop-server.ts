// SPDX-License-Identifier: GPL-3.0-or-later
// A server that ends as Next.js's does ("next start", start-server.js): on
// SIGTERM it takes no new connection, waits until all are gone, and exits with
// 143. With "quick" also as the site does (lib/shutdown.ts). GET /slow answers
// after half a second. For tests/shutdown.test.ts.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { endQuickly } from "../../lib/shutdown";

const server = http.createServer((req, res) => {
  if (req.url === "/slow") {
    process.stdout.write("slow\n");
    setTimeout(() => res.end("the whole answer"), 500);
  } else res.end("ok");
});
if (process.argv[2] === "quick") endQuickly();
process.on("SIGTERM", () => server.close(() => process.exit(143)));
server.listen(0, "127.0.0.1", () => process.stdout.write(`port ${(server.address() as AddressInfo).port}\n`));
