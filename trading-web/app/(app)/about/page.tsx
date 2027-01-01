// SPDX-License-Identifier: GPL-3.0-or-later
import { BASE_PATH } from "@/lib/base";
import { SITE_NAME } from "@/lib/brand";

export default function AboutPage() {
  return (
    <>
      <div className="page" style={{ maxWidth: 860 }}>
        <section className="card col" style={{ gap: 12, lineHeight: 1.6 }}>
          <h2 style={{ fontSize: 18 }}>{SITE_NAME}</h2>
          <p className="dim">
            The trading assistant of Shadow OS as a website. The trader&apos;s own strategy, ATM Models 1–5, 7A, 7B, 8A, 8B, 9 and 10
            (each model by its own rules; a shared structure validation can be switched on), reads live forex prices and trades a paper account by its rules alone. The same strategy
            code as the desktop application, ported line for line and checked against it on the same candles.
          </p>
          <ul className="dim" style={{ margin: 0, paddingLeft: 20 }}>
            <li>Every market in the watchlist is scanned on the chart&apos;s interval; an entry on any of them is traded without its chart being open.</li>
            <li>A setup of Models 2, 3, 4 or 5 that is invalidated hands its structure to ATM Model 1 (the Level 2 zone) when Model 1&apos;s own rules allow it; Models 7A, 7B, 8A, 8B, 9 and 10 are closed when invalidated and wait for the market to make a new structure.</li>
            <li>No AI looks at a setup before it trades. The AI team (NVIDIA&apos;s hosted models) reviews a setup only when you ask, and its view is shown only.</li>
            <li>No trade opens on the candle that tests the zone. The bot waits for it to close: when it has not closed through the zone, the trade opens at the next candle&apos;s open; when it has, the setup ends without a trade. Models 9 and 10 wait for a candle to close back in their area. An option in Settings enters on the first touch instead.</li>
            <li>A buy&apos;s stop loss goes a few points below the nearest structure under its zone (an order block, demand, fair value gap or swing low), a sell&apos;s a few points above the nearest one over it; the take profit is Level 3 (fixed pips are an option).</li>
            <li>No history: older candles are read only to find the present structure; only trades made on live prices are kept and shown.</li>
            <li>The bot runs while the site is open (every few seconds) or when an outside scheduler calls {BASE_PATH}/api/tick; see the README.</li>
          </ul>
          <h3 style={{ fontSize: 15 }}>Honest limits</h3>
          <p className="dim">
            The bot trades a paper account. Real orders go only to a broker account you connect yourself (the MT5 bridge on the Alerts page, or cTrader on the Broker page). Past results, of the strategy or of the paper account, do not predict future
            ones, and nothing here is financial advice. Language models describe the snapshot they are given; agreement between models is not
            evidence that a trade will win.
          </p>
          <h3 style={{ fontSize: 15 }}>Credits</h3>
          <p className="dim small">
            Charts: TradingView Lightweight Charts (Apache-2.0), with TradingView&apos;s attribution; the TradingView tab embeds TradingView&apos;s
            widget. Prices: Capital.com or OANDA (with your own account), Kraken&apos;s public market data, or made-up demo prices. Database: one JSON document (a file on
            your computer; on Vercel, kept in the project&apos;s Vercel Blob storage). Licence: GPL-3.0-or-later, as Shadow OS.
          </p>
        </section>
      </div>
    </>
  );
}
