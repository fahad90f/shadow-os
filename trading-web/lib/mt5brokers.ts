// SPDX-License-Identifier: GPL-3.0-or-later
// Brokers whose MetaTrader 5 is known here: on the admin dashboard they are chosen from a list.
//
// The plain MT5 knows only MetaQuotes' own servers: with any other name it does not even try to
// sign in, and says nothing. The broker's own MT5 knows its servers. Links and server names are
// from the brokers' own websites (ic.com's web terminal, blackbull.com/en/platforms/metatrader-5,
// fxpro.com/trading-platforms/metatrader5: the servers; its own download link is elsewhere, this
// is the same program at MetaQuotes, "FxPro Markets MT5").
// The page reads this file too: nothing secret here.

export type Mt5Broker = { id: string; name: string; server: RegExp; link: string; servers: string[] };

export const BROKERS: Mt5Broker[] = [
  {
    id: "icmarkets", name: "IC Markets", server: /^ICMarketsSC-/i,
    link: "https://download.mql5.com/cdn/web/18040/mt5/icmarketssc5setup.exe",
    servers: ["ICMarketsSC-Demo", "ICMarketsSC-Demo03", "ICMarketsSC-MT5", "ICMarketsSC-MT5-2", "ICMarketsSC-MT5-3", "ICMarketsSC-MT5-4", "ICMarketsSC-MT5-6", "ICMarketsSC-MT5-8"],
  },
  {
    id: "blackbull", name: "BlackBull Markets", server: /^BlackBullMarkets-/i,
    link: "https://download.mql5.com/cdn/web/black.bull.group/mt5/blackbullmarkets5setup.exe",
    servers: ["BlackBullMarkets-Demo", "BlackBullMarkets-FPDemo", "BlackBullMarkets-Live"],
  },
  {
    id: "fxpro", name: "FxPro", server: /^FxPro-MT5/i,
    link: "https://download.mql5.com/cdn/web/fxpro.markets.ltd/mt5/fxpro5setup.exe",
    servers: ["FxPro-MT5 Demo", "FxPro-MT5", "FxPro-MT5 Live02", "FxPro-MT5 Live03"],
  },
];

export const brokerById = (id: string): Mt5Broker | undefined => BROKERS.find((b) => b.id === id);
export const brokerOfServer = (server: string): Mt5Broker | undefined => BROKERS.find((b) => b.server.test(server.trim()));
export const brokerOfLink = (link: string): Mt5Broker | undefined => BROKERS.find((b) => b.link === link.trim());
