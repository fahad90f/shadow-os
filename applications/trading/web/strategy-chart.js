// SPDX-License-Identifier: GPL-3.0-or-later
//
// The strategy chart: TradingView's Lightweight Charts library (shipped with
// the application, web/lightweight-charts.standalone.production.js) drawing
// the candles the strategy reads, the SBT setup in play, and the past trades:
// where each one entered (BUY 1, SELL 7A …). No take profit or stop loss is
// drawn. Shift + click (or Shift + drag) measures, as on TradingView: the
// price difference in pips and points, the percentage and the candles between
// two points; a click or Esc clears it. Nothing here fetches anything; the
// application hands the page its data:
//
//   shadow.apply({full, key, candles: [[time s, open, high, low, close], ...]})
//   shadow.overlay({intervalMs, sbt, history, position})
//   shadow.state() -> {key, first, last}   what the page has (times in s)
//
// The page asks for older candles by printing "shadow:older" to the console
// when the chart is moved to its left edge.
(function () {
    'use strict';
    var LC = window.LightweightCharts;
    var theme = window.SHADOW_THEME || {};
    var state = { key: '', first: 0, last: 0 };
    var chart = null, candles = null, markers = null;
    var drawn = [];       // the overlay's line series
    var lines = [];       // the open position's price lines
    var precision = 5;
    var askedOlder = false;
    var stepSeconds = 900;  // the candles' interval, for the measure's time span
    var picks = [];         // the past trades a click can open: {time, kind, ...}
    var picked = null;      // the past trade whose points are drawn
    var lastOverlay = null;

    // "BUY 1", "SELL 3": the side and the SBT model a trade came from.
    function modelLabel(m) { return m === 71 ? '7A' : m === 72 ? '7B' : m === 81 ? '8A' : m === 82 ? '8B' : String(m); }
    function side(bull, model) { return (bull ? 'BUY' : 'SELL') + (model > 0 ? ' ' + modelLabel(model) : ''); }

    function priceFormat() {
        return { type: 'price', precision: precision, minMove: Math.pow(10, -precision) };
    }

    function init() {
        chart = LC.createChart(document.getElementById('chart'), {
            autoSize: true,
            layout: {
                background: { type: 'solid', color: theme.background || '#0f1117' },
                textColor: theme.text || '#a9b1c2',
                fontFamily: theme.font || 'sans-serif',
                attributionLogo: true // TradingView's link, as the library's licence asks
            },
            grid: {
                vertLines: { color: theme.grid || '#1d2230' },
                horzLines: { color: theme.grid || '#1d2230' }
            },
            rightPriceScale: { borderColor: theme.grid || '#1d2230' },
            timeScale: { borderColor: theme.grid || '#1d2230', timeVisible: true, secondsVisible: false,
                         rightOffset: 8 },
            crosshair: { mode: LC.CrosshairMode.Normal }
        });
        candles = chart.addSeries(LC.CandlestickSeries, {
            upColor: theme.up || '#22c55e', downColor: theme.down || '#ef4444',
            wickUpColor: theme.up || '#22c55e', wickDownColor: theme.down || '#ef4444',
            borderVisible: false
        });
        markers = LC.createSeriesMarkers(candles, []);
        attachMeasure();
        // A click on a past trade's candle (its entry or its exit) asks the
        // window for the trade's full story and draws its points.
        chart.subscribeClick(function (param) {
            if (measure.from || !param || param.time === undefined)
                return;
            var best = null;
            picks.forEach(function (p) {
                var d = Math.abs(p.time - param.time);
                if (d <= stepSeconds && (!best || d < best.d))
                    best = { d: d, p: p };
            });
            if (!best) {
                if (picked) {
                    picked = null;
                    window.shadow.overlay(lastOverlay);
                }
                return;
            }
            picked = best.p;
            window.shadow.overlay(lastOverlay);
            console.log('shadow:pick:' + JSON.stringify(best.p.ask));
        });
        chart.timeScale().subscribeVisibleLogicalRangeChange(function (range) {
            if (!range || askedOlder || state.first === 0)
                return;
            if (range.from < 5) {
                askedOlder = true;
                console.log('shadow:older');
            }
        });
    }

    function seconds(ms) { return Math.floor(ms / 1000); }

    // ---- the measure: Shift + click (or drag), as on TradingView --------------
    // A point is a candle (logical index) and a price. A pip is ten points, a
    // point the price's last decimal: 0.10 and 0.01 on gold, 0.01 and 0.001 on
    // silver and the yen pairs, 0.0001 and 0.00001 on EUR/USD.
    var measure = { from: null, to: null, active: false, moved: false, box: null, label: null };

    function pointAt(e) {
        var r = document.getElementById('chart').getBoundingClientRect();
        var x = e.clientX - r.left, y = e.clientY - r.top;
        var logical = chart.timeScale().coordinateToLogical(x);
        var price = candles.coordinateToPrice(y);
        if (logical === null || price === null)
            return null;
        return { logical: logical, price: price, x: x, y: y };
    }

    function measureElements() {
        if (measure.box)
            return;
        measure.box = document.createElement('div');
        measure.box.style.cssText = 'position:absolute;pointer-events:none;display:none;box-sizing:border-box;'
            + 'border:1px solid;z-index:5';
        measure.label = document.createElement('div');
        measure.label.style.cssText = 'position:absolute;pointer-events:none;display:none;z-index:6;padding:4px 8px;'
            + 'border-radius:4px;font:12px/1.35 ' + (theme.font || 'sans-serif') + ';color:#fff;white-space:nowrap;'
            + 'text-align:center';
        document.body.appendChild(measure.box);
        document.body.appendChild(measure.label);
    }

    function clearMeasure() {
        measure.from = measure.to = null;
        measure.active = false;
        if (measure.box) {
            measure.box.style.display = 'none';
            measure.label.style.display = 'none';
        }
    }

    function duration(secs) {
        var d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60);
        return d > 0 ? d + 'd ' + h + 'h' : h > 0 ? h + 'h ' + m + 'm' : m + 'm';
    }

    // The difference between the two points, as the label shows it.
    function measureText(a, b) {
        var point = Math.pow(10, -precision), pip = 10 * point;
        var diff = b.price - a.price;
        var sign = diff > 0 ? '+' : diff < 0 ? '\u2212' : '';
        var abs = Math.abs(diff);
        var pct = a.price !== 0 ? abs / Math.abs(a.price) * 100 : 0;
        var bars = Math.round(b.logical) - Math.round(a.logical);
        return sign + abs.toFixed(precision) + ' (' + sign + pct.toFixed(2) + '%)\n'
            + sign + (abs / pip).toFixed(1) + ' pips \u00b7 ' + sign + Math.round(abs / point) + ' points\n'
            + Math.abs(bars) + ' bars, ' + duration(Math.abs(bars) * stepSeconds);
    }

    function drawMeasure() {
        if (!measure.from || !measure.to || !measure.box)
            return;
        var ts = chart.timeScale();
        var x1 = ts.logicalToCoordinate(measure.from.logical), x2 = ts.logicalToCoordinate(measure.to.logical);
        var y1 = candles.priceToCoordinate(measure.from.price), y2 = candles.priceToCoordinate(measure.to.price);
        if (x1 === null || x2 === null || y1 === null || y2 === null)
            return;
        var r = document.getElementById('chart').getBoundingClientRect();
        var upward = measure.to.price >= measure.from.price;
        var colour = upward ? (theme.measureUp || '#2962ff') : (theme.down || '#ef4444');
        var left = r.left + Math.min(x1, x2), top = r.top + Math.min(y1, y2);
        var box = measure.box.style;
        box.display = 'block';
        box.left = left + 'px';
        box.top = top + 'px';
        box.width = Math.max(1, Math.abs(x2 - x1)) + 'px';
        box.height = Math.max(1, Math.abs(y2 - y1)) + 'px';
        box.borderColor = colour;
        box.background = upward ? 'rgba(41,98,255,0.18)' : 'rgba(239,68,68,0.18)';
        var label = measure.label;
        label.style.display = 'block';
        label.style.background = colour;
        label.textContent = measureText(measure.from, measure.to);
        label.style.whiteSpace = 'pre';
        // Under the box when the price went up, over it when it went down.
        var width = label.offsetWidth, height = label.offsetHeight;
        var lx = left + Math.abs(x2 - x1) / 2 - width / 2;
        var ly = upward ? top - height - 6 : top + Math.abs(y2 - y1) + 6;
        lx = Math.max(r.left + 2, Math.min(lx, r.right - width - 2));
        ly = Math.max(r.top + 2, Math.min(ly, r.bottom - height - 2));
        label.style.left = lx + 'px';
        label.style.top = ly + 'px';
    }

    function attachMeasure() {
        var el = document.getElementById('chart');
        measureElements();
        // Capturing, so the chart does not pan while Shift is held for a measure.
        el.addEventListener('mousedown', function (e) {
            if (e.button !== 0)
                return;
            if (measure.active) {
                // The second click of Shift + click, click.
                var end = pointAt(e);
                if (end)
                    measure.to = end;
                measure.active = false;
                drawMeasure();
                e.stopPropagation();
                e.preventDefault();
                return;
            }
            if (!e.shiftKey) {
                if (measure.from)
                    clearMeasure();
                return;
            }
            var start = pointAt(e);
            if (!start)
                return;
            measure.from = start;
            measure.to = start;
            measure.active = true;
            measure.moved = false;
            drawMeasure();
            e.stopPropagation();
            e.preventDefault();
        }, true);
        el.addEventListener('mousemove', function (e) {
            if (!measure.active)
                return;
            var p = pointAt(e);
            if (!p)
                return;
            if (Math.abs(p.x - measure.from.x) > 3 || Math.abs(p.y - measure.from.y) > 3)
                measure.moved = true;
            measure.to = p;
            drawMeasure();
        }, true);
        window.addEventListener('mouseup', function (e) {
            // A drag ends where the button is let go; a click keeps measuring
            // until the next click.
            if (measure.active && measure.moved) {
                var p = pointAt(e);
                if (p)
                    measure.to = p;
                measure.active = false;
                drawMeasure();
            }
        }, true);
        window.addEventListener('keydown', function (e) {
            if (e.key === 'Escape')
                clearMeasure();
        });
        // The box follows the chart when it is moved, zoomed or rescaled.
        var follow = function () {
            if (measure.from && measure.to)
                drawMeasure();
            window.requestAnimationFrame(follow);
        };
        window.requestAnimationFrame(follow);
    }

    // A horizontal piece of line from t0 to t1 (seconds), on the candles' times.
    function segment(t0, t1, price, color, dashed) {
        if (!(price > 0) || !(t1 > t0))
            return;
        var s = chart.addSeries(LC.LineSeries, {
            color: color, lineWidth: 1,
            lineStyle: dashed ? LC.LineStyle.Dashed : LC.LineStyle.Solid,
            priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
            priceFormat: priceFormat()
        });
        s.setData([{ time: t0, value: price }, { time: t1, value: price }]);
        drawn.push(s);
    }

    window.shadow = {
        state: function () { return state; },

        apply: function (data) {
            if (!data || !data.candles)
                return;
            var rows = data.candles.map(function (r) {
                return { time: r[0], open: r[1], high: r[2], low: r[3], close: r[4] };
            });
            if (data.full) {
                if (rows.length > 0) {
                    var p = rows[rows.length - 1].close;
                    precision = p >= 1000 ? 2 : p >= 10 ? 3 : 5;
                    candles.applyOptions({ priceFormat: priceFormat() });
                }
                var newMarket = state.key !== data.key;
                var before = chart.timeScale().getVisibleLogicalRange();
                var added = state.first > 0 && rows.length > 0 && rows[0].time < state.first
                    ? rows.filter(function (r) { return r.time < state.first; }).length : 0;
                candles.setData(rows);
                if (newMarket)
                    clearMeasure();
                else if (added > 0) {
                    // Older candles in front move every candle's index.
                    if (measure.from)
                        measure.from.logical += added;
                    if (measure.to && measure.to !== measure.from)
                        measure.to.logical += added;
                }
                if (newMarket && rows.length > 0) {
                    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, rows.length - 160),
                                                               to: rows.length + 6 });
                } else if (added > 0 && before) {
                    // Older candles came in front: keep the view where it was.
                    chart.timeScale().setVisibleLogicalRange({ from: before.from + added, to: before.to + added });
                }
                state.key = data.key;
                state.first = rows.length > 0 ? rows[0].time : 0;
                askedOlder = false;
            } else {
                rows.forEach(function (r) { candles.update(r); });
            }
            if (rows.length > 0)
                state.last = Math.max(state.last, rows[rows.length - 1].time);
        },

        overlay: function (o) {
            lastOverlay = o;
            picks = [];
            drawn.forEach(function (s) { chart.removeSeries(s); });
            drawn = [];
            lines.forEach(function (l) { candles.removePriceLine(l); });
            lines = [];
            if (!o || state.first === 0) {
                markers.setMarkers([]);
                return;
            }
            var step = Math.max(60, seconds(o.intervalMs || 900000));
            stepSeconds = step;
            var first = state.first, last = state.last;
            var marks = [];
            var up = theme.up || '#22c55e', down = theme.down || '#ef4444';
            var bar = function (ms) { var t = seconds(ms); return t - (t % step); };
            var onChart = function (t) { return t >= first && t <= last; };
            var seen = {};
            var mark = function (m) {
                var k = m.time + '|' + m.text;
                if (!onChart(m.time) || seen[k])
                    return;
                seen[k] = true;
                marks.push(m);
            };

            // ---- the past trades: where each entered -------------------------
            var history = o.history || {};
            var entries = (history.setups || []).slice(-60);
            var entryTimes = {};
            entries.forEach(function (h) {
                var bull = h.direction === 'bullish';
                var t0 = bar(h.entryTime);
                entryTimes[t0] = true;
                mark({ time: t0, position: bull ? 'belowBar' : 'aboveBar', color: bull ? up : down,
                       shape: bull ? 'arrowUp' : 'arrowDown', text: side(bull, h.model) });
                var ask = { kind: 'history', entryTime: h.entryTime, direction: h.direction };
                picks.push({ time: t0, ask: ask, h: h });
                if (h.exitTime > 0)
                    picks.push({ time: bar(h.exitTime), ask: ask, h: h });
            });
            // The paper account's own trades, where the strategy's list has no
            // entry on the same candle.
            (history.trades || []).slice(-60).forEach(function (t) {
                var buy = t.side === 'buy';
                var t0 = bar(t.entryTime);
                var ask = { kind: 'trade', id: t.id };
                var h = { direction: buy ? 'bullish' : 'bearish', model: t.model, entry: t.entry, entryTime: t.entryTime,
                          exit: t.exit, exitTime: t.exitTime };
                // A paper trade is asked for first: its own story has the most.
                picks.unshift({ time: t0, ask: ask, h: h });
                if (t.exitTime > 0)
                    picks.unshift({ time: bar(t.exitTime), ask: ask, h: h });
                if (entryTimes[t0] || entryTimes[t0 - step] || entryTimes[t0 + step])
                    return;
                mark({ time: t0, position: buy ? 'belowBar' : 'aboveBar', color: theme.accent || '#8b5cf6',
                       shape: buy ? 'arrowUp' : 'arrowDown', text: side(buy, t.model) });
            });

            // ---- the past trade that was clicked: the points it went through --
            if (picked) {
                var ph = picked.h, pb = ph.direction === 'bullish';
                var ptone = pb ? up : down, pmuted = theme.muted || '#6b7385';
                if (ph.level1Time > 0)
                    mark({ time: bar(ph.level1Time), position: pb ? 'aboveBar' : 'belowBar', color: pmuted, shape: 'circle', text: '1' });
                if (ph.level2Time > 0)
                    mark({ time: bar(ph.level2Time), position: pb ? 'belowBar' : 'aboveBar', color: pmuted, shape: 'circle', text: '2' });
                if (ph.bosTime > 0)
                    mark({ time: bar(ph.bosTime), position: pb ? 'aboveBar' : 'belowBar', color: theme.accent || '#8b5cf6',
                           shape: 'square', text: 'BOS' });
                if (ph.level3Time > 0)
                    mark({ time: bar(ph.level3Time), position: pb ? 'aboveBar' : 'belowBar', color: ptone, shape: 'circle', text: '3' });
                if (ph.level1Time > 0 && ph.bosTime > 0)
                    segment(Math.max(bar(ph.level1Time), first), Math.min(bar(ph.bosTime), last), ph.level1, pmuted, true);
                var pend = ph.exitTime > 0 ? bar(ph.exitTime) : last;
                if (ph.zoneTime > 0) {
                    var pz = Math.max(bar(ph.zoneTime), first);
                    segment(pz, Math.min(Math.max(pend, pz + step), last), ph.zoneTop, ptone, false);
                    segment(pz, Math.min(Math.max(pend, pz + step), last), ph.zoneBottom, ptone, false);
                }
                if (ph.entryTime > 0)
                    segment(Math.max(bar(ph.entryTime), first), Math.min(Math.max(pend, bar(ph.entryTime) + step), last),
                            ph.entry, theme.text || '#e5e7eb', true);
                if (ph.exitTime > 0)
                    mark({ time: bar(ph.exitTime), position: pb ? 'aboveBar' : 'belowBar', color: theme.text || '#e5e7eb',
                           shape: 'square', text: 'EXIT' });
            }

            // ---- the setup in play ------------------------------------------
            var s = o.sbt && o.sbt.current;
            if (s && s.id !== undefined && s.status !== 'expired' && s.level1) {
                var bullish = s.direction === 'bullish';
                var tone = bullish ? up : down;
                var muted = theme.muted || '#6b7385';
                var l1 = bar(s.level1.time), l2 = bar(s.level2.time), bos = bar(s.bos.time);
                var end = s.entryTime > 0 ? bar(s.entryTime) : last;
                mark({ time: l1, position: bullish ? 'aboveBar' : 'belowBar', color: muted, shape: 'circle', text: '1' });
                mark({ time: l2, position: bullish ? 'belowBar' : 'aboveBar', color: muted, shape: 'circle', text: '2' });
                mark({ time: bos, position: bullish ? 'aboveBar' : 'belowBar', color: theme.accent || '#8b5cf6',
                       shape: 'square', text: 'BOS' });
                segment(Math.max(l1, first), Math.min(bos, last), s.level1.price, muted, true);
                if (s.zone) {
                    var z0 = Math.max(bar(s.zone.time), first);
                    segment(z0, Math.min(Math.max(end, z0 + step), last), s.zone.top, tone, false);
                    segment(z0, Math.min(Math.max(end, z0 + step), last), s.zone.bottom, tone, false);
                }
                // Model 2: the demand (supply) candle whose body touches the area of 1.
                if (s.model === 2 && s.demand && s.demand.time)
                    mark({ time: bar(s.demand.time), position: bullish ? 'belowBar' : 'aboveBar', color: tone,
                           shape: 'square', text: bullish ? 'Demand' : 'Supply' });
                // Model 4: the MCOB, the last opposite candle before the BOS; Model 5: the SCOB, the same on the area of 1.
                if ((s.model === 4 || s.model === 5) && s.demand && s.demand.time)
                    mark({ time: bar(s.demand.time), position: bullish ? 'belowBar' : 'aboveBar', color: tone,
                           shape: 'square', text: s.model === 5 ? 'SCOB' : 'MCOB' });
                // Models 7 and 8: the inducement, a support (resistance) or an IDM order block.
                if (s.inducement && s.inducement.time) {
                    var i0 = Math.max(bar(s.inducement.time), first);
                    var i1 = Math.min(Math.max(end, i0 + step), last);
                    var violet = theme.accent || '#8b5cf6';
                    if (s.inducement.orderBlock) {
                        segment(i0, i1, s.inducement.top, violet, true);
                        segment(i0, i1, s.inducement.bottom, violet, true);
                    } else {
                        segment(i0, i1, s.inducement.price, violet, true);
                    }
                    mark({ time: bar(s.inducement.time), position: bullish ? 'belowBar' : 'aboveBar', color: violet,
                           shape: 'square', text: s.inducement.orderBlock ? 'IDM OB' : bullish ? 'Support' : 'Resistance' });
                }
                // Model 3: the fair value gap that overlaps the area of 1; Models 4 and 5: the one after the MCOB
                // (SCOB); Model 9: the next PD array below the area of 1.
                if (s.gap && s.gap.time) {
                    var g0 = Math.max(bar(s.gap.time), first);
                    var g1 = Math.min(Math.max(end, g0 + step), last);
                    segment(g0, g1, s.gap.top, theme.accent || '#8b5cf6', true);
                    segment(g0, g1, s.gap.bottom, theme.accent || '#8b5cf6', true);
                    mark({ time: bar(s.gap.time), position: bullish ? 'belowBar' : 'aboveBar', color: theme.accent || '#8b5cf6',
                           shape: 'square', text: s.model === 9 || s.model === 10 ? 'PD array' : 'FVG' });
                }
                if (s.level3 && s.level3.price) {
                    var l3 = bar(s.level3.time);
                    mark({ time: l3, position: bullish ? 'aboveBar' : 'belowBar', color: tone, shape: 'circle', text: '3' });
                    segment(Math.max(l3, first), last, s.target || s.level3.price, tone, !s.level3Confirmed);
                }
                if (s.entryTime > 0 && s.status !== 'skipped')
                    mark({ time: bar(s.entryTime), position: bullish ? 'belowBar' : 'aboveBar', color: tone,
                           shape: bullish ? 'arrowUp' : 'arrowDown', text: side(bullish, s.model) });
            }

            // ---- the open position: its entry (no take profit or stop loss) --
            var p = o.position;
            if (p && p.id !== undefined)
                lines.push(candles.createPriceLine({ price: p.entry, color: theme.text || '#e5e7eb', lineWidth: 1,
                    lineStyle: LC.LineStyle.Solid, axisLabelVisible: true, title: 'Entry' }));

            marks.sort(function (a, b) { return a.time - b.time; });
            markers.setMarkers(marks);
        }
    };

    init();
})();
