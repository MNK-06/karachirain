export const DEFAULTS = {
  valuePerM2: 8000,        // Rs lost per m2 of ground floor at full damage (assumption; knee-deep 100 m2 home ~ Rs 2.6 lakh)
  cleanCostPerKm: 10_000_000, // Rs to desilt, haul away waste and clear 1 km of nala (estimate)
  newDrainCostPerKm: 60_000_000, // Rs to build 1 km of new storm drain (estimate)
  baseBlockage: 0.85,      // how choked the nalas are before any fix (assumption, matches 2020 reports of dumping)
};
export const RAIN_PRESETS = [
  { mm: 100, label: "100 mm", sub: "Heavy monsoon day" },
  { mm: 223.5, label: "223.5 mm", sub: "Aug 2020 record day" },
];
export function rs(n: number): string {
  if (!isFinite(n)) return "Rs 0";
  const a = Math.abs(n);
  if (a >= 1e7) return `Rs ${(n / 1e7).toLocaleString("en-IN", { maximumFractionDigits: a >= 1e9 ? 0 : 1 })} crore`;
  if (a >= 1e5) return `Rs ${(n / 1e5).toLocaleString("en-IN", { maximumFractionDigits: 1 })} lakh`;
  return `Rs ${Math.round(n).toLocaleString("en-IN")}`;
}
/** Always one decimal in crore, so a running counter does not jump around. */
export function rsCounter(n: number): string {
  return n >= 1e7 ? `Rs ${(n / 1e7).toLocaleString("en-IN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} crore` : rs(n);
}
/** Rupees saved per rupee spent. */
export function perRupee(r: number): string {
  return `Rs ${Math.abs(r) >= 10 ? Math.round(r) : r.toFixed(1)}`;
}
