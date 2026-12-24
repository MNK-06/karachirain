"use client";
import { num, rs } from "@/lib/config";
import { WATER_SCALE } from "@/lib/scene";
import { damageFraction } from "@/lib/sim";

export type Costs = { clean: number; build: number; manhole: number };
export type PlanArea = { id: string; name: string; first: { rs: number; wet: number }; now: { rs: number; wet: number }; items: { title: string; where: string; cost: number; saved: number }[] };

const SOURCES = [
  ["Drain names, widths and depths: Karachi Storm Water Drainage Map, NED University", "https://kswdm.neduet.edu.pk/"],
  ["Streets, buildings and rivers: Overture Maps (OpenStreetMap, Microsoft and others)", "https://docs.overturemaps.org/getting-data/"],
  ["Ground heights: Copernicus GLO-30 DEM (ESA)", "https://registry.opendata.aws/copernicus-dem/"],
  ["August 2020 rain, 223.5 mm in a day", "https://en.wikipedia.org/wiki/2020_Karachi_floods"],
  ["Damage by water depth: EU Joint Research Centre", "https://publications.jrc.ec.europa.eu/repository/handle/JRC105688"],
  ["Background street map: OpenFreeMap (OpenStreetMap data)", "https://openfreemap.org"],
] as const;

function Sheet({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: React.ReactNode }) {
  return (
    <div className="sheet-back absolute inset-0 z-20 grid place-items-center bg-ink/35 p-6" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`sheet card rise scroll-thin max-h-[88vh] w-full overflow-auto p-8 ${wide ? "max-w-4xl" : "max-w-2xl"}`} onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between"><h2 className="text-2xl font-extrabold tracking-tight">{title}</h2><button onClick={onClose} aria-label="Close" className="no-print text-lg text-dim hover:text-ink">✕</button></div>
        {children}
      </div>
    </div>
  );
}

export function About({ value, city, onClose }: { value: number; city: { streets: number; buildings: number; drainKm: number; surveyKm: number }; onClose: () => void }) {
  return (
    <Sheet title="About the numbers" onClose={onClose}>
      <div className="mt-3 space-y-3 text-[15px] leading-relaxed">
        <p>Rain falls on the real ground of Karachi, runs downhill, and leaves through the drains. Damage follows how deep the water gets at each building. The map holds {num(city.buildings)} buildings, {num(city.streets)} street lines and {num(city.drainKm)} km of rivers and drains.</p>
        <p><b>These are estimates, not measured losses.</b> We assume drains start 85% blocked, a building loses up to Rs {num(value)} per m² of ground floor, and a manhole takes in 50 litres a second and needs a drain within 500 m. Use them to compare places and fixes, and survey a site before spending.</p>
        <p><b>Street gutters are worked out, not surveyed.</b> No public map of them exists, so each one follows its street downhill. A new nala or manhole is a first sketch, and we assume the drain it joins can carry the extra water.</p>
        <p>Building outlines are real. Where a height is not known we use 7 m. Water is drawn {WATER_SCALE} times deeper so you can see it.</p>
        <p>The AI assistant reads out the results of this model in the voice of your browser.</p>
      </div>
      <h3 className="mt-6 font-bold">Sources</h3>
      <ul className="mt-2 space-y-1.5 text-sm">{SOURCES.map(([t, u]) => <li key={u}><a className="link" href={u} target="_blank" rel="noreferrer">{t}</a></li>)}</ul>
    </Sheet>
  );
}

