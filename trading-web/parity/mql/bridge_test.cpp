// SPDX-License-Identifier: GPL-3.0-or-later
//
// The bridge EA (public/mt5/ApexForexBridge.mq5) at work in a small MetaTrader
// 5 (bridge_sim.h), as it is on a home computer (home::) and as the website
// makes it for the Windows VPS (vps1::, vps2:: the same EA started again or
// twice). Built and run by run-bridge.ts.
#include "bridge_sim.h"

namespace home {
#include "Bridge.home.gen.h"
}
#undef APX_VERSION
#undef APX_MARGIN_SHARE
namespace vps1 {
#include "Bridge.vps.gen.h"
}
namespace vps2 {
#include "Bridge.vps.gen.h"
}
namespace vps3 {
#include "Bridge.vps.gen.h"
}

static int g_checks = 0, g_failed = 0;
static string g_case;
static void check(bool ok, const string &what) { g_checks++; if (!ok) { g_failed++; std::printf("FAIL  %s: %s\n", g_case.c_str(), what.c_str()); for (size_t i = w.said.size() > 6 ? w.said.size() - 6 : 0; i < w.said.size(); i++) std::printf("        %s\n", w.said[i].c_str()); } }
static void near(double got, double want, const string &what, double by = 1e-7) { check(std::fabs(got - want) <= by, what + ": " + DoubleToString(got, 6) + ", expected " + DoubleToString(want, 6)); }
static bool saidIt(const string &part) { for (const string &s : w.said) if (s.find(part) != string::npos) return true; return false; }

// The EA in use: its timer runs once a second, its tick with every new price.
struct Ea { int (*init)(); void (*deinit)(const int); void (*timer)(); void (*tick)(); void (*fresh)(); };
#define FRESH(ns) [] { ns::g_last = -1; ns::g_lastKey = ""; ns::g_lastError = 0; ns::g_lastCleanup = 0; ns::g_since = 0; ns::g_mapFrom.m_items.clear(); ns::g_mapTo.m_items.clear(); ns::g_cacheSite.m_items.clear(); ns::g_cacheBroker.m_items.clear(); }
#define FRESH_VPS(ns) [] { FRESH(ns)(); ns::g_said.m_items.clear(); ns::g_trading = false; ns::g_heard = -1; ns::g_mine = false; ns::g_reported = 0; ns::g_ready.m_items.clear(); ns::g_chart = ""; ns::g_signedIn = false; ns::g_toldTime = -1; ns::g_toldDeal = 0; ns::g_most = 0; ns::g_dayFloor = 0; ns::g_belowFloor = 0; ns::g_halted = false; }
static Ea HOME{home::OnInit, home::OnDeinit, home::OnTimer, home::OnTick, FRESH(home)};
static Ea VPS1{vps1::OnInit, vps1::OnDeinit, vps1::OnTimer, vps1::OnTick, FRESH_VPS(vps1)};
static Ea VPS2{vps2::OnInit, vps2::OnDeinit, vps2::OnTimer, vps2::OnTick, FRESH_VPS(vps2)};
static Ea VPS3{vps3::OnInit, vps3::OnDeinit, vps3::OnTimer, vps3::OnTick, FRESH_VPS(vps3)};
static std::vector<Ea> g_running;
static Ea *EA = &VPS1;

static std::vector<string> g_alerts; // what the website would send
static long long g_lastId = 0;
static bool g_trading = true, g_agent = true; // the switch on the dashboard; the VPS program at work

