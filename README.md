# Karachi Rain

Pick areas of Karachi, watch a record rain fill their streets, fix each trouble spot, and leave with a costed plan. Built on real map data, all amounts in rupees.

## How it works
1. **City:** the August 2020 record rain (223.5 mm in a day) over 15.8 lakh real buildings. Switch to "What each place needs" to see which parts need clean drains, a new nala or manholes. Pick any of the 8 detailed areas.
2. **Area:** the map flies there and it rains. Up to 8 marked spots each say what is wrong, what to do, what it costs and what it saves. Fix one and the water sinks where it stands.
3. **Your own ideas:** tap a street to see its water and gutter, or place your own manhole or nala.
4. **AI photo check:** upload a photo of a drain and AI reads how blocked it is. Everything else works without AI.
5. **AI assistant:** a voice says what just happened and what to look at. The words come from the model's numbers and the voice is the browser's own, so it needs no key. "Stop" silences it until you turn it on again.
6. **Where does this money come from?** Tap it under any total for the sum behind it.
7. **Your plan:** costs and savings across every area you picked, ready to print.

## Run it
```
npm install
copy .env.local.example .env.local   # then paste your Claude API key inside (only the photo check needs it)
npm run build
npm start
```
Open http://localhost:3000

## Data sources
| Data | Source |
|---|---|
| 1,577,039 buildings, about 245,000 street lines, rivers, area names | [Overture Maps](https://docs.overturemaps.org/getting-data/), release 2026-12-16 (includes OpenStreetMap and Microsoft) |
| Drain names, widths and depths | [Karachi Storm Water Drainage Map, NED University](https://kswdm.neduet.edu.pk/) (all rights reserved: get NED's permission before a public launch) |
| Ground height | [Copernicus GLO-30](https://registry.opendata.aws/copernicus-dem/) (ESA) |
| Rain: 223.5 mm in one day, August 2020 | [Wikipedia, 2020 Karachi floods](https://en.wikipedia.org/wiki/2020_Karachi_floods) |
| Share lost at each water depth (approximate values) | [European Commission JRC](https://publications.jrc.ec.europa.eu/repository/handle/JRC105688) |
| Background street map | [OpenFreeMap](https://openfreemap.org) (OpenStreetMap data), no key needed |

## Our own estimates (no source)
| Assumption | Value |
|---|---|
| Most a building can lose | Rs 3,000 per m² of ground floor |
| Clean 1 km of drain | Rs 40 lakh |
| Build 1 km of nala | Rs 3 crore |
| One manhole with its pipe | Rs 2 lakh |
| Drains before any fix | 85% blocked |
| A manhole | takes in 50 litres a second, must be within 500 m of a drain |
| Building height where unknown | 7 m (only affects the 3D look) |
| Street gutters | worked out from the streets and ground slope |

Damage = floor area × Rs 3,000 × share lost at that depth. A saving is the same rain run with and without the fix.

## Rebuild the data
To rebuild: get the Overture files with `scripts/download.py`, add the four DEM tiles and the NED map layers, run `python scripts/prep.py <raw_dir> <drain_survey_dir> public/data`, then `npm run precompute`. Check the result with `npm run test:model`.

## Honest limits
- Every amount is a model estimate for comparing places and fixes. Survey a site before spending.
- Street gutters are worked out from the street and the slope of the ground. No public map of them exists.
- The totals have not been checked against real 2020 losses.
- The model uses 15 m squares and assumes the drain a new nala or manhole joins can carry the extra water.
- Water is drawn 3 times deeper than modelled. Heights are 7 m where unknown.
