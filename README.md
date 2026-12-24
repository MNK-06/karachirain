# Barish ka Bill (بارش کا بل)

Which nala should Karachi fix first? A flood simulator on real Karachi data that turns a monsoon rain into a rupee damage bill, and shows which drain stretch saves the most money per rupee spent.

## What it shows
1. **Whole city:** the August 2020 record rain (223.5 mm in a day) run over 15.8 lakh real buildings. Big number on top, worst-hit areas as hotspots.
2. **Fly into Gujjar Nala (3D):** 34,565 real buildings. Press a rain, watch water spread and the damage counter climb.
3. **Fix this drain:** clean one 240 m stretch and watch the damage drop, with rupees saved per rupee spent.
4. **No nala here, build one:** places where water collects and no nala exists.
5. **Too small / likely choked:** flags on each stretch.
6. **Claude:** upload a photo of a nala to read how blocked it is (the map updates), and "Brief the Mayor" writes a funding brief in English and Urdu.

## Run it
```
npm install
copy .env.local.example .env.local   # then paste your Claude API key inside
npm run dev
```
Open http://localhost:3000

## Data (all free, public)
- Ground heights: Copernicus GLO-30 DEM (ESA), from the public AWS bucket
- Buildings, nalas, area names: Overture Maps (OpenStreetMap, Microsoft building footprints and others), release 2026-12-16
- Damage by depth: EU JRC global depth-damage curve for Asia (approximate values)
- Rain: PMD / Aug 2020 record day
- Background map: OpenFreeMap (OpenStreetMap data), no key needed

`scripts/prep.py` rebuilds everything in `public/data/` (needs the DEM tiles and Overture parquet files from `scripts/ov.py`).

The drain ranking the app opens with (`public/data/live/analysis.json`) comes from the same flood model. Run `npm run precompute` after changing the model or the data.

## Honest limits
The flood model is simplified (15 m squares, water moves downhill, nalas and side drains remove water up to a capacity). Damage values per m², cleaning costs and how choked the nalas start are assumptions. The rupee values and costs can be changed under Assumptions in the app. Suggested new nala routes are first sketches and need a site survey. Use the ranking, not the exact rupees.
