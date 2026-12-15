# Venue Data — 40C3 (Hamburg Messe)

Status: research findings, 2026-12-15. Nothing here has been confirmed by the c3nav team yet.

## Venue

40C3 takes place **27–30 December 2026 at Hamburg Messe**, a new venue (37C3–39C3 were at the CCH). Hall usage from the official info pages (`events.ccc.de/congress/2026/infos/accessibility/`, incomplete at the time of writing):

| Use                                       | Location                                    |
| ----------------------------------------- | ------------------------------------------- |
| Assemblies                                | Hall A1, halls B1–B4                        |
| Music club                                | Hall A2                                     |
| Lecture hall 1 "access"                   | Hall A4                                     |
| Lecture halls 2 "distribute" and 3 "fork" | Hall B7                                     |
| Lecture hall 4 "inspect"                  | Hall B4, upper level                        |
| Lecture hall 5 "modify"                   | "Chicago", conference area A                |
| Entrances                                 | Eingang Mitte (central), Eingang Ost (east) |

Elevators are not always close to stairs and escalators.

## Source 1: c3nav

### 40C3 instance

- `https://40c3.c3nav.de/` returns **HTTP 401** with `WWW-Authenticate: Basic realm="c3nav 40c3"`. The map is still being built and is not public.
- The official map page states that 40C3 will use c3nav, including Android Wi-Fi positioning. It says iOS has no Wi-Fi scanning API, so iPhone users get the web map or the PWA.

### API structure (verified on the public 39C3 instance, CCH venue)

- API v2, documented at `/api/v2/` (OpenAPI at `/api/v2/openapi.json`).
- Guest access: header `X-API-Key: anonymous`.
- Mapdata endpoints omit geometry unless called with `?geometry=true`.
- Coordinates are local metric coordinates. `/api/v2/map/projection/` returned `{"pipeline": null}` for 39C3, so there is no georeference to WGS84.

Levels include altitudes and intermediate levels (for example "Level 0 → 1" with `on_top_of`):

```json
{
  "id": 1,
  "short_label": "0",
  "base_altitude": 13.2,
  "default_height": 3.0,
  "door_height": 2.0,
  "on_top_of": null
}
```

Geometry availability with guest access (39C3 counts):

| Endpoint                | Items | Geometry for guests                              |
| ----------------------- | ----: | ------------------------------------------------ |
| `levels`                |    11 | n/a (altitudes and heights)                      |
| `buildings`             |    13 | **restricted**                                   |
| `spaces` (rooms, halls) |   218 | **restricted** (names, levels, slugs are public) |
| `doors`                 |   356 | **restricted**                                   |
| `areas`                 |   523 | Polygon                                          |
| `obstacles`             | 2,366 | Polygon, with `altitude`/`height`                |
| `lineobstacles`         |    79 | LineString                                       |
| `columns`               |   638 | Polygon                                          |
| `holes`                 |    32 | Polygon                                          |
| `stairs`                | 1,015 | LineString                                       |
| `ramps`                 |    49 | Polygon                                          |
| `pois`                  |   356 | Point                                            |

The restriction is deliberate. `can_access_geometry` in `c3nav/mapdata/api/base.py` only returns building, door and space geometry with the `can_access_base_mapdata` permission, unless a space is flagged `base_mapdata_accessible`. In 39C3, no space carries that flag. Building outlines, walls and room shapes are therefore **not publicly available**, presumably because the venue's floor plans are not public.

Location groups in 39C3 include "Lecture Hall", "Self-organized Sessions", "Assembly", "Assembly Area", "Bar", "Helpdesk", "WC", "Elevator" and "Escalator". Assemblies, stages and SoS rooms are modelled as **public** areas or POIs (438 in the "Assembly" group), with slugs such as `stage-h` or `sos-e`. These are the natural targets for mapping schedule rooms to map locations (see SPEC.md section 6, "Event schedule").

Other observations:

- Raster tiles are publicly served (`https://tiles.39c3.c3nav.de/{level}/{zoom}/{x}/{y}/{theme}.png`), but they are rendered from the restricted base data.
- The offline cache package (`/map/cache/package.tar.zst`) returns 403 (it requires a tile secret).
- Location geometry endpoints (`/map/locations/{id}/geometry/`) returned "no available server" on 39C3 after the event.
- The public location list (`/api/v2/map/locations/`) gives every location a representative `point` (`[level, x, y]`) and integer `bounds`, **also for spaces whose geometry is restricted**. Elevator spaces carry the icon `elevator`, one space per floor ("Main Elevator 1 (A01.1) (Level 0)"). The adapter links stops at the same position into elevators (see "39C3 development fixture").
- The c3nav source code is Apache-2.0. The **map data license is not stated**, so reuse needs permission from the c3nav team.

### Findings from the c3nav source code

Read from a local checkout of `github.com/c3nav/c3nav` (commit `6b5e77ea`, 2026-12-15).

**How walls are derived.** `render/geometry/level.py`:

```python
walls_geom = buildings_geom.difference(unary_union((spaces_geom, doors_geom.buffer(0.01))))
```

Walls are building outlines minus spaces minus doors. All three inputs are the restricted layers, so walls cannot be reconstructed from public data.

**Walkable floors.** c3nav computes `AltitudeArea`s: walkable floor patches with altitudes, including ramps and the areas between stairs. They are derived from the restricted data and are not exposed by the API.

**c3nav already exports 3D.** Render engines in `render/engines/` include `wavefront` (OBJ + MTL), `stl`, `openscad`, `blender` and `opengl`. They are only reachable through the management command, not over HTTP. The public tile endpoint only serves `png`/`webp`:

```sh
python manage.py rendermap obj --levels '*' --permissions 0
```

