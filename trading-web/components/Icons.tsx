// SPDX-License-Identifier: GPL-3.0-or-later
// The site's own line icons (drawn for it; 24 x 24, stroke = currentColor).
import type { SVGProps } from "react";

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
export const IconBroker = (p: P) => (<svg {...base} {...p}><path d="M9 15l6-6" /><path d="M10.5 6.5l1.8-1.8a4 4 0 0 1 5.7 5.7l-1.8 1.8" /><path d="M13.5 17.5l-1.8 1.8a4 4 0 0 1-5.7-5.7l1.8-1.8" /></svg>);
export const IconAbout = (p: P) => (<svg {...base} {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8v.2" /></svg>);
export const IconGrid = (p: P) => (<svg {...base} {...p}><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></svg>);
export const IconUsers = (p: P) => (<svg {...base} {...p}><circle cx="9" cy="8.5" r="3.5" /><path d="M2.8 19.5c.6-3.4 3-5.2 6.2-5.2s5.6 1.8 6.2 5.2" /><path d="M15.5 5.3a3.5 3.5 0 0 1 0 6.4M17.8 14.6c1.9.7 3.1 2.3 3.5 4.9" /></svg>);
export const IconServer = (p: P) => (<svg {...base} {...p}><rect x="4" y="4.5" width="16" height="6.5" rx="1.8" /><rect x="4" y="13" width="16" height="6.5" rx="1.8" /><path d="M7.5 7.8v.1M7.5 16.3v.1M11 7.8h5.5M11 16.3h5.5" /></svg>);
export const IconPulse = (p: P) => (<svg {...base} {...p}><rect x="3.5" y="4.5" width="17" height="12" rx="1.8" /><path d="M9 20h6M12 16.5V20" /><path d="M6.5 10.8h2.7l1.6-3 2.4 5.4 1.5-2.4h2.8" /></svg>);
export const IconExit = (p: P) => (<svg {...base} {...p}><path d="M14 4.5H6.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1H14" /><path d="M10.5 12h10M17 8.5l3.5 3.5-3.5 3.5" /></svg>);
export const IconClose = (p: P) => (<svg {...base} {...p}><path d="M6 6l12 12M18 6L6 18" /></svg>);
export const IconMore = (p: P) => (<svg {...base} {...p}><path d="M6 12v.1M12 12v.1M18 12v.1" strokeWidth={2.8} /></svg>);
