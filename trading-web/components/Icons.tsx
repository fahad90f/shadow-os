// SPDX-License-Identifier: GPL-3.0-or-later
// The site's own line icons (drawn for it; 24 x 24, stroke = currentColor).
import { useId, type SVGProps } from "react";

type P = SVGProps<SVGSVGElement>;
const base = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export const IconLive = (p: P) => (<svg {...base} {...p}><path d="M3 17l5-6 4 4 7-9" /><path d="M15 6h4v4" /></svg>);
export const IconAnalysis = (p: P) => (<svg {...base} {...p}><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /><path d="M8 12.5l2-2 1.5 1.5L14 9" /></svg>);
export const IconDesk = (p: P) => (<svg {...base} {...p}><path d="M4 5.5h16v10H9l-5 4z" /><path d="M8 9.5h8M8 12.5h5" /></svg>);
export const IconHistory = (p: P) => (<svg {...base} {...p}><path d="M4 12a8 8 0 1 0 2.4-5.7" /><path d="M4 4v4h4" /><path d="M12 8v4.5l3 2" /></svg>);
export const IconPortfolio = (p: P) => (<svg {...base} {...p}><rect x="3.5" y="7" width="17" height="12" rx="2" /><path d="M9 7V5.5h6V7" /><path d="M3.5 12h17" /></svg>);
export const IconRisk = (p: P) => (<svg {...base} {...p}><path d="M12 3.5l7.5 3v5.5c0 4.2-3.2 7.4-7.5 8.5-4.3-1.1-7.5-4.3-7.5-8.5V6.5z" /><path d="M12 9v4M12 15.8v.2" /></svg>);
export const IconModels = (p: P) => (<svg {...base} {...p}><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M10 3.5v3.5M14 3.5v3.5M10 17v3.5M14 17v3.5M3.5 10h3.5M3.5 14h3.5M17 10h3.5M17 14h3.5" /></svg>);
export const IconSettings = (p: P) => (<svg {...base} {...p}><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></svg>);
export const IconAlerts = (p: P) => (<svg {...base} {...p}><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z" /><path d="M10 20.5a2.2 2.2 0 0 0 4 0" /></svg>);
export const IconAbout = (p: P) => (<svg {...base} {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8v.2" /></svg>);

// The mark: two candles and a rising line inside a rounded square.
export function BrandMark(p: P) {
  const g = useId();
  return (
    <svg viewBox="0 0 32 32" {...p}>
      <defs>
        <linearGradient id={g} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8b7cff" />
          <stop offset="1" stopColor="#2ee6a8" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#0f1320" stroke={`url(#${g})`} strokeWidth="1.5" />
      <path d="M10 9v14M22 7v12" stroke="#8a93ab" strokeWidth="1.2" />
      <rect x="8" y="12" width="4" height="7" rx="1" fill="#ff5a7e" />
      <rect x="20" y="10" width="4" height="6" rx="1" fill="#2ee6a8" />
      <path d="M6 24l7-6 5 3 8-9" fill="none" stroke={`url(#${g})`} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
