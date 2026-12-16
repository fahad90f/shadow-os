// SPDX-License-Identifier: GPL-3.0-or-later
//
// The MQL5 engine's free functions against the C++ ones, in one program:
// applications/trading/core/sbt.cpp (namespace Trading::Sbt) and the MQL5
// port (mt5/ApexForexBot/Sbt.mqh through mql2cpp.ts: the Sbt* functions).
// Every name and label, and random setups for the ones that read a setup
// (level3Target, plannedStop, zoneName, afterInvalidation). Prints one JSON
// line: {"checks": N, "mismatches": M, "first": [...]}.
//
// Built and run by run-parity-mql.ts.
#include "sbt.h"

#include "mql_prelude.h"

#include "Sbt.gen.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <random>
#include <string>
#include <vector>

namespace Ref = Trading::Sbt;

namespace {

long long checks = 0, mismatches = 0;
std::vector<std::string> first;

void miss(const std::string &what)
{
    ++mismatches;
    if (first.size() < 5)
        first.push_back(what);
}

void same(const std::string &what, const std::string &a, const std::string &b)
{
    ++checks;
    if (a != b)
        miss(what + ": C++ \"" + a + "\" vs MQL5 \"" + b + "\"");
}

void sameInt(const std::string &what, long long a, long long b)
{
    ++checks;
    if (a != b)
        miss(what + ": C++ " + std::to_string(a) + " vs MQL5 " + std::to_string(b));
}

// Bit for bit (NaN equals NaN).
void same(const std::string &what, double a, double b)
{
    ++checks;
    if (std::memcmp(&a, &b, sizeof a) != 0 && !(std::isnan(a) && std::isnan(b))) {
        char text[120];
        std::snprintf(text, sizeof text, ": C++ %.17g vs MQL5 %.17g", a, b);
        miss(what + text);
    }
}

const Ref::Status STATUSES[] = {Ref::Status::Armed, Ref::Status::Triggered, Ref::Status::Entered, Ref::Status::Target,
                                Ref::Status::Stopped, Ref::Status::Invalidated, Ref::Status::Skipped, Ref::Status::Expired};
const ENUM_SBT_STATUS MQL_STATUSES[] = {SBT_ARMED, SBT_TRIGGERED, SBT_ENTERED, SBT_TARGET,
                                        SBT_STOPPED, SBT_INVALIDATED, SBT_SKIPPED, SBT_EXPIRED};

} // namespace

