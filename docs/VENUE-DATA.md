# Venue Data — 40C3 (Hamburg Messe)

Status: research findings since 2026-12-15. The 40C3 map of c3nav is public since 2026-12-26, and the c3nav team has allowed the app to use its guest-visible data (see "Permission").

## Venue

40C3 takes place **27–30 December 2026 at Hamburg Messe**, a new venue (37C3–39C3 were at the CCH). Hall usage from the official info pages (`events.ccc.de/congress/2026/infos/accessibility/`, `/facilities/` and `/travel/`, checked 2026-12-16; the facilities page is still work in progress):

| Use                                       | Location                                    |
| ----------------------------------------- | ------------------------------------------- |
| Assemblies                                | Hall A1, halls B1–B4                        |
| Music club                                | Hall A2                                     |
| Lecture hall 1 "access"                   | Hall A4                                     |
| Lecture halls 2 "distribute" and 3 "fork" | Hall B7                                     |
| Lecture hall 4 "inspect"                  | Hall B4, upper level                        |
| Lecture hall 5 "modify"                   | "Chicago", conference area A                |
| Heaven                                    | Hall B1, upper level, next to the Skywalk   |
| CERT (medical)                            | Eingang Ost, upper level                    |
| Entrances                                 | Eingang Mitte (central), Eingang Ost (east) |
| Not used, or not public                   | Halls A3, B5, B6; all other entrances       |

Elevators are not always close to stairs and escalators. Only one wheelchair lift connects the A halls with Eingang Mitte. The infodesk and cloakroom locations are not published yet.

## Source 1: c3nav

### 40C3 instance

Public since 2026-12-26 at `https://40c3.c3nav.de/`, with the same API and guest access as 39C3. The c3nav team was still adding details that day, so the data changes.

- **Georeference:** `/api/v2/map/projection/` gives a PROJ pipeline: UTM zone 33N (GRS80), minus a zero point (166910, 5946510), turned by −40.94°. With the meridian convergence of Hamburg in that zone, the map's +y axis points to **36.9°** from true north. The hall outlines from OpenStreetMap, put through this pipeline, agree with the bounds of c3nav's halls within about 1 m at the outer edges compared.
- **Levels:** 0 (0 m), 1 (7 m), 2 (10 m) and 3 (13 m), and in-between levels for stairs and escalators.
- **Still restricted for guests:** the geometry of buildings (0 of 112), spaces (0 of 181) and doors (0 of 663). As in 39C3, there are no walls and no room outlines.
- **Public:** 449 areas, 354 POIs, 2,519 obstacles, 343 line obstacles, 384 columns, 17 holes, 26 ramps and 557 stairs with geometry (counts of 2026-12-26). The location list has a representative point and whole-metre bounds for spaces too.
- **Hub:** assemblies, projects and rooms carry their Hub UUIDs as redirects. Here this includes the official lecture halls, unlike in 39C3.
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

### Permission

On 2026-12-26 the c3nav team confirmed to Shinigami92 that this app may redistribute the guest-visible 40C3 data, with attribution. No other terms were given. What follows from that here:

- The app credits c3nav next to OpenStreetMap wherever the map is shown, with a link to the c3nav map.
- The data is fetched while the web image is built. It is not in the repository.
- Only guest access is used. Data that c3nav restricts is not asked for and not reconstructed; the bounding boxes used as floors (below) are public.
- The permission is about 40C3. The 39C3 data stays a local development fixture that must not be committed or deployed.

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

## Source 3: Hamburg Messe und Congress (official website)

Checked 2026-12-15 on `hamburg-messe.de`.

### Hall plans

The downloads page (`/locations/downloads`, section "Hallenpläne") offers one PDF floor plan per hall and level, under `https://www.hamburg-messe.de/fileadmin/hmc/pdf/hallen-grundrisse/`:

