// SPDX-License-Identifier: GPL-3.0-or-later
import type { Metadata, Viewport } from "next";
import "@fontsource-variable/montserrat";
import "@fontsource-variable/jetbrains-mono";
import { Backdrop } from "@/components/Backdrop";
import "./globals.css";

export const metadata: Metadata = {
  title: "Apex Forex Trading",
  description: "The ATM strategy on live forex prices, with a paper account and an AI desk.",
};

// Every page is made per request: the Content Security Policy's nonce
// (proxy.ts) is new each time and has to be in the page's scripts.
export const dynamic = "force-dynamic";

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#02071e" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Backdrop />
        {children}
      </body>
    </html>
  );
}
