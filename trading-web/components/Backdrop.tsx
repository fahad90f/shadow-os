"use client";
// SPDX-License-Identifier: GPL-3.0-or-later
// The site's 3D backdrop: rows of glowing candlesticks that scroll across a
// neon grid into the distance, a floating average line and drifting light
// dust, under a slow camera drift that follows the pointer. It is drawn with
// three.js (loaded in the browser only), all motion runs in the shaders, and
// it is only decoration: made-up shapes, not market data. With reduced motion
// asked for, one still frame is drawn; without WebGL, the CSS gradient behind
// it stays.
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

const COLUMNS = 84;      // candles per row
const ROWS = 7;          // rows of candles, far to near
const SPACING = 1.05;    // between candles
const ROW_GAP = 5.2;     // between rows
const SPEED = 0.42;      // candles per second

const NOISE = /* glsl */ `
  float hash(float n) { return fract(sin(n) * 43758.5453123); }
  float vnoise(float x) {
    float i = floor(x), f = fract(x);
    return mix(hash(i), hash(i + 1.0), f * f * (3.0 - 2.0 * f));
  }
  // The smooth part of a row's made-up price at candle index k.
  float trend(float k, float seed) {
    return 3.1 + 1.5 * sin(k * 0.085 + seed * 3.7) + 0.9 * sin(k * 0.031 + seed * 1.3)
         + 1.3 * (vnoise(k * 0.22 + seed * 17.0) - 0.5);
  }
  float close(float k, float seed) { return trend(k, seed) + 0.55 * (hash(k * 1.7 + seed * 91.0) - 0.5); }
`;

const CANDLE_VERTEX = /* glsl */ `
  uniform float uScroll;
  uniform float uWick;
  attribute vec2 aCell;          // column, row
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vUp;
  varying float vFog;
  varying float vEdge;
  ${NOISE}
  void main() {
    float col = aCell.x, row = aCell.y;
    float seed = row * 1.618 + 0.3;
    float base = floor(uScroll), frac = fract(uScroll);
    float k = base + col;
    float open = close(k - 1.0, seed), shut = close(k, seed);
    // The newest candle grows from its open to its close.
    if (col > ${(COLUMNS - 1.5).toFixed(1)}) shut = mix(open, shut, smoothstep(0.0, 1.0, frac));
    float top = max(open, shut), bottom = min(open, shut);
    if (uWick > 0.5) {
      top += 0.15 + 0.5 * hash(k * 3.1 + seed);
      bottom -= 0.15 + 0.5 * hash(k * 5.3 + seed);
    }
    float h = max(top - bottom, 0.05);
    float width = uWick > 0.5 ? 0.07 : 0.56;
    vec3 p = position;            // a unit box, y from 0 to 1
    p.x *= width;
    p.z *= width;
    p.y = bottom + p.y * h;
    p.x += (col - frac - ${(COLUMNS / 2).toFixed(1)}) * ${SPACING.toFixed(2)};
    p.z += -2.0 - (${(ROWS - 1).toFixed(1)} - row) * ${ROW_GAP.toFixed(2)};
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    vNormal = normal;
    vUv = uv;
    vUp = shut >= open ? 1.0 : 0.0;
    vFog = smoothstep(14.0, 52.0, -mv.z);
    // Fade in at the right edge and out at the left one.
    float x = (col - frac) / ${COLUMNS.toFixed(1)};
    vEdge = smoothstep(0.0, 0.12, x) * (1.0 - smoothstep(0.88, 1.0, x));
  }
`;

const CANDLE_FRAGMENT = /* glsl */ `
  uniform vec3 uUpColor;
  uniform vec3 uDownColor;
  uniform float uWick;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vUp;
  varying float vFog;
  varying float vEdge;
  void main() {
    vec3 base = mix(uDownColor, uUpColor, vUp);
    float light = 0.42 + 0.58 * max(dot(normalize(vNormal), normalize(vec3(0.35, 0.85, 0.55))), 0.0);
    float d = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
    float rim = 1.0 - smoothstep(0.0, 0.09, d);
    vec3 color = base * light * 0.55 + base * rim * 1.25 + (uWick > 0.5 ? base * 0.6 : vec3(0.0));
    float alpha = (1.0 - vFog) * vEdge;
    gl_FragColor = vec4(color, alpha * (uWick > 0.5 ? 0.85 : 0.92));
  }
`;