// The website, as far as the account's history goes (lib/mt5history.ts): what it has, and what it asks for next.
static bool g_asks = false;
static std::vector<std::vector<string>> g_have;
static string g_newest = "0|0";
static int g_told = 0, g_mostLines = 0;
static size_t g_longest = 0;
static std::vector<string> cut(const string &t, char by) { std::vector<string> out; size_t at = 0; for (;;) { const size_t p = t.find(by, at); out.push_back(t.substr(at, p == string::npos ? p : p - at)); if (p == string::npos) return out; at = p + 1; } }
static std::vector<string> g_total; // the last T line
static void hearHistory()
{
    std::vector<std::vector<string>> came;
    std::vector<string> head;
    const string st = w.files["apex\\status.txt"];
    for (const string &line : cut(st, '\n')) {
        if (line.rfind("T|", 0) == 0) head = cut(line, '|');
        if (line.rfind("D|", 0) == 0) came.push_back(cut(line, '|'));
    }
    if (head.size() < 7 || head[5] + "|" + head[6] != g_newest) return;
    g_total = head;
    g_longest = std::max(g_longest, st.size());
    g_mostLines = std::max(g_mostLines, int(came.size()));
    if (!came.empty()) g_told++;
    for (const auto &d : came) {
        bool had = false;
        for (const auto &h : g_have) had = had || h[1] == d[1];
        if (!had) g_have.push_back(d);
    }
    if (!g_have.empty()) g_newest = g_have.back()[2] + "|" + g_have.back()[1];
}

static string g_limits; // the line M|... of lib/mt5limits.ts
static void put()
{
    if (!g_agent) return;
    const string ms = std::to_string((long long)(w.now * 1000));
    string t = "OK|" + std::to_string(g_lastId) + "|" + ms;
    w.web = t + "\n";
    t += string("|") + (g_trading ? "1" : "0") + "|EURUSD,XAUUSD,NAS100|" + ms + "\n";
    for (const string &a : g_alerts) { t += a + "\n"; w.web += a + "\n"; }
    if (!g_limits.empty()) { t += g_limits + "\n"; w.web += g_limits + "\n"; }
    if (g_asks) { hearHistory(); t += "H|" + g_newest + "\n"; }
    w.files["apex\\alerts.txt"] = t;
}
static void run(int seconds) { for (int i = 0; i < seconds; i++) { put(); for (Ea &e : g_running) e.timer(); w.now += 1; } }
static void begin(const string &name, bool vps = true)
{
    g_case = name;
    w = World();
    g_limits = ""; g_asks = false; g_have.clear(); g_newest = "0|0"; g_told = 0; g_mostLines = 0; g_longest = 0; g_total.clear();
    g_alerts.clear(); g_lastId = 40; g_trading = true; g_agent = true; g_running.clear();
    w.markets["EURUSD"] = {1.10000, 1.10010, 0.00001, 0.00001, 1, 100000, 0.01, 100, 0.01, 5, 0, 4};
    w.markets["GOLD"] = {2000.00, 2000.20, 0.01, 0.01, 1, 100, 0.01, 50, 0.01, 2, 0, 4};
    w.markets["USTEC"] = {20000.0, 20001.0, 0.1, 0.1, 0.1, 1, 0.1, 100, 0.1, 1, 0, 4};
    EA = vps ? &VPS1 : &HOME;
    for (Ea *e : {&HOME, &VPS1, &VPS2, &VPS3}) e->fresh();
    g_running = {*EA};
    EA->init();
}
static void start(const string &name, bool vps = true) { begin(name, vps); run(8); w.said.clear(); }

// The website's alert lines (lib/alerts.ts mt5Text).
static void alert(const string &event, long ref, const string &sym, bool buy, double entry, double sl, double tp, double trail, const string &reason = "", double be = 0, int ago = 0)
{
    char b[400];
    std::snprintf(b, sizeof b, "A|%lld|%lld|%s|%ld|%s|%s|0.50|50000|%.5f|%.5f|%.5f|5m|120|%g|SBT Model 7A|1|0|%s|%g", ++g_lastId, (long long)((w.now - ago) * 1000), event.c_str(), ref, sym.c_str(), buy ? "buy" : "sell", entry, sl, tp, trail, reason.c_str(), be);
    g_alerts.push_back(b);
}
static void price(const string &sym, double bid)
{
    Market &m = w.markets.at(sym);
    const double spread = m.ask - m.bid;
    m.bid = bid; m.ask = bid + spread;
    for (size_t i = 0; i < w.open.size();) {
        const Position p = w.open[i];
        const double at = p.buy ? m.bid : m.ask;
        const bool sl = p.sym == sym && p.sl > 0 && (p.buy ? at <= p.sl : at >= p.sl), tp = p.sym == sym && p.tp > 0 && (p.buy ? at >= p.tp : at <= p.tp);
        if (sl || tp) { w.closed.push_back({p, at, sl ? "sl" : "tp"}); w.open.erase(w.open.begin() + long(i)); } else i++;
    }
    for (Ea &e : g_running) e.tick();
    w.now += 0.2;
}

