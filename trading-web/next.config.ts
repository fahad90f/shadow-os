// SPDX-License-Identifier: GPL-3.0-or-later
import type { NextConfig } from "next";
import { BASE_PATH } from "./lib/base";

const config: NextConfig = {
  // Mounted under /trading in the repository's Vercel project (vercel.json
  // at the repository root sends /trading/* here): see lib/base.ts.
  basePath: BASE_PATH || undefined,
  async redirects() {
    // Run on its own (npm run dev, or a project of its own): / opens the app.
    return BASE_PATH ? [{ source: "/", destination: BASE_PATH, basePath: false, permanent: false }] : [];
  },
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