int main()
{
    // Names.
    same("directionName(bullish)", Ref::directionName(Ref::Direction::Bullish), SbtDirectionName(SBT_BULLISH));
    same("directionName(bearish)", Ref::directionName(Ref::Direction::Bearish), SbtDirectionName(SBT_BEARISH));
    for (int i = 0; i < 8; ++i) {
        const std::string at = "status " + std::to_string(i);
        same("statusName " + at, Ref::statusName(STATUSES[i]), SbtStatusName(MQL_STATUSES[i]));
        sameInt("finished " + at, Ref::finished(STATUSES[i]), SbtFinished(MQL_STATUSES[i]));
        sameInt("wasEntered " + at, Ref::wasEntered(STATUSES[i]), SbtWasEntered(MQL_STATUSES[i]));
    }
    const Ref::PdKind kinds[] = {Ref::PdKind::FairValueGap, Ref::PdKind::OrderBlock, Ref::PdKind::Zone};
    const ENUM_SBT_PD mqlKinds[] = {SBT_PD_GAP, SBT_PD_OB, SBT_PD_ZONE};
    for (int k = 0; k < 3; ++k) {
        for (bool bull : {true, false})
            same("pdName " + std::to_string(k), Ref::pdName(kinds[k], bull), SbtPdName(mqlKinds[k], bull));
    }
    // Models and labels.
    std::vector<std::string> labels = {"", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "7A", "7B",
                                       "8A", "8B", "7a", "8b", "71", "72", "81", "82", "A", " 1", "1 ", "-1", "100"};
    for (int m = -30; m <= 140; ++m) {
        same("modelLabel " + std::to_string(m), Ref::modelLabel(m), SbtModelLabel(m));
        sameInt("modelPlace " + std::to_string(m), Ref::modelPlace(m), SbtModelPlace(m));
        labels.push_back(Ref::modelLabel(m));
    }
    for (const std::string &l : labels)
        sameInt("modelOfLabel \"" + l + "\"", Ref::modelOfLabel(l), SbtModelOfLabel(l));

    // Random setups, on a small grid of prices (ties, zeros, negatives).
    std::mt19937 rng(20261215);
    const auto pick = [&](const auto &list) { return list[rng() % list.size()]; };
    const std::vector<int> models = {-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 71, 72, 73, 81, 82, 83, 99};
    const std::vector<int> others = {0, 0, 0, 1, 2, 3, 4, 5, 71, 72, 81, 82, 9, 10, 6};
    const std::vector<double> prices = {-2, -1, -0.0, 0, 0.25, 0.5, 1, 1.5, 2, 3, 1e-300, 2.5e7};
    const std::vector<double> buffers = {0, 0.25, -0.5, 1.75, 1e-9};
    const std::vector<std::string> notes = {
        "", "a newer break of structure replaced its structure", "a newer break of structure", "a newer break",
        "x a newer break of structure", "WAIT: no valid impulse-correction at Level 2 (none of the three patterns)",
        "SBT Model 4 traded the structure first", "A newer break of structure"};
    for (int i = 0; i < 300000; ++i) {
        Ref::Setup a;
        SbtSetup b;
        a.model = b.model = pick(models);
        const bool bull = rng() % 2 == 0;
        a.direction = bull ? Ref::Direction::Bullish : Ref::Direction::Bearish;
        b.direction = bull ? SBT_BULLISH : SBT_BEARISH;
        a.zoneTop = b.zoneTop = pick(prices);
        a.zoneBottom = b.zoneBottom = pick(prices);
        a.previousTop = b.previousTop = pick(prices);
        a.previousBottom = b.previousBottom = pick(prices);
        a.demandLow = b.demandLow = pick(prices);
        a.demandHigh = b.demandHigh = pick(prices);
        a.gapTop = b.gapTop = pick(prices);
        a.gapBottom = b.gapBottom = pick(prices);
        a.level2.price = b.level2.price = pick(prices);
        a.level3.price = b.level3.price = pick(prices);
        a.level3Body = b.level3Body = pick(prices);
        a.standby = b.standby = rng() % 2 == 0;
        a.leftFor = b.leftFor = pick(others);
        a.handedTo = b.handedTo = pick(others);
        a.note = b.note = pick(notes);
        const double buffer = pick(buffers);
        const std::string at = "setup " + std::to_string(i);
        same("plannedStop " + at, Ref::plannedStop(a, buffer), SbtPlannedStop(b, buffer, false));
        same("plannedStop (default farEdge) " + at, Ref::plannedStop(a, buffer), SbtPlannedStop(b, buffer));
        same("level3Target " + at, Ref::level3Target(a), SbtLevel3Target(b));
        same("zoneName " + at, Ref::zoneName(a), SbtZoneName(b));
        same("afterInvalidation " + at, Ref::afterInvalidation(a), SbtAfterInvalidation(b));
    }

    std::string out = "{\"checks\":" + std::to_string(checks) + ",\"mismatches\":" + std::to_string(mismatches) + ",\"first\":[";
    for (size_t i = 0; i < first.size(); ++i) {
        if (i)
            out += ',';
        out += '"';
        for (char ch : first[i])
            out += ch == '"' || ch == '\\' ? std::string("\\") + ch : std::string(1, ch);
        out += '"';
    }
    out += "]}\n";
    std::fputs(out.c_str(), stdout);
    return 0;
}
