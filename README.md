# Rainbill

Pick areas of Karachi, watch a record rain fill their streets, fix each trouble spot, and leave with a costed plan. Built on real map data, all amounts in rupees.

## How it works
1. **City:** the August 2020 record rain (223.5 mm in a day) over 15.8 lakh real buildings. Switch to "What each place needs" to see which parts need clean drains, a new nala or manholes. Pick any of the 8 detailed areas.
2. **Area:** the map flies there and it rains. Up to 8 marked spots each say what is wrong, what to do, what it costs and what it saves. Fix one and the water sinks where it stands.
3. **Your own ideas:** tap a street to see its water and gutter, or place your own manhole or nala.
4. **AI photo check:** upload a photo of a drain and AI reads how blocked it is. Everything else works without AI.
5. **Your plan:** costs and savings across every area you picked, ready to print.

## Run it
```
npm install
copy .env.local.example .env.local   # then paste your Claude API key inside (only the photo check needs it)
npm run build
npm start
```
Open http://localhost:3000

## Data
- Drain names, widths and depths: Karachi Storm Water Drainage Map, NED University (all rights reserved: get NED's permission before a public launch)
- Streets, buildings, rivers, area names: Overture Maps, release 2026-12-16
- Ground heights: Copernicus GLO-30 DEM (ESA)
- Damage by depth: EU JRC curve for Asia (approximate values)
- Rain: Pakistan Meteorological Department, August 2020 record day
- Background map: OpenFreeMap (OpenStreetMap data), no key needed

To rebuild: get the Overture files with `scripts/download.py`, add the four DEM tiles and the NED map layers, run `python scripts/prep.py <raw_dir> <drain_survey_dir> public/data`, then `npm run precompute`. Check the result with `npm run test:model`.

## Honest limits
- Every amount is a model estimate for comparing places and fixes. Survey a site before spending.
- Street gutters are worked out from the street and the slope of the ground. No public map of them exists.
- Drains start 85% blocked, a manhole takes in 50 litres a second and must be within 500 m of a drain, and costs and damage per m² are assumptions. Costs and damage can be changed in the app.
- The model uses 15 m squares and assumes the drain a new nala or manhole joins can carry the extra water.
- Water is drawn 3 times deeper than modelled. Heights are 7 m where unknown.
