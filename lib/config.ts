export const DEFAULTS = {
  valuePerM2: 3000,        // Rs lost per m2 of ground floor at full damage (assumption: a knee-deep 100 m2 home loses about Rs 1 lakh)
  cleanCostPerKm: 4_000_000, // Rs to desilt and haul away the waste from 1 km of drain (assumption: Rs 4,000 a metre)
  newDrainCostPerKm: 30_000_000, // Rs to build 1 km of neighbourhood nala (assumption: Rs 30,000 a metre)
  manholeCost: 200_000,    // Rs for one street manhole with a grate and its pipe (assumption)
  baseBlockage: 0.85,      // how blocked the drains are before any fix (assumption, matches 2020 reports of dumping)
};
export const RAIN_PRESETS = [
  { mm: 223.5, label: "August 2020", sub: "223.5 mm, the record day" },
  { mm: 100, label: "Heavy day", sub: "100 mm" },
];
const en = (n: number, d: number, min = 0) => n.toLocaleString("en-US", { minimumFractionDigits: min, maximumFractionDigits: d });
/** Rupees the way people here say them. */
export function rs(n: number): string {
  if (!isFinite(n)) n = 0; const a = Math.abs(n);
  return a >= 1e7 ? `Rs ${en(n / 1e7, a >= 1e9 ? 0 : 1)} crore` : a >= 1e5 ? `Rs ${en(n / 1e5, a >= 1e6 ? 0 : 1)} lakh` : `Rs ${en(n, 0)}`;
}
/** One decimal always, so a running counter does not jump around. */
export const rsCounter = (n: number) => n >= 1e7 ? `Rs ${en(n / 1e7, 1, 1)} crore` : rs(n);
export const num = (n: number) => en(n, 0);

/** A manhole only helps if its pipe can reach a drain. */
export const MANHOLE_REACH_M = 500;
