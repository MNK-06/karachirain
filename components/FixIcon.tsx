import type { FixKind } from "@/lib/area";
/** Clean = flowing water in a channel, nala = a new channel with a plus, manhole = a round street grate. */
export function FixIcon({ kind, size = 20 }: { kind: FixKind; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {kind === "manhole" ? <><circle cx="12" cy="12" r="9" /><path d="M8 8v8M12 7v10M16 8v8" /></>
        : kind === "nala" ? <><path d="M3 9v7a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3V9" /><path d="M12 4v9M7.500 8.500h9" /></>
        : <><path d="M3 5v11a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3V5" /><path d="M6.500 9c1.800-1.600 3.700-1.600 5.500 0s3.700 1.600 5.500 0M6.500 14c1.800-1.600 3.700-1.600 5.500 0s3.700 1.600 5.500 0" /></>}
    </svg>
  );
}