int main()
{
    for (bool vps : {true, false}) {
        const string v = vps ? "VPS: " : "home: ";
        start(v + "a trade is placed once, sized by the risk", vps);
        alert("open", 12, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
        run(3);
        check(w.open.size() == 1, "one trade is open");
        if (w.open.size() == 1) {
            near(w.open[0].lots, 0.50, "lots (1 % of 10000 over 200 points)"); // 100 / (0.0020 * 100000)
            near(w.open[0].sl, 1.0981, "stop"); near(w.open[0].tp, 1.1061, "target");
            check(w.open[0].comment == "Apex #12 M7A", "its comment: " + w.open[0].comment);
        }
        run(30);
        check(w.requests == 1, "asked for once");

        start(v + "alerts from before the start are not traded", vps);
        check(w.open.empty(), "nothing open");
        alert("open", 13, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1, "", 0, 300);
        run(3);
        check(w.open.empty() && saidIt("not traded late"), "an alert 5 minutes old is left out");

        for (bool buy : {true, false}) {
            const double s = buy ? 1 : -1, entry = buy ? 1.1001 : 1.1000; // bought at the ask, sold at the bid
            auto at = [&](double r) { price("EURUSD", entry + s * r * 0.0020 - (buy ? 0 : 0.0001)); }; // the price that would close it, r R in profit
            start(v + (buy ? "buy" : "sell") + ": break-even, 1:1 lock, trailing", vps);
            w.markets["EURUSD"].stops = 10; // the broker takes no stop within 10 points of the price
            alert("open", 14, "EURUSD", buy, entry, entry - s * 0.0020, entry + s * 0.0060, 1, "", 25);
            run(3);
            check(w.open.size() == 1, "open");
            if (w.open.empty()) continue;
            at(0.70); near(w.open[0].sl, entry - s * 0.0020, "before 25 % of the way (0.75 R) the first stop");
            at(0.76); near(w.open[0].sl, entry, "at 25 % of the way the stop is at the entry");
            at(0.2); near(w.open[0].sl, entry, "it stays there");
            at(1.0); near(w.open[0].sl, entry, "at 1 R the lock is too near the price for the broker");
            check(w.vars.count("APX_V_900001") > 0, "kept by the EA");
            at(1.5); near(w.open[0].sl, entry + s * 0.0020, "at 1.5 R locked at +1 R, at the broker");
            at(2.4); near(w.open[0].sl, entry + s * 0.0028, "at 2.4 R trailing at 1.4 R");
            at(1.9); near(w.open[0].sl, entry + s * 0.0028, "it never goes back");
            at(1.39); check(w.open.empty() && w.closed.size() == 1 && w.closed[0].why == "sl", "the broker closed it at its stop");

            start(v + (buy ? "buy" : "sell") + ": a stop kept by the EA closes the trade", vps);
            w.markets["EURUSD"].stops = 10;
            alert("open", 15, "EURUSD", buy, entry, entry - s * 0.0020, entry + s * 0.0060, 1);
            run(3);
            at(1.0); at(0.98);
            check(w.open.empty() && w.closed.size() == 1 && w.closed[0].why == "ea", "closed at 1 R by the EA");

            start(v + (buy ? "buy" : "sell") + ": stops changed by hand", vps);
            alert("open", 16, "EURUSD", buy, entry, entry - s * 0.0020, entry + s * 0.0060, 1, "", 25);
            run(3);
            at(0.5); alert("stop", 16, "EURUSD", buy, entry, 0, 0, 1, "be"); run(2);
            near(w.open[0].sl, entry, "break-even by hand");
            at(2.0); run(2); near(w.open[0].sl, entry, "it stays where it was put");
            alert("stop", 16, "EURUSD", buy, entry, 0, 0, 0.5, "trail"); run(2);
            near(w.open[0].sl, entry + s * 0.0030, "trailing 0.5 R behind");
            at(2.2); near(w.open[0].sl, entry + s * 0.0034, "it follows");
            alert("stop", 16, "EURUSD", buy, entry, 0, 0, 1, "sl"); run(2);
            near(w.open[0].sl, entry - s * 0.0020, "back to the first stop");
            alert("stop", 16, "EURUSD", buy, entry, 0, 0, 1, "auto", 25); run(2);
            near(w.open[0].sl, entry + s * 0.0024, "the website's rule again");
        }

        start(v + "closed with the website, again when the broker refuses", vps);
        alert("open", 17, "XAUUSD", true, 2000.2, 1990.2, 2030.2, 1);
        run(3);
        check(w.open.size() == 1 && w.open[0].sym == "GOLD", "gold is GOLD here");
        near(w.open.empty() ? 0 : w.open[0].lots, 0.10, "gold: 1 % of 10000 over 10 dollars");
        w.answers = {TRADE_RETCODE_MARKET_CLOSED, TRADE_RETCODE_REQUOTE};
        alert("close", 17, "XAUUSD", true, 2000.2, 0, 0, 1, "manual");
        run(3);
        check(w.open.size() == 1, "refused");
        run(15);
        check(w.open.empty() && w.closed.size() == 1, "closed a little later");

        start(v + "no answer is not a no", vps);
        w.answers = {TRADE_RETCODE_TIMEOUT}; w.placesAnyway = true;
        alert("open", 18, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
        run(5);
        check(w.open.size() == 1 && w.requests == 1, "the trade the broker placed without an answer is found, not placed again");
        w.placesAnyway = false; w.answers.clear();
        price("EURUSD", 1.1031); near(w.open[0].sl, 1.1021, "and it is looked after");

        start(v + "a requote is tried again, a refusal is not", vps);
        w.answers = {TRADE_RETCODE_REQUOTE};
        alert("open", 19, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
        run(3);
        check(w.open.size() == 1 && w.requests == 2, "placed at the second try");
        w.answers = {TRADE_RETCODE_REJECT};
        alert("open", 20, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
        run(5);
        check(w.open.size() == 1 && w.requests == 3, "a refused one is not tried again");

        start(v + "the broker is away: alerts wait", vps);
        w.connected = false;
        alert("open", 21, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
        run(20);
        check(w.requests == 0, "nothing is asked for");
        w.connected = true;
        run(8);
        check(w.open.size() == 1, "taken when it is back");
        w.connected = false;
        alert("open", 22, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
        run(130);
        w.connected = true;
        run(8);
        check(w.open.size() == 1 && saidIt("not traded late"), "not when it is back after 2 minutes");

        start(v + "names and sizes at the broker", vps);
        w.markets["US300"] = w.markets["USTEC"];
        w.markets["US30.x"] = w.markets["USTEC"];
        w.markets["GBPUSDm"] = w.markets["EURUSD"];
        w.markets["GBPUSDT"] = w.markets["EURUSD"];
        alert("open", 23, "US30", true, 20001, 19901, 20301, 1);
        alert("open", 24, "GBPUSD", true, 1.1001, 1.0981, 1.1061, 1);
        alert("open", 25, "NAS100", false, 20000, 20100, 19700, 1);
        alert("open", 26, "USDJPY", true, 150, 149, 153, 1);
        run(4);
        check(w.open.size() == 3, "three of the four markets are here");
        if (w.open.size() == 3) check(w.open[0].sym == "US30.x" && w.open[1].sym == "GBPUSDm" && w.open[2].sym == "USTEC", w.open[0].sym + " " + w.open[1].sym + " " + w.open[2].sym);
        check(saidIt("USDJPY is not on this broker"), "the fourth is said");
        w.equity = 5;
        alert("open", 27, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
        run(3);
        check(w.open.size() == 3 && saidIt("less than the broker's smallest lot loses"), "too small an account does not take more than its risk");
    }

    start("home: a fixed amount at risk", false);
    home::SizeBy = home::APX_LOTS_MONEY;
    home::RiskMoney = 50;
    alert("open", 12, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(3);
    check(w.open.size() == 1, "one trade is open");
    if (w.open.size() == 1) near(w.open[0].lots, 0.25, "lots (50 over 200 points)");
    w.equity = 200; // 10 % of it is 20
    alert("open", 13, "GBPUSD", true, 1.1001, 1.0981, 1.1061, 1);
    w.markets["GBPUSD"] = w.markets["EURUSD"];
    run(3);
    check(w.open.size() == 2, "a second one");
    if (w.open.size() == 2) near(w.open[1].lots, 0.10, "lots (never more than 10 % of the equity)");
    home::SizeBy = home::APX_LOTS_RISK;
    home::RiskMoney = 10;

    start("VPS: new trades off");
    g_trading = false;
    alert("open", 30, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(3);
    check(w.open.empty() && saidIt("switched off"), "not placed");
    g_trading = true;
    run(5);
    check(w.open.empty(), "nor when it is switched on again");
    alert("open", 31, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(3);
    check(w.open.size() == 1, "the next one is");
    g_trading = false;
    price("EURUSD", 1.1031);
    near(w.open[0].sl, 1.1021, "off again: the open trade is still looked after");
    alert("close", 31, "EURUSD", true, 1.1001, 0, 0, 1, "manual");
    run(3);
    check(w.open.empty(), "and closed with the website");

    start("VPS: the account's own limits");
    g_limits = "M|2|9700.00|9000.00|0";
    alert("open", 50, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(3);
    check(w.open.size() == 1, "within them a trade is placed");
    alert("open", 51, "XAUUSD", true, 2000.2, 1990.2, 2030.2, 1);
    alert("open", 52, "NAS100", false, 20000, 20100, 19700, 1);
    run(3);
    check(w.open.size() == 2 && w.requests == 2 && saidIt("2 trades are open on this account and 2 are allowed"), "of two at once only the one there is room for");
    price("EURUSD", 1.1021);
    near(w.open[0].sl, 1.1021, "the open ones are looked after");
    alert("close", 50, "EURUSD", true, 1.1001, 0, 0, 1, "manual");
    alert("open", 53, "NAS100", false, 20000, 20100, 19700, 1);
    run(3);
    check(w.open.size() == 2 && w.open[1].sym == "USTEC" && w.requests == 3, "a trade that closes makes room at once");
    g_limits = "M|9|9700.00|9000.00|0";
    w.equity = 9700; // before the website knows of it
    alert("open", 54, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(3);
    check(w.open.size() == 2 && saidIt("reached its daily loss limit"), "none at the daily loss limit");
    w.equity = 9700.01;
    alert("open", 55, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(3);
    check(w.open.size() == 3, "one a cent above it");
    w.equity = 8999;
    g_limits = "M|9|0.00|9000.00|0";
    alert("open", 56, "EURUSD", false, 1.1000, 1.1020, 1.0940, 1);
    run(3);
    check(w.open.size() == 3 && saidIt("past its drawdown limit"), "none past the drawdown limit");
    w.said.clear();
    w.equity = 10000;
    g_limits = "M|9|0.00|9000.00|1";
    alert("open", 57, "EURUSD", false, 1.1000, 1.1020, 1.0940, 1);
    run(3);
    check(w.open.size() == 3 && saidIt("past its drawdown limit"), "nor until it is resumed");
    alert("close", 55, "EURUSD", true, 1.1001, 0, 0, 1, "manual");
    run(3);
    check(w.open.size() == 2, "closing goes on all the while");
    g_limits = "M|9|0.00|9000.00|0";
    alert("open", 58, "EURUSD", false, 1.1000, 1.1020, 1.0940, 1);
    run(3);
    check(w.open.size() == 3, "then again");
    g_limits = "M|4|0.00|0.00|0";
    w.lateMs = 300;
    alert("open", 60, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    alert("open", 61, "XAUUSD", true, 2000.2, 1990.2, 2030.2, 1);
    run(3);
    check(w.open.size() == 4, "two in one second, room for one: the terminal lists the first a moment late and it counts all the same");

    begin("home: a line for the VPS means nothing to it", false);
    g_limits = "M|1|999999.00|999999.00|1";
    run(8);
    alert("open", 59, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(3);
    check(w.open.size() == 1, "placed as ever");

    start("VPS: another account is signed in");
    w.login = 777;
    alert("open", 32, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(5);
    check(w.requests == 0, "nothing is placed on it");
    check(w.files["apex\\status.txt"].find("|login|") != string::npos, "and it is reported");
    w.login = 5012345;
    run(3);
    check(w.open.size() == 1, "the right one takes it");

    start("VPS: the EA on two charts");
    VPS2.init();
    g_running = {VPS1, VPS2};
    alert("open", 33, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(5);
    check(w.requests == 1, "only one of them trades");
    g_running = {VPS2}; // the first chart is gone, without a word
    run(20);
    alert("open", 34, "EURUSD", false, 1.1000, 1.1020, 1.0940, 1);
    run(20);
    check(w.requests == 2 && w.open.size() == 2, "the other takes over within half a minute");

    start("VPS: the terminal is started again");
    alert("open", 35, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1, "", 25);
    alert("open", 36, "EURUSD", false, 1.1000, 1.1020, 1.0940, 1);
    run(3);
    price("EURUSD", 1.1017);
    near(w.open[0].sl, 1.1001, "the first is at break-even");
    w.files["apex\\stop.txt"] = "";
    run(1);
    check(w.shut, "the VPS closes the terminal");
    VPS1.deinit(0);
    g_running.clear();
    alert("close", 36, "EURUSD", false, 1.1000, 0, 0, 1, "manual");
    run(30);
    w.connected = false; w.synced = false;
    VPS3.init();
    g_running = {VPS3};
    run(6);
    w.connected = true;     // signed in, its open trades come 2 s later
    run(2);
    w.synced = true;
    run(10);
    check(w.open.size() == 1 && w.closed.size() == 1 && w.closed[0].p.comment == "Apex #36 M7A", "the one closed on the website meanwhile is closed");
    run(700);
    check(w.requests == 2, "nothing is placed twice");
    price("EURUSD", 1.1031);
    near(w.open.empty() ? 0 : w.open[0].sl, 1.1021, "the first stop of the other is still known: locked at 1 R");

    start("VPS: a new VPS takes over the open trades");
    alert("open", 37, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1, "", 25);
    run(3);
    w.vars.clear(); // nothing is known on the new one
    VPS2.init();
    g_running = {VPS2};
    g_alerts.clear();
    run(8);
    alert("stop", 37, "EURUSD", true, 1.1001, 0, 0, 1, "auto", 25);
    run(2);
    price("EURUSD", 1.1017);
    near(w.open[0].sl, 1.1001, "it goes on with the website's rule");
    alert("close", 37, "EURUSD", true, 1.1001, 0, 0, 1, "manual");
    run(3);
    check(w.open.empty(), "and closes with the website");

    start("VPS: what it reports");
    w.open.push_back({880001, 0, "EURUSD", false, 0.5, 1.1001, 1.1021, 0, "my own | trade", 1766000000000LL}); // placed by hand, before the bot's
    w.open.push_back({880002, 77, "GOLD", true, 0.2, 1990, 0, 0, "", 1766000000000LL});                        // by another program, without a stop
    alert("open", 38, "XAUUSD", true, 2000.2, 1990.2, 2030.2, 1);
    run(5);
    const string st = w.files["apex\\status.txt"];
    std::printf("STATUS\n%sEND\n", st.c_str());
    check(st.find("|Test / Broker|demo|USD|10000.00|") != string::npos, "the figures");
    check(st.find("|38|GOLD|buy|0.10|2000.20|1990.20|2030.20|2000.00|") != string::npos, "the open trade");
    const size_t own = st.find("|38|GOLD|"), hand = st.find("P|880001|0|EURUSD|sell|0.50|1.10010|1.10210|0.00000|"), other = st.find("P|880002|0|GOLD|buy|0.20|1990.00|0.00|0.00|");
    check(own != string::npos && hand != string::npos && other != string::npos && own < hand && hand < other, "every open trade of the account, its own first");
    const auto end = [&](size_t at) { const auto f = cut(st.substr(at, st.find('\n', at) - at), '|'); return f[f.size() - 2] + "|" + f[f.size() - 1]; };
    check(end(own - 8) == "1|-100.00" && end(hand) == "0|-100.00" && end(other) == "0|", "whose each is, and what it makes at its stop");
    w.open.erase(w.open.begin(), w.open.begin() + 2);
    g_agent = false;
    alert("open", 39, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(60);
    check(w.requests == 1, "nothing new while the VPS program is away");
    price("GOLD", 2015.20);
    near(w.open[0].sl, 2010.20, "but the stop is moved all the same");

    // The account's own history: a deposit, then trades of two deals each (the broker's clock is two hours ahead).
    const auto trades = [](int from, int to) {
        for (int i = from; i < to; i++) {
            const long long at = 1766000000000LL + i * 60000LL;
            const ulong t = ulong(700000 + i * 2);
            w.deals.push_back({t, at, i % 2, 0, (long long)t, "GOLD", 0.1, 2000.25, 0, -0.35, 0, 0, 1990.25, 2030.25, i % 5 ? 3 : 0, i % 5 ? 26121400 : 0, i % 5 ? "Apex #" + std::to_string(i) + " M7A" : ""});
            w.deals.push_back({t + 1, at + 30000, 1 - i % 2, 1, (long long)t, "GOLD", 0.1, 2030.25, 300.5, -0.35, -1.2, 0, 1990.25, 2030.25, 5, i % 5 ? 26121400 : 0, "[tp 2030.25]"});
        }
    };
    const auto whole = [] { if (g_have.size() != w.deals.size()) return false; for (size_t i = 0; i < g_have.size(); i++) if (g_have[i][1] != std::to_string(w.deals[i].ticket)) return false; return true; };
    begin("VPS: the account's history");
    w.deals.push_back({699999, 1765990000000LL, 2, 0, 0, "", 0, 0, 10000, 0, 0, 0, 0, 0, 0, 0, "Deposit | bank"});
    trades(0, 3);
    run(40);
    check(w.files["apex\\status.txt"].find("\nT|") == string::npos && w.files["apex\\status.txt"].find("\nD|") == string::npos, "nothing of it before the website asks");
    g_asks = true;
    run(10);
    check(whole() && g_told == 1, "all of it, told once: " + std::to_string(g_have.size()));
    check(g_total.size() == 7 && g_total[1] == "7" && g_total[2] == "0" && g_total[3] == "7200" && g_total[4] == "0", "how much, and the broker's clock");
    {
        const string text = "S|r|1|1|5012345|x|x|demo|USD|1|1|1||1|1|1|1|x\n" + [] { string t; for (const auto &d : g_have) { for (size_t i = 0; i < d.size(); i++) t += (i ? "|" : "") + d[i]; t += "\n"; } return t; }();
        std::printf("HISTORY\n%sEND\n", text.c_str());
    }
    trades(3, 4);
    w.deals.push_back({w.deals.back().ticket + 1, w.deals.back().ms, 0, 1, 1, "GOLD", 0.1, 2030.25, 0, 0, 0, 0, 0, 0, 0, 0, ""}); // at the same moment
    run(6);
    check(whole() && g_told == 2, "new deals follow, each once: " + std::to_string(g_have.size()));
    run(60);
    check(g_told == 2, "and nothing is told again");
    alert("open", 41, "EURUSD", true, 1.1001, 1.0981, 1.1061, 1);
    run(3);
    check(w.open.size() == 1, "alerts are traded beside it");
    w.allowed = false;
    w.said.clear();
    g_alerts.clear();
    run(120);
    check(!saidIt("new alerts wait"), "the website's question is not taken for an alert");

    begin("VPS: a long history comes in parts, the oldest first");
    g_asks = true;
    trades(0, 412);
    run(30);
    const size_t early = g_have.size();
    run(60);
    check(early < w.deals.size() && whole(), "all of it in the end: " + std::to_string(g_have.size()));
    check(g_mostLines == 100, "a hundred at a time: " + std::to_string(g_mostLines));
    check(g_longest < 30000, "no more than the website reads: " + std::to_string(g_longest));

    begin("VPS: a terminal that has not loaded its history yet");
    g_asks = true;
    trades(0, 20);
    w.history = 0;
    run(15);
    check(g_total.empty(), "says nothing of it for the first seconds");
    w.history = -1;
    run(20);
    check(whole(), "then all of it");
    w.connected = false;
    w.files["apex\\status.txt"] = "";
    run(5);
    check(w.files["apex\\status.txt"].find("\nT|") == string::npos, "nothing without the broker");

    begin("VPS: more than is kept");
    g_asks = true;
    trades(0, 5030);
    run(520);
    check(g_have.size() == 10000 && g_have.front()[1] == std::to_string(w.deals[60].ticket) && g_total[1] == "10000" && g_total[4] == "60", "the newest ten thousand deals: " + std::to_string(g_have.size()));

    // A long random walk: a stop never goes back, a trade never loses more than its risk, one request an alert.
    unsigned x = 12345;
    auto rnd = [&] { x = x * 1664525u + 1013904223u; return double(x >> 8) / double(1 << 24); };
    start("VPS: a random walk");
    double p = 1.1, worst = 0;
    int opened = 0;
    std::map<ulong, double> stops;
    for (int i = 0; i < 40000; i++) {
        if (i % 400 == 0) {
            const bool buy = rnd() > 0.5;
            const double e = buy ? w.markets["EURUSD"].ask : w.markets["EURUSD"].bid, r = 0.0008 + rnd() * 0.003, s = buy ? 1 : -1;
            alert("open", 1000 + opened++, "EURUSD", buy, e, e - s * r, e + s * r * 3, 1, "", 50);
            run(2);
        }
        p += (rnd() - 0.5) * 0.0003;
        price("EURUSD", std::round(p * 1e5) / 1e5);
        for (const Position &o : w.open) {
            if (stops.count(o.ticket)) check(o.buy ? o.sl >= stops[o.ticket] - 1e-9 : o.sl <= stops[o.ticket] + 1e-9, "a stop went back");
            stops[o.ticket] = o.sl;
        }
    }
    for (const Closed &c : w.closed) worst = std::fmin(worst, (c.p.buy ? c.price - c.p.open : c.p.open - c.price) * 100000 * c.p.lots);
    check(w.requests == opened, "one request an alert");
    check(worst > -120, "the worst loss is the risk (100) and one jump of the price (at most 0.00015 on 1.25 lots): " + DoubleToString(worst, 2));

    std::printf("%s: %d checks, %d failed\n", g_failed ? "FAIL" : "PASS", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
