// SPDX-License-Identifier: GPL-3.0-or-later
import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/jetbrains-mono";
import { Backdrop } from "@/components/Backdrop";
import "./globals.css";

export const metadata: Metadata = {
  title: "Apex Forex Trading",
  description: "The SBT strategy on live forex prices, with a paper account and an AI desk.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#04060c" };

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
