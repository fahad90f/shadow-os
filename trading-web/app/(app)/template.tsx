// SPDX-License-Identifier: GPL-3.0-or-later
// Each page comes in through a short 3D move (globals.css, .scene).
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="scene">{children}</div>;
}
