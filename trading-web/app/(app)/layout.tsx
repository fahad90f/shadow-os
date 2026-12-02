// SPDX-License-Identifier: GPL-3.0-or-later
import { Sidebar } from "@/components/Sidebar";
import { StateProvider } from "@/components/StateProvider";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <StateProvider>
      <div className="shell">
        <Sidebar />
        <div className="main">{children}</div>
      </div>
    </StateProvider>
  );
}
