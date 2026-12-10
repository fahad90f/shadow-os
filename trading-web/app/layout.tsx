// SPDX-License-Identifier: GPL-3.0-or-later
import type { Metadata, Viewport } from "next";
import { Backdrop } from "@/components/Backdrop";
import "./globals.css";

export const metadata: Metadata = {
  title: "Shadow Trading",
  description: "The SBT strategy on live forex prices, with a paper account and an AI desk.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#05070d" };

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