const FLOOR_VERTEX = /* glsl */ `
  varying vec3 vWorld;
  varying float vDepth;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vec4 mv = viewMatrix * world;
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const FLOOR_FRAGMENT = /* glsl */ `
  uniform float uScroll;
  uniform float uTime;
  uniform vec3 uColor;
  uniform vec3 uColor2;
  varying vec3 vWorld;
  varying float vDepth;
  float grid(vec2 p, float size) {
    vec2 g = abs(fract(p / size - 0.5) - 0.5) / fwidth(p / size);
    return 1.0 - min(min(g.x, g.y), 1.0);
  }
  void main() {
    vec2 p = vec2(vWorld.x + fract(uScroll / 5.0) * 5.0 * ${SPACING.toFixed(2)}, vWorld.z);
    float minor = grid(p, ${SPACING.toFixed(2)});
    float major = grid(p, ${(SPACING * 5).toFixed(2)});
    float fade = 1.0 - smoothstep(8.0, 60.0, vDepth);
    // A slow wave of light that runs toward the viewer.
    float wave = smoothstep(0.0, 1.0, 1.0 - abs(fract(vWorld.z / 36.0 + uTime * 0.045) - 0.5) * 2.0);
    vec3 color = mix(uColor, uColor2, smoothstep(-40.0, 40.0, vWorld.x));
    float a = (minor * 0.16 + major * 0.42) * fade * (0.55 + 0.75 * pow(wave, 6.0));
    gl_FragColor = vec4(color, a);
  }
`;

const LINE_VERTEX = /* glsl */ `
  uniform float uScroll;
  attribute float aSide;
  varying float vSide;
  varying float vX;
  varying float vFog;
  ${NOISE}
  void main() {
    float base = floor(uScroll), frac = fract(uScroll);
    float col = position.x;          // 0 .. columns, fractional
    float k = base + col + frac;
    float seed = ${(ROWS - 1).toFixed(1)} * 1.618 + 0.3;
    float y = trend(k, seed) + 2.2;
    vec3 p = vec3((col - ${(COLUMNS / 2).toFixed(1)}) * ${SPACING.toFixed(2)}, y + aSide * 0.34, -5.5);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    vSide = aSide;
    vX = col / ${COLUMNS.toFixed(1)};
    vFog = smoothstep(14.0, 52.0, -mv.z);
  }
`;

const LINE_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uColor2;
  varying float vSide;
  varying float vX;
  varying float vFog;
  void main() {
    float glow = exp(-abs(vSide) * 3.6);
    float core = 1.0 - smoothstep(0.0, 0.12, abs(vSide));
    float edge = smoothstep(0.0, 0.15, vX) * (1.0 - smoothstep(0.85, 1.0, vX));
    vec3 color = mix(uColor, uColor2, vX);
    gl_FragColor = vec4(color * (glow * 0.75 + core * 1.3), (glow * 0.6 + core) * edge * (1.0 - vFog));
  }
`;

const DUST_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform float uPixel;
  attribute vec4 aSeed;          // x, y, z, speed
  varying float vTint;
  varying float vFade;
  void main() {
    float y = mod(aSeed.y + uTime * aSeed.w, 20.0);
    vec3 p = vec3(aSeed.x + sin(uTime * 0.21 + aSeed.y) * 0.8, y, aSeed.z);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uPixel * (0.6 + fract(aSeed.x * 7.13) * 1.6) * (26.0 / -mv.z);
    vTint = fract(aSeed.z * 3.71);
    vFade = smoothstep(0.0, 3.0, y) * (1.0 - smoothstep(14.0, 20.0, y)) * (1.0 - smoothstep(20.0, 58.0, -mv.z));
  }
`;

const DUST_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uColor2;
  varying float vTint;
  varying float vFade;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, d);
    gl_FragColor = vec4(mix(uColor, uColor2, vTint) * a, a * vFade * 0.75);
  }
`;

// The admin dashboard is plain: no scene behind its tables.
export function Backdrop() {
  return usePathname().startsWith("/admin") ? null : <Scene />;
}

