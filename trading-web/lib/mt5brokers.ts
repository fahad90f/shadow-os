// SPDX-License-Identifier: GPL-3.0-or-later
// Brokers whose MetaTrader 5 is known here: on the admin dashboard they are chosen from a list.
//
// The plain MT5 knows only MetaQuotes' own servers: with any other name it does not even try to
// sign in, and says nothing. The broker's own MT5 knows its servers. Links and server names are
// from the brokers' own websites (ic.com's web terminal, blackbull.com/en/platforms/metatrader-5,
// ftmo.com/en/trading-platforms: its link there is on download.terminal.free, the same path here).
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
    id: "ftmo", name: "FTMO", server: /^FTMO-/i,
    link: "https://download.mql5.com/cdn/web/ftmo.global.markets/mt5/ftmo5setup.exe",
    servers: ["FTMO-Demo", "FTMO-Demo2", "FTMO-Server", "FTMO-Server2", "FTMO-Server3", "FTMO-Server4", "FTMO-Server5"],
  },
];

export const brokerById = (id: string): Mt5Broker | undefined => BROKERS.find((b) => b.id === id);
export const brokerOfServer = (server: string): Mt5Broker | undefined => BROKERS.find((b) => b.server.test(server.trim()));
export const brokerOfLink = (link: string): Mt5Broker | undefined => BROKERS.find((b) => b.link === link.trim());
