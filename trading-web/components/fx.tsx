"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// Motion helpers for the UI: a number that counts to its new value, and a
// panel that tilts toward the pointer. Both stay still when the browser asks
// for reduced motion.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// "+1,234.50 %" -> prefix "+", number 1234.5 with 2 decimals and separators, suffix " %".
function parse(text: string) {
  const m = /^(.*?)(\d[\d,]*(?:\.\d+)?)(.*)$/s.exec(text);
  if (!m) return null;
  const digits = m[2];
  const dot = digits.indexOf(".");
  return {
    prefix: m[1], suffix: m[3], value: Number(digits.replace(/,/g, "")),
    decimals: dot < 0 ? 0 : digits.length - dot - 1, grouped: digits.includes(","),
  };
}

const show = (p: NonNullable<ReturnType<typeof parse>>, v: number) =>
  p.prefix + v.toLocaleString("en-US", { minimumFractionDigits: p.decimals, maximumFractionDigits: p.decimals, useGrouping: p.grouped }) + p.suffix;

// The text as given; while a number in it changes, it counts from the old value
// to the new one (the same signs and units on both, else it just changes).
export function CountUp({ text, ms = 900 }: { text: string; ms?: number }) {
  const [shown, setShown] = useState(text);
  const from = useRef<string | null>(null);
  // Before paint, so the first frame already shows the old value.
  useLayoutEffect(() => {
    const next = parse(text);
    const prev = from.current === null ? (next ? { ...next, value: 0 } : null) : parse(from.current);
    from.current = text;
    if (!next || !prev || reduced() || prev.prefix !== next.prefix || prev.suffix !== next.suffix || prev.value === next.value) {
      setShown(text);
      return;
    }
    setShown(show(next, prev.value));
    let frame = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min((now - start) / ms, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(t >= 1 ? text : show(next, prev.value + (next.value - prev.value) * eased));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [text, ms]);
  return <>{shown}</>;
}

// Tilts the element toward the pointer and moves its sheen with it, through
// the CSS variables --rx, --ry (degrees) and --mx, --my (the pointer in it).
export function useTilt<T extends HTMLElement>(max = 7) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || reduced() || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let frame = 0;
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
        el.style.setProperty("--rx", `${((0.5 - y) * max).toFixed(2)}deg`);
        el.style.setProperty("--ry", `${((x - 0.5) * max).toFixed(2)}deg`);
        el.style.setProperty("--mx", `${(x * 100).toFixed(1)}%`);
        el.style.setProperty("--my", `${(y * 100).toFixed(1)}%`);
      });
    };
    const leave = () => {
      cancelAnimationFrame(frame);
      el.style.setProperty("--rx", "0deg");
      el.style.setProperty("--ry", "0deg");
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
    };
  }, [max]);
  return ref;
}

export function Tilt({ children, className = "", max }: { children: ReactNode; className?: string; max?: number }) {
  const ref = useTilt<HTMLDivElement>(max);
  return <div ref={ref} className={`tilt ${className}`}>{children}</div>;
}
