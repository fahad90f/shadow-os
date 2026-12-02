// SPDX-License-Identifier: GPL-3.0-or-later
// Where the trading app is mounted on the site. In the repository's Vercel
// project (vercel.json at the repository root) the update site has "/" and
// this app "/trading": next.config.ts sets it as Next.js's basePath, which
// covers pages, <Link> and /_next assets; the browser's own fetch() calls and
// plain <a> links put it in front themselves (with BASE_PATH below).
// To serve the app at the root of its own project instead, make this "".
export const BASE_PATH = "/trading";

// "/api/state" -> "/trading/api/state"
export const withBase = (path: string): string => `${BASE_PATH}${path}`;