function Scene() {
  const host = useRef<HTMLDivElement>(null);
  const path = usePathname();
  const hero = path === "/login";
  const heroRef = useRef(hero);
  heroRef.current = hero;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let stop = () => {};
    let cancelled = false;
    void (async () => {
      let THREE: typeof import("three");
      try {
        THREE = await import("three");
      } catch {
        return;
      }
      if (cancelled) return;
      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      let renderer: import("three").WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({ canvas, antialias: window.devicePixelRatio < 2, alpha: true, powerPreference: "high-performance" });
      } catch {
        return; // no WebGL: the CSS background stays
      }
      el.appendChild(canvas);
      el.dataset.ready = "1";
      const small = window.innerWidth < 760 || (navigator.hardwareConcurrency ?? 8) <= 4;
      const dpr = Math.min(window.devicePixelRatio || 1, small ? 1 : 1.5);
      renderer.setPixelRatio(dpr);
      renderer.setClearColor(0x000000, 0);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(52, 1, 0.1, 120);
      // The academy's colours: gold and silver candles, royal blue and gold light.
      const up = new THREE.Color("#d4a84c"), down = new THREE.Color("#8fa3d9");
      const royal = new THREE.Color("#3f63d6"), gold = new THREE.Color("#f0d080");
      const scroll = { value: 0 }, time = { value: 0 };

      // ---- candles: bodies and wicks, one instanced draw each ----
      const box = new THREE.BoxGeometry(1, 1, 1);
      box.translate(0, 0.5, 0);
      const cells = new Float32Array(COLUMNS * ROWS * 2);
      for (let r = 0, i = 0; r < ROWS; r++) for (let c = 0; c < COLUMNS; c++, i++) { cells[i * 2] = c; cells[i * 2 + 1] = r; }
      const candles: import("three").InstancedMesh[] = [];
      for (const wick of [1, 0]) {
        const g = box.clone();
        g.setAttribute("aCell", new THREE.InstancedBufferAttribute(cells, 2));
        const m = new THREE.ShaderMaterial({
          vertexShader: CANDLE_VERTEX, fragmentShader: CANDLE_FRAGMENT, transparent: true,
          uniforms: { uScroll: scroll, uWick: { value: wick }, uUpColor: { value: up }, uDownColor: { value: down } },
        });
        const mesh = new THREE.InstancedMesh(g, m, COLUMNS * ROWS);
        mesh.frustumCulled = false;
        scene.add(mesh);
        candles.push(mesh);
      }

      // ---- the grid floor ----
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(220, 140),
        new THREE.ShaderMaterial({
          vertexShader: FLOOR_VERTEX, fragmentShader: FLOOR_FRAGMENT, transparent: true, depthWrite: false,
          uniforms: { uScroll: scroll, uTime: time, uColor: { value: royal }, uColor2: { value: gold } },
        }),
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.set(0, -0.02, -30);
      scene.add(floor);

      // ---- the floating average line ----
      const segments = COLUMNS * 3;
      const linePos = new Float32Array((segments + 1) * 2 * 3);
      const side = new Float32Array((segments + 1) * 2);
      const index: number[] = [];
      for (let s = 0; s <= segments; s++) {
        const x = (s / segments) * COLUMNS;
        for (let j = 0; j < 2; j++) { linePos[(s * 2 + j) * 3] = x; side[s * 2 + j] = j ? 1 : -1; }
        if (s < segments) { const a = s * 2; index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      }
      const lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute("position", new THREE.BufferAttribute(linePos, 3));
      lineGeo.setAttribute("aSide", new THREE.BufferAttribute(side, 1));
      lineGeo.setIndex(index);
      const line = new THREE.Mesh(lineGeo, new THREE.ShaderMaterial({
        vertexShader: LINE_VERTEX, fragmentShader: LINE_FRAGMENT, transparent: true, depthWrite: false,
        blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        uniforms: { uScroll: scroll, uColor: { value: royal }, uColor2: { value: gold } },
      }));
      line.frustumCulled = false;
      scene.add(line);

      // ---- light dust ----
      const count = small ? 260 : 620;
      const seeds = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        seeds[i * 4] = (Math.random() - 0.5) * 96;
        seeds[i * 4 + 1] = Math.random() * 20;
        seeds[i * 4 + 2] = -44 + Math.random() * 54;
        seeds[i * 4 + 3] = 0.15 + Math.random() * 0.45;
      }
      const dustGeo = new THREE.BufferGeometry();
      dustGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      dustGeo.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 4));
      const dust = new THREE.Points(dustGeo, new THREE.ShaderMaterial({
        vertexShader: DUST_VERTEX, fragmentShader: DUST_FRAGMENT, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        uniforms: { uTime: time, uPixel: { value: 9 * dpr }, uColor: { value: royal }, uColor2: { value: gold } },
      }));
      dust.frustumCulled = false;
      scene.add(dust);

      // ---- size, pointer, camera ----
      const resize = () => {
        const w = window.innerWidth, h = window.innerHeight;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.fov = w < 760 ? 64 : 52;
        camera.updateProjectionMatrix();
      };
      resize();
      const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
      const onPointer = (e: PointerEvent) => {
        pointer.tx = (e.clientX / window.innerWidth) * 2 - 1;
        pointer.ty = (e.clientY / window.innerHeight) * 2 - 1;
      };
      let heroMix = heroRef.current ? 1 : 0;
      const look = new THREE.Vector3();
      const place = (t: number) => {
        heroMix += ((heroRef.current ? 1 : 0) - heroMix) * 0.04;
        pointer.x += (pointer.tx - pointer.x) * 0.05;
        pointer.y += (pointer.ty - pointer.y) * 0.05;
        const z = 15.5 - heroMix * 3.5, y = 6.2 - heroMix * 2.4;
        camera.position.set(Math.sin(t * 0.06) * 2.6 + pointer.x * 1.8, y + Math.sin(t * 0.045) * 0.5 - pointer.y * 0.7, z);
        look.set(pointer.x * 0.8, 2.4 - heroMix * 0.3, -14);
        camera.lookAt(look);
      };

      const still = window.matchMedia("(prefers-reduced-motion: reduce)");
      let frame = 0, last = performance.now(), sinceDraw = 1;
      const draw = () => renderer.render(scene, camera);
      const loop = (now: number) => {
        frame = requestAnimationFrame(loop);
        const dt = Math.min((now - last) / 1000, 0.1);
        last = now;
        sinceDraw += dt;
        if (sinceDraw < (heroRef.current ? 1 / 61 : 1 / 31)) return; // 60 frames a second on the sign-in page, 30 behind the app
        sinceDraw = 0;
        time.value += dt;
        scroll.value += dt * SPEED;
        place(time.value);
        draw();
      };
      const start = () => {
        cancelAnimationFrame(frame);
        if (still.matches) {
          time.value = 30; scroll.value = 30 * SPEED;
          place(time.value);
          heroMix = heroRef.current ? 1 : 0;
          place(time.value);
          draw();
          return;
        }
        last = performance.now();
        frame = requestAnimationFrame(loop);
      };
      const onResize = () => { resize(); if (still.matches) draw(); };
      const onVisible = () => { if (document.hidden) cancelAnimationFrame(frame); else start(); };
      const onLost = (e: Event) => { e.preventDefault(); cancelAnimationFrame(frame); delete el.dataset.ready; };
      window.addEventListener("resize", onResize);
      window.addEventListener("pointermove", onPointer, { passive: true });
      document.addEventListener("visibilitychange", onVisible);
      still.addEventListener("change", start);
      canvas.addEventListener("webglcontextlost", onLost);
      start();

      stop = () => {
        cancelAnimationFrame(frame);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("pointermove", onPointer);
        document.removeEventListener("visibilitychange", onVisible);
        still.removeEventListener("change", start);
        canvas.removeEventListener("webglcontextlost", onLost);
        scene.traverse((o) => {
          const m = o as import("three").Mesh;
          m.geometry?.dispose();
          (m.material as import("three").Material | undefined)?.dispose?.();
        });
        box.dispose();
        renderer.dispose();
        canvas.remove();
        delete el.dataset.ready;
      };
    })();
    return () => { cancelled = true; stop(); };
  }, []);

  return <div ref={host} className="backdrop" data-variant={hero ? "hero" : "app"} aria-hidden="true" />;
}
