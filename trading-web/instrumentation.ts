// SPDX-License-Identifier: GPL-3.0-or-later
// Next.js calls this once when the server starts.
export async function register(): Promise<void> {
  // The server on the VPS (next start) only: a serverless host ends its own.
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NODE_ENV === "production" && !process.env.VERCEL) {
    (await import("./lib/shutdown")).endQuickly();
  }
}
