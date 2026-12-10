// SPDX-License-Identifier: GPL-3.0-or-later
import { Shell } from "@/components/Shell";
import { StateProvider } from "@/components/StateProvider";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <StateProvider>
      <Shell>{children}</Shell>
    </StateProvider>
  );
}
