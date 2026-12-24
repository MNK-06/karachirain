"use client";
import type { useAssistant } from "@/lib/useAssistant";

export default function Assistant({ a, className, small }: { a: ReturnType<typeof useAssistant>; className: string; small?: boolean }) {
  if (small) return a.on && a.talking ? <button onClick={a.stop} className={`card absolute z-30 flex items-center gap-2 px-4 py-2.5 text-sm font-semibold ${className}`}><Bars on />Stop the voice</button> : null;
  if (!a.on) return <button onClick={a.start} className={`card absolute z-10 flex items-center gap-2 px-4 py-2.5 text-sm font-semibold ${className}`}><Bars on={false} />Turn on the AI assistant</button>;
  if (!a.line) return null;
  return (
    <div className={`card rise absolute z-10 flex w-[440px] max-w-[calc(100vw-40px)] items-start gap-3 px-4 py-3 ${className}`}>
      <Bars on={a.talking} />
      <div className="min-w-0 flex-1"><p className="text-[13px] font-semibold text-dim">AI assistant</p><p className="text-[15px] leading-snug" aria-live="polite">{a.line}</p></div>
      <div className="flex shrink-0 flex-col items-end gap-1 text-sm"><button onClick={a.stop} className="rounded-lg bg-ink px-3 py-1.5 font-semibold text-white">Stop</button>{!a.talking && <button onClick={a.again} className="link">Say again</button>}</div>
    </div>
  );
}

function Bars({ on }: { on: boolean }) {
  return <span aria-hidden className={`voice mt-1 flex h-5 w-5 shrink-0 items-center justify-center gap-[3px] text-blue ${on ? "on" : ""}`}><i /><i /><i /></span>;
}