/** Where the money comes from, told with the numbers of the place on screen. */
export function Money({ place, damage, wet, value, costs, items, onClose }: { place: string; damage: number; wet: number; value: number; costs: Costs; items: PlanArea["items"]; onClose: () => void }) {
  const last = items[items.length - 1];
  return (
    <Sheet title="Where does this money come from?" onClose={onClose}>
      <div className="mt-3 space-y-3 text-[15px] leading-relaxed">
        <p>It is what people lose when water gets inside their building: floors, walls, wiring, furniture, fridges. We work it out for each building, then add them all up.</p>
        <h3 className="pt-1 font-bold">One home of 100 m²</h3>
        <table className="num w-full text-left text-sm"><thead><tr className="border-b border-line text-dim"><th className="py-1.5 font-semibold">Water inside</th><th className="font-semibold">Share lost</th><th className="text-right font-semibold">Loss</th></tr></thead>
          <tbody>{([[0.25, "Shin deep"], [0.5, "Knee deep"], [1, "Waist deep"], [2, "Over your head"]] as const).map(([d, t]) => <tr key={d} className="border-b border-line/60"><td className="py-2">{t}, {d} m</td><td>{Math.round(damageFraction(d) * 100)}%</td><td className="text-right font-semibold text-damage">{rs(damageFraction(d) * 100 * value)}</td></tr>)}</tbody></table>
        <p className="text-sm text-dim">Floor area × Rs {num(value)} per m² × share lost. The share comes from the European Commission’s flood figures for homes in Asia, and we treat every building like a home. The Rs {num(value)} is our assumption.</p>
        <h3 className="pt-1 font-bold">All of {place}</h3>
        <p className="num">{num(wet)} buildings get water inside. They lose about {rs(damage / Math.max(wet, 1))} each on average. Together that is <b className="text-damage">{rs(damage)}</b>.</p>
        <h3 className="pt-1 font-bold">What a fix saves</h3>
        <p>We run the same rain twice, once without the fix and once with it. The damage that disappears is the saving.{last && last.saved > 0 ? ` Your last fix here, "${last.title}", saves ${rs(last.saved)}.` : ""}</p>
        <h3 className="pt-1 font-bold">What a fix costs</h3>
        <p>Its length or number times a price. Cleaning a drain is {rs(costs.clean)} per km, a new nala is {rs(costs.build)} per km, and a manhole is {rs(costs.manhole)}. These are our estimates, not contract rates.</p>
        <p className="text-sm text-dim">Not counted: lost work days, traffic, power cuts, cars, damaged roads, and deaths. These totals have not been checked against real 2020 losses, so use them to compare places and fixes.</p>
      </div>
    </Sheet>
  );
}

export function PlanSheet({ areas, next, onClose }: { areas: PlanArea[]; next: { name: string; go: () => void } | null; onClose: () => void }) {
  const sum = (f: (a: PlanArea) => number) => areas.reduce((x, a) => x + f(a), 0);
  const before = sum(a => a.first.rs), after = sum(a => a.now.rs), cost = sum(a => a.items.reduce((x, i) => x + i.cost, 0)), wet = sum(a => a.first.wet - a.now.wet);
  const works = sum(a => a.items.length);
  return (
    <Sheet title={`Your plan for ${areas.length === 1 ? areas[0].name : `${areas.length} areas`}`} onClose={onClose} wide>
      {works === 0 ? <p className="mt-4 text-[15px]">Nothing is fixed yet. Pick a spot and fix it, and it will show up here.</p> : (
        <>
          <p className="mt-3 text-lg leading-snug">Spend <b>{rs(cost)}</b> and one rain like August 2020 costs <b className="text-saved">{rs(after)}</b> in place of <b className="text-damage">{rs(before)}</b>. <span className="num">{num(wet)}</span> buildings stay dry.</p>
          <p className="big mt-4 text-5xl text-saved">Rs {((before - after) / Math.max(cost, 1)).toFixed(1)} saved</p><p className="text-sm text-dim">for every Rs 1 spent, in one such rain</p>
          {areas.map(a => (
            <section key={a.id} className="mt-7">
              <div className="flex items-baseline justify-between"><h3 className="text-lg font-bold">{a.name}</h3><span className="num text-sm text-dim">{rs(a.first.rs)} → <b className="text-saved">{rs(a.now.rs)}</b></span></div>
              {a.items.length ? <table className="num mt-2 w-full text-left text-sm"><thead><tr className="border-b border-line text-dim"><th className="py-1.5 font-semibold">What to do</th><th className="font-semibold">Where</th><th className="text-right font-semibold">Cost</th><th className="text-right font-semibold">Saves</th></tr></thead>
                <tbody>{a.items.map((i, n) => <tr key={n} className="border-b border-line/60"><td className="py-2 font-semibold">{i.title}</td><td>{i.where}</td><td className="text-right">{rs(i.cost)}</td><td className="text-right text-saved">{rs(i.saved)}</td></tr>)}</tbody></table> : <p className="mt-1 text-sm text-dim">Nothing fixed here yet.</p>}
            </section>
          ))}
          <p className="mt-6 text-xs text-dim">Model estimates from public data, for comparing places and fixes. Survey each site before spending.</p>
        </>
      )}
      <div className="no-print mt-6 flex gap-3">{next && <button onClick={next.go} className="primary px-5 py-2.5">Go to {next.name}</button>}{works > 0 && <button onClick={() => window.print()} className={`${next ? "secondary" : "primary"} px-5 py-2.5`}>Print or save as PDF</button>}</div>
    </Sheet>
  );
}