- Halls: `hm_halle-a1_de_en.pdf` … `hm_halle-a4_de_en.pdf`, `hm_halle-b1-eg_de_en.pdf` and `-og` for B1–B4 (ground and upper level), `hm_halle-b5_de_en.pdf` … `hm_halle-b7_de_en.pdf`.
- Entrances: Mitte, Ost and Süd, each EG and OG; West has one plan.

They are **vector exports of the venue's CAD drawings** (DWG, dated 2022): walls, columns, stairs, elevators, toilets, gates ("Tor 1" …) with their positions, connections between halls, fire-safety equipment and Wi-Fi access points. A legend gives the floor load and the clear heights (Hall A4: 16.90 m under the beams, up to 23.10 m under the roof).

**They may not be used.** The title block of every plan says: "Diese Zeichnung ist unser Eigentum und darf ohne unsere Genehmigung weder vervielfältigt noch dritten Personen mitgeteilt oder zugänglich gemacht werden. (§1 des Urhebergesetzes)". The website states no other license. Geometry traced or derived from them must not be committed or deployed without written permission from Hamburg Messe und Congress GmbH. Like the c3nav tiles, they are fine for checking another source by eye, nothing more.

### Other material

- **Site plan** (`/fileadmin/hmc/relaunch26/img/locations/plans/Gelaendeplan_HamburgMesse_und_Congress_Download.jpg`): an illustration of the campus with halls, entrances (Mitte, Ost, Süd, West, Nord), gates, car parks and stations. Useful to check names and the hall arrangement; not to scale.
- **Conference room fact sheets** (PDF): conference areas A (with "Chicago", lecture hall 5) and B, one sheet per room.
- **CCH**: isometric JPGs per level (EG to 3. OG) and a room overview with one page per room (for example Foyer Z: 900 m², 3rd floor, clear height 2.25–6.00 m). No plans that can be measured, and 40C3 does not use the CCH.
- The hall list and room overview are loaded with JavaScript; the site-wide facts are 11 halls of 2,878–13,175 m², up to 17 m high, some on two levels.
- No CAD, SVG or 3D download, and no georeference.

Facts such as hall names, levels, heights and which gate connects which halls are not protected and can be recorded by hand.

## Source 4: Hamburg 3D city model (LGV)

The Landesbetrieb Geoinformation und Vermessung publishes 3D building models of the whole city: **LoD2-DE** (roof shapes from airborne laser scanning, footprints from ALKIS, heights ±1 m) and LoD1-DE derived from it, as CityGML 1.0. Other formats and excerpts are paid (`3d-info@gv.hamburg.de`). The textured city model in the Geoportal viewer is LoD3-based. None of them has interiors.

The INSPIRE catalogue record "INSPIRE HH Gebäude LOD 2" names the license **Datenlizenz Deutschland – Namensnennung 2.0** (attribution to Freie und Hansestadt Hamburg, LGV). Not yet confirmed from the record itself: its server refused the connection, and the LGV pages state no license. Coordinate system and the exact download URL are still to be checked (probably ETRS89 / UTM 32N, EPSG:25832).

Useful for: georeferenced hall outlines with real roof heights, as an alternative or check for the OSM footprints.

## 40C3 outline model

Built now, without anyone's permission, from sources that allow it (`packages/osm-adapter`, `pnpm venue:fetch --event 40c3 && pnpm venue:build --event 40c3`):

