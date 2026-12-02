// SPDX-License-Identifier: GPL-3.0-or-later
import type { NextConfig } from "next";

const config: NextConfig = {
  // The SQLite client has native parts: load it from node_modules at run time.
  serverExternalPackages: ["@libsql/client", "libsql"],
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
      ],
    }];
  },
};

export default config;
