"use client";
import { useEffect, useRef } from "react";

/** Falling rain and a darker sky, drawn over the map as one layer. Fades in and out with `on`.
 * It only plays when someone presses a rain button, so it also runs when the system asks for less motion. */
export default function Rain({ on, heavy }: { on: boolean; heavy: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const target = useRef(0);
  const start = useRef<() => void>(() => {});
  useEffect(() => {
    const c = ref.current!; const ctx = c.getContext("2d")!;
    let raf = 0, level = 0, last = 0;
    const drops = Array.from({ length: 560 }, () => ({ x: Math.random(), y: Math.random(), z: 0.35 + Math.random() * 0.65 }));
    const size = () => { c.width = c.clientWidth * 0.75; c.height = c.clientHeight * 0.75; };
    size(); addEventListener("resize", size);
    const tick = (t: number) => {
      const dt = Math.min(0.05, (t - last) / 1000); last = t;
      level += (target.current - level) * Math.min(1, dt * 2.5);
      ctx.clearRect(0, 0, c.width, c.height);
      if (target.current === 0 && level < 0.04) { raf = 0; level = 0; return; }
      const n = Math.floor(drops.length * level);
      for (let b = 0; b < 3; b++) { // three depth bands, one path each
        ctx.beginPath(); ctx.strokeStyle = `rgba(255,255,255,${0.3 + b * 0.16})`; ctx.lineWidth = 0.9 + b * 0.5;
        for (let i = b; i < n; i += 3) {
          const d = drops[i]; const v = 0.7 + b * 0.35 + d.z * 0.4;
          d.y += v * dt * 1.7; d.x -= v * dt * 0.16;
          if (d.y > 1.05) { d.y = -0.05; d.x = Math.random() * 1.15; }
          const x = d.x * c.width, y = d.y * c.height, len = 14 + b * 12;
          ctx.moveTo(x, y); ctx.lineTo(x - len * 0.16, y + len);
        }
        ctx.stroke();
      }
      raf = requestAnimationFrame(tick);
    };
    start.current = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } };
    return () => { cancelAnimationFrame(raf); removeEventListener("resize", size); };
  }, []);
  useEffect(() => { target.current = on ? (heavy ? 1 : 0.5) : 0; if (on) start.current(); }, [on, heavy]);
  return <canvas ref={ref} aria-hidden className={`storm absolute inset-0 h-full w-full pointer-events-none ${on ? "on" : ""}`} />;
}