`--permissions 0` renders what is visible without special access. This is the simplest thing to ask the c3nav team for: an OBJ export of 40C3 (with an agreed license), instead of raw database access.

**Hub integration.** `management/commands/importhub.py` pulls assemblies, rooms and projects from a private Hub endpoint (`/integrations/c3nav/`) with floor, point or polygon. It creates c3nav areas or POIs for them and registers each **Hub UUID as a location redirect slug**. Official items (main stages) are skipped and modelled by hand.

Verified on 39C3:

- 595 of 624 public redirects are Hub UUIDs.
- 26 of 73 schedule room GUIDs and 27 of 32 assembly GUIDs resolve to c3nav locations.
- Together they place about 80% of all schedule events on the map automatically.

See SPEC.md section 6, "Mapping schedule rooms to venue locations".

## Source 2: OpenStreetMap

There are building footprints for all Messe halls (`building=commercial`, named by hall). OSM has **no levels, no heights and no indoor data** inside the halls.

| Hall        | OSM way    |  Footprint |
| ----------- | ---------- | ---------: |
| A1          | 22568977   | ~12,200 m² |
| A2          | 22568979   |  ~4,000 m² |
| A3          | 25353959   |  ~9,300 m² |
| A4          | 396533945  | ~13,400 m² |
| B1          | 28495614   |  ~4,200 m² |
| B2          | 28495615   |  ~5,700 m² |
| B3          | 1246285542 |  ~3,200 m² |
| B4          | 28495616   |  ~6,200 m² |
| B5          | 28520458   |  ~9,300 m² |
| B6          | 28520456   | ~16,000 m² |
| B7          | 28520455   | ~10,700 m² |
| Eingang Ost | 28495617   |  ~2,700 m² |

Entrance nodes: "Messe Eingang Mitte" (3993459264), "Messe Eingang Ost" (3993459263), "Messe Eingang Süd" (312861023).

License: ODbL 1.0. Attribution is required, and a derived database must be shared under ODbL.

## Internal coordinate system

Implemented in `packages/venue-model` (`venueToWorld`, `worldToVenue`).

- **Venue coordinates:** metres on the horizontal plane, x pointing east and y pointing north, in the source's local frame. For c3nav this is the instance's own metric frame; 39C3 has no WGS84 georeference.
- **Altitude:** metres, in the source's reference (c3nav `base_altitude`; 39C3 ranges from 10.0 m on level -1 to 35.0 m on level 4).
- **Levels** are ordered by base altitude. c3nav intermediate levels (`on_top_of` set, for example "Level 0 → 1") have kind `intermediate`.
- **World space (Three.js):** x = east, y = up (altitude minus a scene origin), z = south. North points along -z.
- **Feature IDs:** c3nav locations (spaces, areas, POIs) share one ID space and become `c3nav:<id>`. Other features are prefixed by type (`c3nav:obstacle:<id>`, `c3nav:level:<id>`, …). c3nav holes have no ID and use their list index.

## 39C3 development fixture

`pnpm venue:fetch --event 39c3 && pnpm venue:build --event 39c3` builds a venue model from the public 39C3 data:

- 11 levels, 523 areas, 2,366 obstacles, 638 columns, 1,015 stairs, 356 POIs and 609 aliases (Hub UUIDs and other redirect slugs).
- **Floors are synthetic.** Per level, the outlines of all public indoor features are sampled, clustered on a 6 m grid and wrapped in a concave hull (concaveman). Features in spaces flagged `outside` are excluded. These floors are flagged `synthetic: true`.
- **There are no walls and no doors.** They cannot be derived without the restricted layers.
- **Labels** come from the location list as well: 663 locations carry `effective_label_settings` (min/max zoom, font size) and an optional short `label_override` ("Gastro" for "Food Court D-G"). Zoom `z` means 2^z screen pixels per metre, as on c3nav's map.
- **Elevators are inferred**, not confirmed: elevator spaces from the location list at the same position (within 1 m) on several floors form one elevator. 39C3 gives Main Elevators 1–3 (Level −1 to 4), the Glass elevator (−1 to 2) and the Radisson Basement Elevator (−1 to 0); elevators with a single stop on the map are dropped. The point is the middle of the car, not the door. Some 39C3 elevators were locked or staff-operated during the event, so the app uses elevators only when the user allows them.

Use the fixture for developing the renderer, simulator and schedule mapping only. It is not a correct model of the CCH.

## Conclusions

1. **A detailed 3D interior from public data is not possible today.** Walls, rooms and doors are restricted in c3nav, and OSM only has hall outlines.
2. **The c3nav team is the key dependency.** Ask them (Fediverse, public chat or their assembly) for:
   - an OBJ export of 40C3 (`rendermap obj --permissions 0`), or read access to its base mapdata;
   - the license and reuse terms for the data;
   - when the 40C3 map becomes public;
   - whether 40C3 will have a georeference (projection), for alignment with OSM;
   - the routing graph (`GraphNode`/`GraphEdge` in `mapdata/models/graph.py`, with waytypes such as stairs, escalators and elevators), so that routes can be computed on the device. It is not in the public mapdata API, and the public routing API is server-side, which would leak start and destination.
3. **Fallback that works without permission:** OSM hall outlines extruded to approximate heights, levels added manually where they are known (B4 upper level, conference area A), plus the public c3nav layers (POIs, areas, obstacles, stairs) once the 40C3 instance opens. The two sources have to be aligned with manual control points if c3nav provides no projection.
4. **The adapter can be developed now** against the public 39C3 instance: same API and schema, different building. Switch to 40C3 once it is accessible.

## Not yet checked

- Official Hamburg Messe floor plans (hall plans for exhibitors) and their license.
- Whether c3nav publishes the 40C3 map early enough before 27 December.
