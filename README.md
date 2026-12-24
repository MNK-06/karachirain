# Barish ka Bill · بارش کا بل

**Which nala should Karachi fix first?**

Barish ka Bill is a flood simulator built on real Karachi data. It turns a monsoon rain into a rupee damage bill, then shows which single nala stretch the city should fix first to save the most money for every rupee it spends.

Built for CodeStorm, Hack Day Karachi (December 2026).

---

## The two wow moments

1. **The rain.** Press "223.5 mm" (Karachi's record day, August 2020). Water spreads over real streets around Gujjar Nala, 34,565 real buildings turn from yellow to red as water gets inside, and a rupee damage counter climbs.
2. **The fix.** Click one 240 m nala stretch and press "Fix this drain". The water drains away from the whole area, the counter drops, and a card shows how many rupees come back for every Rs 1 spent.

Plus a third, AI moment: **upload a photo of a choked nala.** Gemini reads how blocked it is, the model updates, and the next rain floods that street more.

## What the app does

| Feature | What you see |
| --- | --- |
| Whole city view | The August 2020 rain run over 15.8 lakh real Karachi buildings: one big damage number, a flood heat map and the 8 worst-hit areas |
| Live 3D Gujjar Nala | Liaquatabad, Gulberg and North Nazimabad in 3D, with live rain, water and a damage counter |
| Fix first list | All 23 nala stretches ranked by rupees saved per rupee spent |
| Fix this drain | Clean any stretch and rerun the rain; a result card shows saved, cost and return |
| No nala here, build one | Places where water collects and no nala exists, with a Build button that adds a drain and reruns |
| Too small / likely choked | Each stretch is flagged: still flooded when clean means too small, dry when clean means it is choked |
| Gemini photo check | Upload a nala photo; Gemini returns blockage %, material and a reason in English and Urdu |
| Brief the Mayor | Gemini writes a one-page funding brief in English and Urdu from the results |
| Settings | Change the rupee value per m², cleaning cost per km and new drain cost per km, then re-rank |
| Sources | Every data source, with links |

## Run it on your computer

You need Node.js 20 or newer.

```powershell
git clone https://github.com/MNK-06/barish-ka-bill.git
cd barish-ka-bill
npm install
npm run dev
```

Open http://localhost:3000.

### Turn on the Gemini features

1. Get a free API key at https://aistudio.google.com/apikey
2. Copy the example settings file:
   ```powershell
   copy .env.local.example .env.local
   ```
3. Open `.env.local` and paste your key after `GEMINI_API_KEY=`.
4. Stop the app (Ctrl + C) and run `npm run dev` again.

If Gemini says the model isn't found, add a line `GEMINI_MODEL=gemini-2.5-flash` (or any model your key lists) to `.env.local`.

## How the flood model works

1. **Ground:** Karachi is split into squares (30 m for the whole city, 15 m for the live area). Each square has its ground height from the Copernicus elevation data, with buildings filtered out.
2. **Rain:** the chosen rain falls on every square over 160 steps. 10% soaks in.
3. **Flow:** every step, each square passes water to lower neighbours. Water collects in dips and low streets.
4. **Nalas:** squares on a nala remove water up to the nala's capacity. Side street drains within 1.2 km of a nala also remove water, but only as fast as their nala can take it. A choked nala (85% blocked at the start) backs up its whole catchment.
5. **Damage:** for every building, the deepest water at its spot goes through the EU JRC depth-damage curve for Asia (about a third of the value lost at 0.5 m, about half at 1 m), times the ground floor area, times a rupee value per m².
6. **Fix:** set one stretch's blockage to 0 and rerun. Damage before minus damage after is the rupees saved; divide by the cleaning cost to get the return per rupee.

The model reproduces what people reported in 2020: the median flooded building gets about 0.33 m of water ("knee-deep", as the IBA survey describes), and DHA and the Nazimabad area come out among the worst-hit areas, as the 2020 reports describe.

### What is real and what is an estimate

| Part | Real or estimate |
| --- | --- |
| Ground heights, building outlines, nala lines, area names | Real public data |
| Rain amounts (100 mm, 223.5 mm) | Real recorded figures |
| How water moves | Simplified model, good for showing where water collects |
| Nala capacity and how choked they start | Assumption; Gemini photos update it |
| Rs per m², cleaning and building costs | Estimates, editable in Settings |
| Final rupee figures | Estimates. The ranking matters more than the exact rupees |

## Data sources

- Ground heights: [Copernicus GLO-30 DEM](https://registry.opendata.aws/copernicus-dem/) (ESA), public AWS bucket
- Buildings, nalas and area names: [Overture Maps](https://docs.overturemaps.org/getting-data/), release 2026-12-16 (OpenStreetMap, Microsoft building footprints and others)
- Rain record and impacts: [2020 Karachi floods](https://en.wikipedia.org/wiki/2020_Karachi_floods), [PMD Monsoon 2020 report](https://cdpc.pmd.gov.pk/Monsoon%202020%20Rainfall%20Report.pdf)
- Where it really flooded: [IBA survey of the 2020 monsoon](https://economics.iba.edu.pk/files/priliminary-survey-on-monsoon-rain.pdf)
- Damage by depth: [EU JRC global flood depth-damage functions](https://publications.jrc.ec.europa.eu/repository/handle/JRC105688)
- Nala costs: [Dawn, July 2022](https://www.dawn.com/news/1698537) (Orangi Rs 15 bn, Gujjar Rs 14.85 bn) and [Dawn, July 2020](https://dawn.com/news/1568038/pre-drone-survey-of-38-storm-water-drains-in-city-conducted-under-wb-project-meeting-told) (World Bank SWEEP emergency cleaning)
- Base map: © OpenStreetMap contributors © CARTO

## Project structure

```
app/page.tsx              page entry
app/api/photo/route.ts    Gemini photo check (blockage %)
app/api/brief/route.ts    Gemini "Brief the Mayor"
components/FloodApp.tsx   map, panels, city and live views
lib/sim.ts                flood model and damage curve
lib/flood.worker.ts       runs the model in the background, ranks stretches, finds new-nala spots
lib/config.ts             assumptions (Rs per m², costs, starting blockage)
public/data/city/         whole-city flood map and hotspots (precomputed)
public/data/live/         Gujjar Nala ground grid, nala stretches, buildings
scripts/ov.py             downloads Overture data for a box
scripts/prep.py           builds everything in public/data
scripts/test_worker.ts    runs the model without a browser: npx tsx scripts/test_worker.ts
```

### Rebuild the data (optional)

```powershell
pip install pyarrow shapely rasterio scipy pillow numpy
mkdir raw\dem
# download the four Copernicus tiles N24_00_E066_00, N24_00_E067_00, N25_00_E066_00, N25_00_E067_00 into raw\dem
python scripts/ov.py buildings building raw/bld_city.parquet 66.90 24.78 67.30 25.08
python scripts/ov.py base water raw/water.parquet 66.85 24.78 67.35 25.10
python scripts/ov.py divisions division raw/div.parquet 66.90 24.78 67.30 25.08
python scripts/prep.py raw/dem raw/bld_city.parquet raw/water.parquet public/data raw/div.parquet
```

## 2-minute demo script

| Time | Do | Say |
| --- | --- | --- |
| 0:00 | City view | "In August 2020 Karachi got 223 mm of rain in one day. If it happens again, this is the bill: over Rs 11,000 crore, across 4.5 lakh buildings." |
| 0:20 | Fly into Gujjar Nala | "This is real ground, real buildings and real nalas." |
| 0:30 | Press 223.5 mm | "Watch where the water goes. Every red building is damage, and this counter is the bill." |
| 0:55 | Click #1 in Fix first, press Fix | "Cleaning this one 240 m stretch costs about Rs 24 lakh. Look how much it saves. This is the drain to fix first." |
| 1:15 | Build a nala at a green spot | "Here water collects and there is no nala at all. Building one pays back too." |
| 1:30 | Upload a nala photo | "A city worker snaps a photo. Gemini reads it, the model updates." |
| 1:45 | Brief the Mayor | "One click gives officials a funding brief in Urdu and English. All data is public, so any city in Pakistan can use this tomorrow." |

## Honest limits

The model is simplified: 15 m squares miss narrow lanes and small street drains, and it can't see inside a nala, so "choked" is a likely flag, not proof. The rupee figures depend on the assumptions in Settings. Use the ranking, not the exact rupees.
