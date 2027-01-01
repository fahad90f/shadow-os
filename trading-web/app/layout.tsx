// SPDX-License-Identifier: GPL-3.0-or-later
import type { Metadata, Viewport } from "next";
import "@fontsource-variable/ibm-plex-sans";
import "@fontsource-variable/jetbrains-mono";
import "./globals.css";
import { SITE_NAME } from "@/lib/brand";

export const metadata: Metadata = {
  title: SITE_NAME,
  description: "The ATM strategy on live forex prices, with a paper account and an AI desk.",
};

// Every page is made per request: the Content Security Policy's nonce
// (proxy.ts) is new each time and has to be in the page's scripts.
export const dynamic = "force-dynamic";

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#060d26" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
