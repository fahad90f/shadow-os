// SPDX-License-Identifier: GPL-3.0-or-later
//
// Differential driver for the decision core: reads commands on stdin, runs
// them through the C++ core (applications/trading/core) and prints one line
// per command. parity/core_parity.ts runs the same commands through the
// TypeScript port (lib/core) and compares the lines. Numbers are printed as
// the bits of the double (or "nan"), so the comparison is exact.
//
// Build (core_parity.ts does it): from applications/trading,
//   g++ -std=c++17 -O1 -I. core/signal.cpp core/risk.cpp core/paper.cpp
//       <trading-web>/parity/core_driver.cpp -o core_driver
//
// Tokens are separated by single spaces; in a string "_" is the empty string
// and "~" a space.
#include "core/paper.h"
#include "core/risk.h"
#include "core/signal.h"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using namespace Trading;

namespace {

std::string hexOf(double v)
{
    if (std::isnan(v))
        return "nan";
    std::uint64_t u = 0;
    std::memcpy(&u, &v, sizeof u);
    char buffer[32];
    std::snprintf(buffer, sizeof buffer, "%016llx", static_cast<unsigned long long>(u));
    return buffer;
}

struct Tokens
{
    std::vector<std::string> t;
    size_t i = 0;
    const std::string &next() { return t.at(i++); }
    std::string s()
    {
        std::string x = next();
        if (x == "_")
            return {};
        for (char &c : x) {
            if (c == '~')
                c = ' ';
        }
        return x;
    }
    double d() { return std::strtod(next().c_str(), nullptr); }
    long long ll() { return std::strtoll(next().c_str(), nullptr, 10); }
    int n() { return static_cast<int>(ll()); }
    bool b() { return next() == "1"; }
    Action a() { return actionFromName(next()); }
};

struct Line
{
    std::string text;
    explicit Line(const char *kind) : text(kind) {}
    Line &operator<<(const std::string &v) { text += "|" + v; return *this; }
    Line &operator<<(const char *v) { text += "|"; text += v; return *this; }
    Line &operator<<(double v) { return *this << hexOf(v); }
    Line &operator<<(bool v) { return *this << (v ? "1" : "0"); }
    Line &operator<<(int v) { return *this << std::to_string(v); }
    Line &operator<<(long long v) { return *this << std::to_string(v); }
    Line &operator<<(size_t v) { return *this << std::to_string(v); }
};

void position(Line &out, const Position &p)
{
    out << p.id << p.symbol << p.isLong << p.inverse << p.quantity << p.entry << p.stop << p.takeProfit << p.openedAt
        << p.openFee << p.lastPrice << p.confidence << p.lead << p.reasoning << p.interval << p.setup << p.high << p.low
        << p.highAt << p.lowAt;
}

void trade(Line &out, const Trade &t)
{
    out << t.id << t.symbol << t.isLong << t.inverse << t.quantity << t.entry << t.exit << t.stop << t.takeProfit
        << t.openedAt << t.closedAt << t.fees << t.pnl << t.pnlPct << t.reason << t.confidence << t.lead << t.reasoning
        << t.interval << t.setup << t.high << t.low << t.highAt << t.lowAt;
}

Smc::Trend smcTrend(const std::string &name)
{
    if (name == "bullish")
        return Smc::Trend::Bullish;
    if (name == "bearish")
        return Smc::Trend::Bearish;
    return Smc::Trend::Ranging;
}

Indicators::Summary summary(Tokens &in)
{
    Indicators::Summary s;
    s.valid = in.b();
    s.reason = in.s();
    s.price = in.d();
    s.atr14 = in.d();
    s.macdHistogram = in.d();
    s.trend = in.s();
    s.momentum = in.s();
    s.macdState = in.s();
    return s;
}

PaperAccount g_account;
long long g_lastNow = 0;

std::string run(Tokens &in)
{
    const std::string command = in.next();
    if (command == "fmt") {
        const int decimals = in.n();
        const bool plus = in.b();
        const double value = in.d();
        char buffer[512];
        std::snprintf(buffer, sizeof buffer, plus ? "%+.*f" : "%.*f", decimals, value);
        return std::string("F|") + buffer;
    }
    if (command == "eval") {
        Signal s;
        s.action = in.a();
        s.confidence = in.d();
        s.entry = in.d();
        s.stop = in.d();
        s.takeProfit = in.d();
        s.voters = in.n();
        s.agreeing = in.n();
        s.note = in.s();
        AccountView a;
        a.equity = in.d();
        a.available = in.d();
        a.dayStartEquity = in.d();
        a.peakEquity = in.d();
        a.realizedToday = in.d();
        a.openPositions = in.n();
        a.positionOnSymbol = in.b();
        a.lastLossOnSymbolMs = in.ll();
        a.halted = in.b();
        a.inverse = in.b();
        RiskSettings r;
        r.riskPerTradePct = in.d();
        r.maxDailyLossPct = in.d();
        r.maxDrawdownPct = in.d();
        r.minRewardRisk = in.d();
        r.minConfidence = in.d();
        r.minAgreeing = in.n();
        r.maxOpenPositions = in.n();
        r.cooldownMinutes = in.n();
        r.maxLeverage = in.d();
        r.minNotional = in.d();
        r.minStopPct = in.d();
        r.maxStopPct = in.d();
        const long long now = in.ll();
        const RiskDecision d = evaluate(s, a, r, now);
        Line out("R");
        out << d.allowed << d.reason << d.quantity << d.notional << d.riskAmount << d.rewardRisk << d.reducedByBalance
            << drawdownPct(a.equity, a.peakEquity) << dailyLossReached(a, r) << drawdownReached(a, r);
        for (const RiskCheck &c : d.checks)
            out << c.key << c.label << c.pass << c.detail;
        return out.text;
    }
    if (command == "cons") {
        ConsensusInput input;
        input.price = in.d();
        input.atr = in.d();
        input.minRewardRisk = in.d();
        input.minAgreeing = in.n();
        const int n = in.n();
        std::vector<Verdict> verdicts;
        for (int k = 0; k < n; ++k) {
            Verdict v;
            v.source = in.s();
            v.ok = in.b();
            v.action = in.a();
            v.confidence = in.d();
            v.stop = in.d();
            v.takeProfit = in.d();
            v.reasoning = in.s();
            verdicts.push_back(v);
        }
        const Signal s = consensus(verdicts, input);
        Line out("C");
        out << actionName(s.action) << s.confidence << s.entry << s.stop << s.takeProfit << s.rewardRisk << s.voters
            << s.agreeing << s.opposing << s.holding << actionName(s.leaning) << s.lead << s.reasoning << s.note
            << s.verdicts.size();
        return out.text;
    }
    if (command == "rules") {
        const Indicators::Summary ta = summary(in);
        const bool hasHigher = in.b();
        Indicators::Summary higher;
        if (hasHigher)
            higher = summary(in);
        Smc::Analysis smc;
        smc.valid = in.b();
        smc.closedCandles = in.n();
        smc.trend = smcTrend(in.s());
        smc.zone = in.s();
        const int events = in.n();
        for (int k = 0; k < events; ++k) {
            Smc::StructureEvent e;
            e.index = in.n();
            e.bullish = in.b();
            e.changeOfCharacter = in.b();
            smc.events.push_back(e);
        }
        const int sweeps = in.n();
        for (int k = 0; k < sweeps; ++k) {
            Smc::Sweep w;
            w.index = in.n();
            w.bullish = in.b();
            smc.sweeps.push_back(w);
        }
        const double minRewardRisk = in.d();
        const Verdict v = rulesVerdict(ta, hasHigher ? &higher : nullptr, smc, minRewardRisk);
        Line out("V");
        out << v.source << v.ok << v.error << actionName(v.action) << v.confidence << v.stop << v.takeProfit << v.reasoning;
        return out.text;
    }
    if (command == "pnew") {
        PaperSettings p;
        p.startingBalance = in.d();
        p.feePct = in.d();
        p.slippagePct = in.d();
        g_account = PaperAccount(p);
        return "N";
    }
    if (command == "popen") {
        const std::string symbol = in.s();
        const bool isLong = in.b();
        const double quantity = in.d();
        const double price = in.d();
        const double stop = in.d();
        const double target = in.d();
        const long long now = in.ll();
        const double confidence = in.d();
        const std::string lead = in.s();
        const std::string reasoning = in.s();
        const bool inverse = in.b();
        g_lastNow = now;
        const PaperAccount::OpenResult r =
            g_account.open(symbol, isLong, quantity, price, stop, target, now, confidence, lead, reasoning, inverse);
        Line out("O");
        out << r.ok << r.error;
        position(out, r.position);
        return out.text;
    }
    if (command == "pprice") {
        const std::string symbol = in.s();
        const double last = in.d();
        const double high = in.d();
        const double low = in.d();
        const long long now = in.ll();
        g_lastNow = now;
        const std::vector<Trade> closed = g_account.onPrice(symbol, last, high, low, now);
        Line out("P");
        out << closed.size();
        for (const Trade &t : closed)
            trade(out, t);
        return out.text;
    }
    if (command == "pclose") {
        const long long id = in.ll();
        const double price = in.d();
        const long long now = in.ll();
        const std::string reason = in.s();
        g_lastNow = now;
        Trade t;
        const bool ok = g_account.close(id, price, now, reason, &t);
        Line out("X");
        out << ok;
        if (ok)
            trade(out, t);
        return out.text;
    }
    if (command == "pmark") {
        const long long now = in.ll();
        g_lastNow = now;
        g_account.mark(now);
        return "M";
    }
    if (command == "pcosts") {
        const double fee = in.d();
        const double slip = in.d();
        g_account.setCosts(fee, slip);
        return "K";
    }
    if (command == "pdesc") {
        const long long id = in.ll();
        const std::string interval = in.s();
        const std::string setup = in.s();
        Line out("D");
        out << g_account.describe(id, interval, setup);
        return out.text;
    }
    if (command == "presume") {
        // TradingEngine::resumeTrading(): the peak starts again from the equity now.
        PaperAccount::State state = g_account.state();
        state.peakEquity = g_account.equity();
        Line out("S");
        out << g_account.restore(state);
        return out.text;
    }
    if (command == "pdump") {
        Line out("A");
        const PaperAccount::State s = g_account.state();
        out << s.settings.startingBalance << s.settings.feePct << s.settings.slippagePct << s.balance << s.peakEquity
            << s.dayStartEquity << s.day << s.maxDrawdownPct << s.nextId;
        out << g_account.equity() << g_account.available() << g_account.unrealized() << g_account.marginInUse()
            << g_account.realizedOn(PaperAccount::dayNumber(g_lastNow));
        const PaperStats st = g_account.stats();
        out << st.trades << st.wins << st.losses << st.winRatePct << st.totalPnl << st.grossProfit << st.grossLoss
            << st.profitFactor << st.bestTrade << st.worstTrade << st.averageWin << st.averageLoss << st.maxDrawdownPct;
        for (const char *symbol : {"AAA", "BBB", "CCC"}) {
            out << g_account.lastLossOn(symbol) << (g_account.positionOn(symbol) != nullptr);
        }
        out << s.positions.size();
        for (const Position &p : s.positions)
            position(out, p);
        out << s.trades.size();
        for (const Trade &t : s.trades)
            trade(out, t);
        return out.text;
    }
    if (command == "day") {
        Line out("Y");
        out << PaperAccount::dayNumber(in.ll());
        return out.text;
    }
    return "?|" + command;
}

} // namespace

int main()
{
    std::string line;
    std::ios::sync_with_stdio(false);
    while (std::getline(std::cin, line)) {
        Tokens in;
        std::istringstream words(line);
        std::string word;
        while (words >> word)
            in.t.push_back(word);
        if (in.t.empty())
            continue;
        std::cout << run(in) << '\n';
    }
    return 0;
}