- **Outlines:** OSM ways of the halls A1–A4, B1–B7 and Foyer Ost ("Eingang Ost"), and seven roofed connectors between halls (`building=roof`), fetched by ID from the OSM API. ODbL 1.0: the app shows "© OpenStreetMap contributors" wherever the map is shown, and the generated model, a derived database, stays under ODbL.
- **Facts recorded by hand** (`events/40c3/venue-facts.json`, our own work): hall names, which halls have an upper floor (B1–B4 and Foyer Ost), clear heights, entrances by OSM node. From the Hamburg Messe hall list (`/locations/messegelaende/hallenuebersicht`), never traced from the plans.
- **Coordinates:** metres east and north of 53.561° N, 9.977° E (local tangent plane, `source.origin`), so the model can later be aligned with c3nav or the LGV city model.
- **Levels:** ground floor at 0 m and upper floor at 7.5 m. The upper floor's altitude is an estimate: only the ground floors' clear height (5.9 m) is published.
- **Spaces:** one per hall and level, with the slug `hall-a4` (ground floor) or `hall-b4-og` (upper floor), so schedule rooms can be mapped (`events/40c3/schedule-mapping.json`: since the c3nav overlay the mapping names c3nav's places, for example `access`; in the outlines alone, access is in A4, distribute and fork in B7, inspect on B4's upper floor).
- **Floors** are the outlines and flagged synthetic. Outlines that touch form one walkable area, so routes can cross walls. The A halls are connected with each other, the B halls with each other; OSM has nothing that joins A and B (the real link is the skywalk from B1's upper floor).

Missing in the outlines alone: walls, doors, gates, stairs, escalators, elevators; the smaller real upper floors; Eingang Mitte, Foyer Süd, Foyer West, the hall crossings and the skywalk; conference area A. Most of this now comes from the c3nav overlay; walls and doors do not.

## c3nav overlay

The 40C3 model is the outline model with c3nav's public content on top. `venueSource.c3nav` in `events/40c3/event.json` turns it on and names `events/40c3/c3nav-overlay.json`, which records by hand how the two maps fit together:

- **Coordinates:** c3nav's coordinates are taken back through its published projection to WGS84 and then into the outline model's frame. The model stays north-up, and "Use my location" keeps working.
- **Levels:** c3nav's level 0 is our `eg` and level 1 our `og`, with c3nav's altitudes. The other levels are appended to the model's list after these two. Friends' phones exchange a floor as its place in this list (`packages/positioning`, `wire.ts`), so a level must never be put between others; what is shown goes by the levels' `order`.
- **Halls:** c3nav's halls that are also in the outline model become our halls, with our outline and c3nav's label. Every other space keeps only its representative point.
- **Floors:** the hall outlines from OSM on the ground floor. Where nothing else exists, the public bounding boxes of some spaces listed by hand serve as floor (upper floors of the B halls, corridors, the skywalk). The rest are concave hulls around public features, as in the 39C3 fixture; a hull within 3 m of a hall is joined to it. Level 2 shows little more than a point per room, so its hull is coarser. All floors are approximations and flagged synthetic.
- **Stairs and escalators:** c3nav draws escalators as ramps on in-between levels; they count as stairs. Fire escapes are left out, so that no route uses them.
- **Slopes:** c3nav draws escalators, the stairs beside them and their handrails flat, at half height. The build turns them into slopes from floor to floor (`flights`, for drawing only; routes still go by `stairs`). Which end is up follows from the floor above (`packages/c3nav-adapter/src/flights.ts`): it covers the low end, or begins at the high one. Where it does not tell, the build warns, and `escalatorsUp` in the overlay file says it. Staircases without an escalator beside them turn halfway, and the data does not tell which of their two flights is the lower one: `staircases` in the overlay file says, by c3nav's space ID, where the first flight goes up to (`up`) and on which side it is (`first`). The build adds the landing. It warns about a staircase without such an entry, which stays a set of lines at half height, and about an entry whose staircase is gone. Read off the map and not checked on site: the lower flight in Hall B1 (space 421, a guess) and in Hall A1 to Level Z (1086, from the railings). Space 1017 in the east entrance has no entry, because c3nav shows no floor where it ends.
- **Elevators** are inferred from the location list as for 39C3 and are unconfirmed.
- **Hall details** drawn by hand (below) are left out of a build with the overlay, because they would show the same columns and stairs twice. `pnpm venue:build --event 40c3 --halls` adds them.

**Licences.** The hall outlines come only from OpenStreetMap and stay under ODbL; the content comes only from c3nav and is used by its team's permission. They are separate layers in one file, and the model's `source` lists each with its terms (`overlays`).

**Keeping it current.** Every build of the web image fetches the data again. An empty commit on `main` is enough to refresh the map, because the image build takes the commit as a build argument and does not reuse the cached download. If c3nav cannot be reached, the image build fails and the last version stays live. To build without c3nav, remove `c3nav` from `venueSource` in `event.json`.

## Hall details

Walls, gates, exits, columns, service blocks and points of interest of a hall, drawn by hand and simplified from the venue's plans (`events/<id>/halls/<drawing>.json`, schema in `packages/osm-adapter/src/halls.ts`). `pnpm venue:build` adds them to the outline model when the folder exists; with the c3nav overlay only when asked (`--halls`).

- **Frame:** metres, x to the right and y up as on the plan sheet. Two points of it are tied to nodes of the halls' OSM outlines (`anchors`); the build turns and moves the drawing onto the map and refuses it if its scale differs from the outline's by more than 3 %.
- **Walls** are straight segments with a width and height. Gates, doors and emergency exits are gaps in them, given as distances along the wall; each becomes a point of interest (`Gate`, `Door`, `Emergency exit`, `Passage` for openings to another hall or building). Routes can only pass walls through these gaps.
- **One drawing, several halls:** a drawing may cover several halls, as the venue's plans do; each point of interest belongs to the hall whose outline it lies in.
- **Blocks** are solid obstacles for service cores (toilets, stairs, offices); their points of interest sit just outside, where the doors are.
- **Holes** are openings in a floor (light wells, stair openings); **areas** name parts of a hall (lecture hall seating); **rooms** are named spaces that can be searched for.
- **Stairs and elevators** connect two floors (`connections`). Stairs are drawn on an intermediate level between the floors, which the build adds, as routing expects; escalators count as stairs. Elevators from the plans are marked unconfirmed: whether visitors may use them is not known.
- **A level of its own:** a drawing may add a level that sits on a floor, such as a mezzanine (`level`, with `floors` and `rooms`). It is shown with that floor, and routes to its rooms lead to the floor below them. Its altitude is estimated when the plan gives none.
- **Not included:** the event's own layout (assemblies, stages), and anything the plans do not show.
- **Not in the repository (for now):** the plans were shared with us privately for building our own models. Until publishing the drawn models is confirmed, `events/*/halls/` is ignored by git and exists only locally; builds work without it. The plans themselves are never committed or deployed.

Drawn so far:

- Hall A1, ground floor.
- Halls B1 to B4 and Foyer Ost, ground and upper floor, one frame for both: the plans match the OSM outlines within about a metre. The upper floor has the light wells over the escalators, the bridge to the A halls and lecture hall 4 in B4. Five stairs with escalators (B1, B2 twice, B4, Foyer Ost) and nine lifts connect the floors.
- Halls A2, A4 and B7, ground floor, from the venue's general hall plans (2020 to 2023) rather than this year's: outer walls, gates, service cores, toilets. Where the lecture halls sit inside A4 and B7 is not known yet.
- Not drawn: halls A3, B5 and B6, which 40C3 does not use, and conference area A (lecture hall 5 "modify" in "Chicago", on the 3rd floor of Eingang Mitte), for which no floor plan is available.

## Internal coordinate system

Implemented in `packages/venue-model` (`venueToWorld`, `worldToVenue`).

- **Venue coordinates:** metres on the horizontal plane, in the source's local frame, y pointing to "map north". For OSM outlines it is a local tangent plane around `source.origin`, x east and y true north. For c3nav it is the instance's own metric frame, drawn however the map was drawn; 39C3 has no WGS84 georeference and is not north-up (see "Where north is").
- **Altitude:** metres, in the source's reference (c3nav `base_altitude`; 39C3 ranges from 10.0 m on level -1 to 35.0 m on level 4).
- **Levels** are ordered by base altitude. c3nav intermediate levels (`on_top_of` set, for example "Level 0 → 1") have kind `intermediate`.
- **World space (Three.js):** x = venue x, y = up (altitude minus a scene origin), z = minus venue y. Map north points along -z.
- **Feature IDs:** c3nav locations (spaces, areas, POIs) share one ID space and become `c3nav:<id>`. Other features are prefixed by type (`c3nav:obstacle:<id>`, `c3nav:level:<id>`, …). c3nav holes have no ID and use their list index.

### Where north is

Compass headings and the "face north" button need to know where north is on the map. `compass` in `events/<id>/event.json` records it and is copied into the model:

- `mapBearing`: the bearing of the map's +y axis, degrees clockwise from true north. 0 for OSM outlines. c3nav can publish a projection (`/api/v2/map/projection/`). 40C3 has one, which the overlay uses, so its model stays at 0. 39C3 has none (`{"pipeline": null}`), so it is measured: **53°** for 39C3, from the angle between the CCH outline in OpenStreetMap and the c3nav ground floor (best fit 50–52°) and from a walk around the CCH comparing GPS with positions set on the map (55°). Only this angle is taken from the comparison, no geometry.
- `declination`: the magnetic declination at the venue, degrees east. Phones report headings from magnetic north; in Hamburg it is about 4° E.

A compass heading becomes a map heading by adding the declination and subtracting `mapBearing` (`compassToMapHeading`). The map opens, resets and "faces north" with true north at the top, whichever way the source was drawn.

## 39C3 development fixture

`pnpm venue:fetch --event 39c3 && pnpm venue:build --event 39c3` builds a venue model from the public 39C3 data:

- 11 levels, 523 areas, 2,366 obstacles, 638 columns, 1,015 stairs, 356 POIs and 609 aliases (Hub UUIDs and other redirect slugs).
- **Floors are synthetic.** Per level, the outlines of all public indoor features are sampled, clustered on a 6 m grid and wrapped in a concave hull (concaveman). Features in spaces flagged `outside` are excluded. These floors are flagged `synthetic: true`.
- **There are no walls and no doors.** They cannot be derived without the restricted layers.
- **Labels** come from the location list as well: 663 locations carry `effective_label_settings` (min/max zoom, font size) and an optional short `label_override` ("Gastro" for "Food Court D-G"). Zoom `z` means 2^z screen pixels per metre, as on c3nav's map.
- **Elevators are inferred**, not confirmed: elevator spaces from the location list at the same position (within 1 m) on several floors form one elevator. 39C3 gives Main Elevators 1–3 (Level −1 to 4), the Glass elevator (−1 to 2) and the Radisson Basement Elevator (−1 to 0); elevators with a single stop on the map are dropped. The point is the middle of the car, not the door. Some 39C3 elevators were locked or staff-operated during the event, so the app uses elevators only when the user allows them.

Use the fixture for developing the renderer, simulator and schedule mapping only. It is not a correct model of the CCH.

## Conclusions

1. **Walls and rooms are not possible from public data.** They are restricted in c3nav (40C3 too), OSM and the LGV city model only have hall outlines, and the venue's own detailed plans forbid reuse without permission.
2. **The c3nav team is the key source.** The 40C3 map is public, has a georeference and may be used ("Permission"). Still worth asking them (Fediverse, public chat or their assembly) for:
   - an OBJ export of 40C3 (`rendermap obj --permissions 0`), or read access to its base mapdata;
   - the routing graph (`GraphNode`/`GraphEdge` in `mapdata/models/graph.py`, with waytypes such as stairs, escalators and elevators), so that routes can be computed on the device. It is not in the public mapdata API, and the public routing API is server-side, which would leak start and destination.
3. **Ask Hamburg Messe und Congress** whether the hall plans may be used for a free, open-source event map (a static, simplified derivative: walls, doors, stairs, elevators). Their contact is in the plans' title block. Permission would allow a far better model than any public source.
4. **Without c3nav** the outline model still works on its own: OSM hall outlines with hand-recorded levels and heights.
5. **39C3 stays the development fixture:** same API and schema, different building.

## Not yet checked

- The LGV LoD2 license, coordinate system and download URL (see Source 4).
- Whether the upper floors drawn from bounding boxes match the real ones closely enough: compare on site.
