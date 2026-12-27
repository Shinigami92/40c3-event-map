# SPEC.md — 40C3 Social Map

## 1. Project Overview

Build an open-source, privacy-focused social indoor-positioning application for the 40C3 conference in Hamburg.

The application allows attendees to:

- Explore an interactive 3D map of the conference venue.
- Create an anonymous local identity without registration.
- Connect with friends using QR codes.
- Share their live location exclusively with accepted friends.
- See friends moving through the venue in real time.
- Control location-sharing permissions independently for every friend.

The application should make it easier for friends to find each other at a large conference without exposing their location to strangers or requiring conventional user accounts.

The project is initially intended for 40C3. It may be shut down after the event, but its architecture should allow reuse at future conferences, such as 41C3.

**The primary objective is a reliable, usable application for 40C3. Do not sacrifice delivery, privacy, or security for unnecessary features.**

---

## 2. Important Constraints

These constraints are non-negotiable.

### Distribution

- No Apple App Store distribution.
- No Google Play Store distribution.
- No Apple Developer Program membership.
- No organization membership or Apple approval process.
- No mandatory application installation.
- No native application requirement for the initial event.

The application must be accessible through a normal HTTPS URL.

Implement it as a Progressive Web App (PWA), optimized for mobile browsers.

Users should be able to open a QR code or link and immediately use the application.

### Platforms

| Platform            | Required functionality                                              |
| ------------------- | ------------------------------------------------------------------- |
| iPhone / iOS Safari | 3D map, identity, friends, foreground positioning, location sharing |
| Android / Chrome    | 3D map, identity, friends, foreground positioning, location sharing |
| Desktop browser     | 3D map, identity, friends, location sharing, manual positioning     |

The application must not promise reliable background location tracking.

Mobile browsers can suspend JavaScript, sensor processing, and WebSocket connections when an application is backgrounded or the device is locked.

Location sharing is therefore foreground-only for the initial release.

### Budget and infrastructure

- Prefer free and open-source dependencies.
- Keep infrastructure inexpensive.
- Use one small EU-based VPS initially.
- Avoid unnecessary managed services.
- No mandatory external analytics, tracking, or telemetry services.

### Open source

Publish the complete application source code on GitHub.

Keep deployment secrets, private keys, production credentials, and attendee data outside the public repository.

Choose an appropriate open-source license. AGPL-3.0 is a reasonable default if network-use modifications should also remain open source; MIT or Apache-2.0 are alternatives.

Document third-party asset and venue-data licenses separately.

### Camera and photography

At CCC events, photographing or filming people without consent is not acceptable. Photographing QR codes (on posters or on another attendee's screen) is fine.

- The camera is used **only** to decode QR codes.
- Camera frames are processed in memory on the device and are never stored, uploaded, or displayed after decoding.
- Stop the camera as soon as a code has been decoded or the scanner is closed.
- No camera-based positioning (ARKit, visual-inertial odometry, visual relocalization), and no photo or video features.
- Every flow that uses the camera must also have a camera-free alternative.
- iOS Safari does not provide `BarcodeDetector`. Use a maintained JavaScript decoder (for example zxing-js) that runs entirely on the device.

---

## 3. Product Scope

### MVP features

1. Interactive 3D venue map.
2. Anonymous local user identity.
3. QR-based friend connections.
4. Per-friend directional sharing permissions.
5. End-to-end encrypted location sharing.
6. Foreground-only location updates.
7. Real-time friend positions.
8. Manual positioning fallback.
9. PWA support for iOS and Android.
10. Desktop browser support.
11. Virtual venue and positioning simulator.
12. Automated integration and production smoke tests.
13. Link and short-code friend invitations, with in-person safety-number verification.
14. One device per identity. Linking further devices is not part of 40C3 (see section 9).
15. Event schedule on the map: locations show their current, upcoming and daily events (see section 6).
16. Last known position: friends see where someone was last, with the time, for a period the sender chooses (end-to-end encrypted, see section 11).

### Explicitly out of scope for 40C3

- Native iOS application.
- Native Android application.
- Reliable background tracking.
- App Store or Play Store distribution.
- Account recovery.
- Email, telephone, or password authentication.
- Public profiles or social feeds.
- Publicly discoverable attendees.
- Chat or messaging.
- Location history.
- Advanced indoor navigation and route planning.
- Hardware-based positioning infrastructure.
- Location QR checkpoints (posters at known positions used for calibration).
- Camera-based positioning of any kind.
- Linking devices to one identity, and the encrypted client-state sync between them (decided 2026-12-19, following the independent review; see section 9).
- Complex multi-event administration.

Do not expand the MVP without a clear reason and an explicit decision.

---

## 4. Recommended Technology Stack

Use a monorepo.

### Frontend

- Nuxt 4
- Vue 3
- TypeScript
- Three.js
- PWA support
- libsodium (for example `libsodium-wrappers`) or another vetted, maintained cryptographic library
- Runtime schema validation for all external input (for example Zod)
- Vitest
- Playwright

Use the browser Web Crypto API only for primitives it supports on every target browser (iOS Safari, Android Chrome, desktop browsers). Verify support before relying on Ed25519/X25519 in Web Crypto.

Use a mobile-first responsive interface.

The application should work well on typical iPhones, Android phones, and desktop browsers.

### Backend

- Rust
- Axum
- Tokio
- PostgreSQL
- SQLx
- WebSockets
- Serde
- Tracing

The backend is responsible for identity metadata, friendships, permissions, invitation management, and encrypted message delivery.

It must not need to decrypt location messages.

### Infrastructure

- Docker Compose
- Caddy or an equivalent reverse proxy
- PostgreSQL
- One EU-based VPS
- HTTPS and WSS

Redis is unnecessary for the initial single-instance deployment unless an actual requirement emerges.

### General engineering principles

- TypeScript strict mode.
- Rust stable.
- Pin dependencies and commit lockfiles.
- Prefer maintained libraries over custom implementations.
- Avoid unnecessary abstractions.
- Keep packages small and responsibilities clear.
- Use automated formatting, linting, and tests.
- Document architectural decisions as ADRs in `docs/ADR/`. Create an ADR whenever an architectural decision in this specification is changed.
- Use pnpm workspaces for the TypeScript packages and a Cargo workspace for the Rust crates.

Do not introduce a second backend language or additional infrastructure without a concrete benefit.

### Shared contracts between Rust and TypeScript

The backend is Rust and the client is TypeScript, so API and WebSocket contracts exist in two languages.

- Define REST DTOs and WebSocket message types once, in Rust, as the single source of truth.
- Generate the TypeScript types from them (for example with `ts-rs` or `typeshare`), or generate both sides from a shared JSON Schema.
- Commit the generated TypeScript and verify in CI that it is up to date.
- Validate every incoming message at runtime on both sides (Serde on the server, runtime schemas on the client).
- Never maintain hand-written duplicate type definitions on both sides.

---

## 5. Suggested Repository Structure

```text
40c3-social-map/
├── apps/
│   ├── web/                  # Nuxt 4 PWA
│   └── server/               # Rust Axum backend
├── packages/
│   ├── contracts/            # TypeScript contracts generated from the Rust definitions
│   ├── protocol/             # WebSocket message protocol
│   ├── crypto/               # Client-side cryptographic operations
│   ├── positioning/          # Position providers and positioning logic
│   ├── venue-model/          # Venue representation and coordinates
│   └── venue-3d/             # Three.js rendering components
├── events/
│   └── 40c3/
│       ├── event.json
│       └── scenarios/
├── venue-data/
│   └── 40c3/
├── infrastructure/
│   ├── docker-compose.yml
│   └── Caddyfile
├── docs/
│   ├── ARCHITECTURE.md
│   ├── SECURITY.md
│   ├── THREAT-MODEL.md
│   ├── CRYPTOGRAPHY.md       # E2EE protocol design (reviewed before implementation)
│   ├── PRIVACY.md            # User-facing privacy explanation
│   ├── POSITIONING.md
│   ├── VENUE-DATA.md         # Sources, licenses, coordinate system
│   ├── DATA-MODEL.md
│   ├── RUNBOOK.md            # Deployment, rollback, event-day and shutdown procedures
│   ├── DEVELOPMENT.md
│   └── ADR/
├── scripts/
├── .github/
│   └── workflows/
├── Cargo.toml                # Cargo workspace
├── pnpm-workspace.yaml
├── SPEC.md
├── README.md
└── LICENSE
```

Adjust this structure if there is a compelling engineering reason. Do not create packages merely to follow the example.

---

## 6. Venue Model and 3D Map

The 3D map is one of the application's central features.

It must represent the actual 40C3 venue at Messehallen Hamburg as accurately as available data permits.

### Venue data

Investigate available authoritative venue information before implementing the model.

Potential sources include:

- c3nav and its available map data.
- OpenStreetMap.
- Official venue floor plans.
- Publicly available architectural plans.
- Other legally usable venue data.

Do not assume that c3nav provides a complete 3D model or all required geometry.

Inspect the actual c3nav data and API before writing the adapter; never assume its data formats. The 40C3 site lists the c3nav assembly and its contacts: ask them about geometry exports and permission to reuse the data. Record every source, its license and reuse permission in `docs/VENUE-DATA.md`.

Build an adapter or import pipeline that converts available source data into a generic internal venue representation.

Keep source-specific import logic separate from the rendering engine.

Implementation status: two importers write the same venue model. `packages/c3nav-adapter` reads c3nav (the 39C3 development fixture). `packages/osm-adapter` builds the 40C3 outline model from OpenStreetMap hall outlines and hand-recorded facts (`events/40c3/venue-facts.json`), and puts the public content of c3nav's 40C3 map on top: areas, points of interest, obstacles, stairs, escalators, elevators, labels and Hub links (`docs/VENUE-DATA.md`, "40C3 outline model" and "c3nav overlay"). The c3nav team allowed this on 2026-12-26, with attribution. There are no walls and doors. The venue's own floor plans forbid reuse without permission.

### Generic venue representation

Support:

- Venue boundaries.
- Floors and levels.
- Rooms and areas.
- Corridors.
- Walls and openings.
- Doors.
- Stairs.
- Escalators.
- Elevators.
- Points of interest.
- Coordinate transformations.
- Floor-to-floor relationships.

All positioning, simulation, and rendering components must use a consistent coordinate system.

Document the coordinate system, units, origin, axis orientation, and floor elevations.

### 3D map functionality

Users should be able to:

- View the venue in 3D.
- Zoom and rotate the camera.
- Select floors.
- Show or hide individual floors.
- Use an exploded-floor view that separates levels vertically, so stairs, escalators and elevators remain understandable.
- Switch between overview and closer exploration.
- Select rooms and POIs (raycasting).
- See rooms and important areas.
- Read the names of rooms, stages, assemblies and other places on the map (labels can be switched off).
- Follow their own position in an over-the-shoulder view that turns with the phone (see "Follow view").
- See their own position.
- See the positions of friends.
- Identify the floor on which a friend is located.
- See approximate positioning accuracy.

Provide sensible camera controls for touchscreens and desktop input.

Implementation status, welcome screen: the map comes first. On the first visit a dialog of four short cards, one idea each and only what the screen does not show by itself (what the app is; floors and tilting the view; own position; friends and privacy), turned with Next and Back, the dots, swiping or the arrow keys, and skippable; the dialog keeps its height from card to card, so the buttons stay where they are. The position card acts at once: "Use my location" (where the map has a geographic origin) places the position from the phone's location and keeps it updated while the app is open, falling back to the placing bar with the reason when the location is unusable; "Tap my spot" starts placing (texts say "click" where the pointer is a mouse, and "this device", not "this phone"). Without an identity the friends card offers "Create my identity", which opens the Friends panel at its no-recovery warning, without the introduction before it; in an iPhone browser outside the installed app it points to installing first instead. The last card offers "Show me around" and "Done". "Show me around" dims the app and points at its real controls one by one (floors and view, search, talks, own position, friends, ⓘ), each with a short bubble; controls not on the screen are left out. It asks for no permission before a tap (the location permission comes with "Use my location"). Whether it was seen is kept on the device (`localStorage`); the ⓘ next to the title opens it again. The own position card offers "Walk mode" (the follow view), which is when the phone asks for motion and compass access. The follow view's bar is one line (status, Steps, Exit); its explanation shows above it until closed once on the device, and "?" shows it again; while it shows, the bar says only "Walk mode" and does not repeat it.

Implementation status: touch gestures follow common map apps. One finger pans. Two fingers pinch to zoom and move together to pan, keeping the map under the fingers; twisting turns the map once the fingers have turned more than 12°, so a pinch does not turn it by accident; sliding both fingers up or down together tilts it (0–80° from straight down) and then only tilts. With a mouse, the left button pans, the right button turns and tilts, and the wheel zooms towards the pointer. A tap may move up to 12 px with a finger (6 px with a mouse). "Show floors below" draws the lower floors see-through under the shown one; it is on from the start and has no effect on the lowest floor, and the level bar's toggles show a short text when tapped. On touch screens, actions that look like text links elsewhere ("What the server and friends can see") are drawn as buttons. On phones the level bar folds up (its last button) into a small tab with the current floor, at least as high as the header, animated, so more of the map shows; the device remembers it.

Implementation status, escalators: at 40C3 the escalators and the straight stairs beside them are drawn as slopes from floor to floor, with steps and handrails, on the floor they start on and on the one they lead to. Slope (30°) and the number of lanes are assumed. The three public staircases that turn (Hall B1, the Central Entrance and Hall A1 up to Level Z) are drawn as two flights with a landing; which flight is the lower one is recorded by hand. One staircase in the east entrance is still a set of flat lines between the floors, because the map does not show where it leads (docs/VENUE-DATA.md, "c3nav overlay").

Implementation status, layout: the view fits what it shows into the part of the screen that no panel covers. At the start and with "Reset view" that is the whole floor; a selected room, friend or own position is centred in that part instead of behind a panel. On phones the main buttons (Search, own position, Friends, Talks) are a bar at the bottom, within reach of the thumb, and the header is one line. A side panel takes the whole width there and hides the level bar; a card takes at most 45 % of the height and folds the level bar while it is open (its last button still unfolds it).

Implementation status, search: "Search" (or the `/` key) looks through friends, places and talks at once. Places match by name, group or slug; names that start with the words come first ("hall 1" lists Hall 1 and its parts before Hall 10), then names in which every word starts a word, then other matches, and of several places with the same name on a floor one is listed. Choosing a result (Enter chooses the first) shows it on the map with its card. The schedule keeps its own search, which lists every matching talk.

Implementation status, tapping the map: a tap selects what it hits, with two exceptions that had made halls hard to select. A part of a room without a name of its own (an "Assembly Area" in a hall), or one smaller than 16 px on the screen, selects the room it belongs to; bare floor inside a room's outline selects that room. Names on the map can be tapped like the place they name. Friends' markers carry their names (a small plate in the marker's colour, which opens the friend's card when tapped); place names keep out of their way. The header explains the dots: red for talks that are on, violet for talks within 30 minutes, green for points of interest.

Implementation status, own position from a place: a user who knows the name of the place they are at need not find their spot on the map. The card of a place, and that of a talk, has "I'm here" beside "Route here", also when it was opened from the search. "Choose a place", in the placing bar and on the position card, opens a list made only for this ("Where are you?"), which looks different from the search: it has the blue of the own position and "I'm here" on every row, says how many friends will see the new position, and before anything is typed offers the places around the last position or, without one, the large rooms of the floor shown. The position is set to the middle of the place, with the distance to its farthest corner as accuracy (10 m to 50 m; 20 m for a room without an outline), and the position card names the place until the position moves. A route that waited for the position starts from there, also after going back to tapping; closing the list drops it. In walk mode "I'm here" corrects the position and walk mode goes on. The position card says whether the position is only on this device or with how many friends it is shared.

Implementation status, Friends panel: friends come first. From the top: the header with "Add a friend", which stays in place while the panel scrolls as a whole; one line that says whether and with how many friends the user shares and how long the last position is kept, with "Stop sharing" next to it (the names and the setting for the last known position unfold from it; without a connection it says "Sharing paused"); connected and simulated friends as one list; the own name for friends; and "Your identity" as a closed disclosure with the note about recovery, the key fingerprint and deleting the identity. Each connected friend is a card with an arrow that shows it opens: a circle in the colour of their marker with their symbol or first letter (dashed for a last known position), the name, and below it where they are; "Show on map" comes first in the details. Friends who need the user (keys not checked, key changed) are at the top, then live, last known and offline ones, and ended or revoked friendships last; the order stays as it is while details are open. The panel is as high as its content; a friend's details scroll into view when opened.

Implementation status, colours and font sizes: `apps/web/app/assets/tokens.css` names them as CSS variables (`--color-…`, `--tint-…`, `--text-…`), and components use no literal values. One red means danger (text and borders), one means "now"; main actions, "Route here" included, share one blue, and cyan is the route. Lighter shades are mixed from the named colour (`color-mix`). The QR code stays black on white, and the 3D scene keeps its own palette, which the variables repeat where the page shows the same thing.

#### Follow view

- A button in the level bar switches to a third-person view: the camera is behind and above the own position and looks the way the user looks. It shows the own position's floor and follows it when the position moves. Pinch or the mouse wheel changes the distance; dragging up or down tilts the camera between 10° above the horizon (to see far ahead) and 75° (looking down). A one-finger drag locks to its main direction after 8 px, so turning and tilting do not mix.
- **Heading** comes from the device orientation sensors: the direction the phone points, which is its top edge when it lies flat and its back camera when it is held upright, blended in between, so lifting the phone does not turn the view. Android delivers absolute orientation (`deviceorientationabsolute`). On iOS `alpha` has an arbitrary zero and `webkitCompassHeading` only follows the top edge, so the app calibrates the `alpha` frame against the compass while the phone is roughly flat. `alpha` comes from the gyroscope: turns follow it at once, and the compass only corrects its drift slowly (time constant 30 s, after 5 s of quick alignment); compass readings more than 25° off are taken as disturbances and ignored unless they persist for 30 s. After a pause of more than 2 s (the page was in the background, where iOS may move the zero of `alpha`; 80° in a field test) the app aligns with the compass again if the two disagree. The sensors go on for two minutes after the view is closed, so that setting the position in between does not cost the direction: next to steel a fresh start takes over a wrong compass. In a walk along the CCH facade the compass swung 30–60° while the gyroscope kept the walking direction within 4° (median, 90 % within 17°); steps alone then ended 5 m from GPS after 150 m instead of 40 m. The map's north (`compass` in the event configuration, docs/VENUE-DATA.md) and the magnetic declination turn the result into a map heading. The heading is smoothed (time constant 0.15 s) and drawn as a beam in front of the own marker.
- iOS asks for permission (from the tap that starts the view). The sensors need HTTPS. Without a compass, or when access is denied, dragging sideways turns the view.
- **Correction:** the compass is often wrong indoors (steel structures) and the venue map need not be drawn north-up, so dragging sideways while the compass is active turns the view against it. What disturbs a compass belongs to the place, so the correction does not last: it holds for two minutes after the last drag and then fades out (time constant 30 s). It is kept in memory only. The bar shows it ("Turned 36° left by hand") with "Undo", because a drag is easily made by accident. In a field test the marker went about 35° off the walking direction, 44 m off after 82 m, while the plain compass would have ended within 8 m; a correction left over from earlier is the likely reason.
- **Walk mode goes on while the user looks elsewhere:** choosing another floor or "Reset view" only moves the camera away. Steps and rides still count, and the bar says "Walk mode is still on" with "Back to me" and "Exit". "Move me" shows the surroundings from above to tap the right spot and returns to the view afterwards.
- **Privacy:** the heading is only kept in memory while the view is on and up to two minutes longer. It is never stored, shared with friends or sent anywhere, and neither is the correction.
- The own position is still set manually, so the view turns with the user but does not move with them; walking needs real positioning (see "Real-world positioning").

### Visual requirements

Prioritize clarity and usability over photorealism.

The map should remain readable on mobile screens.

Use simple geometry and restrained visual effects.

Avoid unnecessarily expensive rendering techniques.

- Labels are HTML text over the canvas (crisp at any pixel ratio, cheap to lay out), only for the active floor. Which places get a label, from which zoom and how large comes from the venue data (c3nav's curated label settings). Labels that would overlap a more important one are left out, so the map gets more names as the user zooms in. Labels never take pointer input.
- WebGL2 as the baseline; WebGPU only as an optional enhancement.
- Render on demand: do not re-render continuously while the scene and camera are static.
- Decouple rendering from position updates; a position update moves a marker and must not rebuild scene geometry.
- Use instancing for repeated objects and keep draw calls low.
- Load floor geometry lazily; pre-generate venue geometry at build time where practical.
- No real-time shadows on mobile.

Aim for approximately 30 FPS on representative mobile devices, but prioritize stability and responsiveness.

### Event schedule

Locations on the map show what is happening there, based on the official schedule (Fahrplan) and the community schedule in the Hub.

#### Data sources (verified 2026-12-15)

| Source | Access | Content |
| --- | --- | --- |
| `https://api.events.ccc.de/congress/2026/schedule.json` (also `.xml`) | Public, no authentication | frab-compatible schedule. Merges the curated Fahrplan with several community schedules (for example Sendezentrum, Hackertours, Spätverkauf). Contains rooms with GUIDs, types, capacity and hall descriptions (for example "access" → "Hall A4"), and events with GUID, title, start, duration, room, track, language, speakers, abstract and URL. Has a `version` string. |
| `https://fahrplan.events.ccc.de/congress/2026/fahrplan/favorites/events.json` | Public | Slim event catalog (ID, slug, name, start, end, room). |
| Hub API v2 (`https://api.events.ccc.de/congress/2026/`, OpenAPI at `/congress/2026/openapi.json`) | Requires a personal Hub token for every endpoint | Assemblies, events, rooms, projects. Location fields are free text only. |

Use the public `schedule.json` as the primary source. Do not use the Hub API in the MVP, and never ask users for their Hub token or Hub account.

#### Fetching and privacy

- The backend fetches the schedule periodically (for example every 5 minutes, using conditional requests with `ETag`/`If-Modified-Since`). It validates and normalizes the schedule and serves it to clients as one static, cacheable document from our own origin.
- Clients always download the **whole** schedule and filter locally. The server must never learn which locations or events a user looks at.
- Clients do not contact external schedule servers directly; this keeps the CSP strict and avoids leaking user IPs to third parties.
- Cache the last schedule on the device (service worker or IndexedDB), so it works offline and when the backend is unavailable. Show the schedule version and when it was last updated.
- Do not load speaker images or event logos from external hosts in the MVP.

#### Mapping schedule rooms to venue locations

Schedule rooms have no coordinates, and Hub location fields are free text. However, c3nav imports Hub assemblies, rooms and projects (its `importhub` command) and registers each Hub UUID as a **location redirect slug**. These redirects are public (`/api/v2/mapdata/locationredirects/`).

Resolve each schedule room in this order:

1. **Manual override** from the event configuration (for example `events/40c3/schedule-mapping.json`).
2. **Room GUID** → c3nav redirect slug → c3nav location.
3. **Assembly GUID** of the room → c3nav redirect slug → the assembly's location (less precise, but on the right spot).
4. Otherwise the room is unmapped.

Verified with 39C3 data: steps 2 and 3 placed about 80% of all events (room GUID 50%, assembly GUID 30%). The remaining 20% came from five rooms, all of which existed in c3nav under readable slugs (for example `stage-h`, `sos-e`, `sos-d`). At 39C3 official stages were not imported from the Hub, so they needed manual entries. On the 40C3 map their room GUIDs resolve too; the manual entries stay as a safeguard and name the c3nav slugs.

Manual override entries:

- Key: the schedule room GUID (stable), with the room name kept for readability.
- Value: a venue-model location ID (a room, area or POI), preferably the c3nav location slug.
- The importer reports unmapped rooms and mappings to unknown locations. CI fails on mappings to unknown locations; unmapped rooms produce warnings, and their events are shown in a list without a map location.
- Never guess a mapping from fuzzy name matching without human review.

#### Map and UI behaviour

- Locations with a running event are highlighted on the map. Events starting soon (for example within 30 minutes) are indicated differently.
- Selecting a location shows:
  - the current event;
  - the next events;
  - the day's schedule for that location.
- Selecting an event shows its title, time, duration, language, track, speakers and abstract, plus a link to the official event page.
- An event list and search allow jumping from an event to its location on the map, including switching to the correct floor.
- All times use the event time zone (`Europe/Berlin`). Show cancellations and changed times when the schedule reflects them.
- Favorites, if implemented, are stored only on the device, or in the encrypted client-state blob (section 9). Never on the server in plaintext. Favorites are not part of the MVP.

#### Simulation and testing

- Use committed schedule snapshots as test fixtures.
- The simulator provides a configurable clock (for example "Day 2, 14:00"), so that "now" and "next" can be tested before the event.
- Test time-zone handling, events crossing midnight, overlapping events, unmapped rooms and schedule updates while the app is open.

#### Licensing

Check the reuse terms for schedule content (abstracts, speaker names) before release. Always link to the official event pages.

Implementation status: production shows the 40C3 schedule (Shinigami92 confirmed on 2026-12-26 that the app may use it; the feed is public). The web image fetches and normalizes it while it is built and serves it as a static file, so it is as current as the last push to `main` (`deploy/README.md`, "Refreshing the map and the schedule"). Fetching it periodically ("Fetching and privacy" above) is not built. Production builds always start with the live clock, before and after the event too.

### Routing

Added after the first spec: when a location is selected, the app can show a walking route from the user's own position to it.

#### Privacy

- Routes are computed on the device. Start and destination are never sent to our server, to c3nav or to any other service.
- c3nav has a routing API, but it is server-side (`POST /api/v2/routing/route/` with origin and destination). It must not be used: it would reveal where the user is and where they are going.
- Routing uses the own position only (manual for now; later any `PositionProvider`). Routes to friends are out of scope until the friends feature exists, and would then use only positions the friend shared, on the device.

#### Routing graph

- c3nav's own routing graph (`GraphNode`/`GraphEdge`) is not public. Ask the c3nav team for it together with the other data (see docs/VENUE-DATA.md).
- Until then the app builds a navigation grid from the venue model: walkable = floor area minus obstacles, columns, holes and line obstacles, in 0.5 m cells per floor.
- Floors are connected where staircases are: stair lines on an intermediate level are clustered into staircases, and each connects the floor it sits on with the first floor above the intermediate level. That need not be the next one: at 40C3 the stairs "Level 0 → 1" pass the mezzanine "Z".
- Elevators connect every two of their stops (one ride, no change in between). Riding costs the expected wait (45 s) plus 1.5 s per metre of altitude, weighed at walking speed.
- A* (8 neighbours, no corner cutting) with line-of-sight smoothing. Start and destination snap to the nearest walkable cell within 15 m. Closed-off pockets under 25 m² (gaps between tables, a booth without an opening in the data) do not count as floor, so nothing snaps into a place no route leaves.
- Climbing costs extra (6 m equivalent per metre of altitude), so routes prefer staying on one floor.
- The time estimate assumes 1.2 m/s plus 4 s per metre climbed.

#### Step-free routes and elevators

- **Step-free** (option): no staircases, and the stair lines drawn on a floor block the way like walls, so the route goes around steps (for example to a ramp). Floors change only by elevator.
- **Use elevators** (option, off by default): elevators are only used when the user allows them, with or without step-free, because they are unconfirmed and may be locked. Without it, a step-free route to another floor fails with a hint that elevators may help.
- Both options are an accessibility preference stored on the device (`localStorage`), never sent anywhere.
- A route that uses an elevator says so and warns that it may be locked or staff-operated; a step-free route warns that small steps may be missing from the data.

#### Known limits with public data

- No walls or doors: routes can cross walls. The UI labels such routes as approximate whenever the floors are synthetic.
- 40C3: level 3 (lecture hall "modify") is reached only by elevator in the public data (2026-12-26). A route that fails without elevators says that allowing them may help.
- Elevators are inferred from the public location list (elevator spaces at the same place on several floors) and are unconfirmed: the stop point is the middle of the car, not the door, and elevators may be locked or staff-operated (several were at 39C3). At 40C3 escalators count as stairs, in both directions, because the data does not say which way they run; fire escapes are left out. In the 39C3 fixture escalators are not in the graph.
- Steps within a floor are known only where the data draws stair lines; small steps and thresholds may be missing.
- Areas that are closed at certain times (backstage, sleeping areas) are not known to the router.

#### UI

- "Route here" on a location card and on an event. Without an own position, the app starts placement first, showing the whole floor to tap on, and continues with the route afterwards. A new route shows its part on the own floor; its destination stays marked on the map.
- The route is drawn on each floor it uses; the level buttons mark those floors. At a staircase an arrow points up or down, and a ring marks the arrival on the next floor.
- A route panel shows the distance, the time estimate, the number of staircases and elevators, the step-free and elevator options, and the steps ("Walk 65 m on Level 0", "Take the stairs up to Level 1", "Take Main Elevator 3 up to Level 3", …). Steps name up to two prominent places a walk passes ("Walk 60 m on Level 0 via Gastro and Dancing_Plague") and the place where a staircase starts ("Take the stairs near Ball Pit up to Level 1"). The places are the labelled ones from the venue data, ranked by how early the map shows them; places at the start or end of a walk are left out. This runs on the device like the rest of routing. Tapping a step shows that part of the map. On phones starting a route closes the card, and the panel shows the first step and how many follow until it is unfolded.
- The route updates when the own position changes and ends with ×. When a friend it leads to is no longer in the friend list, the panel says so by name and offers "End route".

---

## 7. Positioning Architecture

Indoor positioning must be abstracted behind a common interface.

Implement a `PositionProvider` abstraction.

At minimum, provide:

```ts
interface Position {
  x: number;
  y: number;
  floorId: string;
  accuracyMeters: number;
  timestamp: number;
}

interface PositionProvider {
  start(): Promise<void>;
  stop(): Promise<void>;
  getCurrentPosition(): Promise<Position | null>;
  onPositionUpdate(callback: (position: Position) => void): () => void;
}
```

The exact interface may be adjusted to fit the implementation.

### Position providers

Implement:

1. `RealPositionProvider`
   - Uses available device sensors and positioning capabilities.
   - Handles browser permission requirements.
   - Handles sensor availability and lifecycle.
   - Must not assume that every browser exposes identical APIs.

2. `SimulatedPositionProvider`
   - Generates synthetic movement and positioning data.
   - Uses the same positioning pipeline as real devices.

3. `ManualPositionProvider`
   - Allows the user to select and adjust their position on the map.
   - Works without device sensors.
   - Provides a clear indication that the position is manually set.

### Real-world positioning

Investigate realistic options available in mobile browsers:

- Device orientation.
- Accelerometer.
- Gyroscope.
- Step detection or pedometer capabilities where available.
- Sensor fusion.
- Pedestrian dead reckoning (PDR).
- Map matching against walkable venue geometry.
- Manual calibration and correction.

Browser sensor APIs may require explicit user permission, HTTPS, and foreground execution.

Do not assume that iOS and Android provide identical capabilities.

Do not assume that GPS or browser geolocation will provide useful indoor positioning.

#### Device location (implemented, on request)

- While placing the own position, "Use my location" asks once the browser for the device's location (Geolocation API, through VueUse `useGeolocation`, high accuracy). It takes the most precise reading within about 15 seconds of the first one, stopping early at ±10 m, and shows the best accuracy so far while it waits (the first reading is often rough: in a field test ±21 m, then ±4 m after 10 s). It never uses a remembered reading.
- The reading is turned into venue coordinates on the device, with the outline model's geographic origin; the 39C3 fixture has none, so the button is not offered there. It goes on the floor shown, because the location service does not know floors.
- A reading is refused when it claims to be less precise than ±50 m (the largest accuracy a position set by hand can have) or lies more than 250 m from every floor; the user is told why and taps instead. Indoors, refusals are expected.
- The position is labelled "from your phone's location" with its age and becomes "possibly outdated" after 30 minutes, like a manual one. Steps, Move and confirming work as for a manual position.
- "Use phone location" on the position card (a switch; the card is marked "live" while on) keeps reading the location while the page is visible (never in the background), until switched off. Each reading passes the same checks; a refused one leaves the position where it is and the card says why. A reading replaces an earlier reading, but a position the user confirmed or that steps moved only when the reading is at least as precise, so steps take over where the location is poor and the location takes over again as steps drift. Placing the position by hand switches the updates off.
- The browser asks for permission on first use. Latitude and longitude stay in memory only until they are converted; they are never stored or sent. The device's location service (Apple, Google) works out the location, as for any map app.

#### Dead reckoning from steps (implemented, in the follow view)

- While the follow view is on, the accelerometer (`devicemotion`, acceleration including gravity) is used to count steps: the magnitude is smoothed (about 3 Hz), the gravity baseline removed, and each swing above 1 m/s² that falls back below the baseline is a step, at least 280 ms after the previous one. A single jolt is not a step: the first one only counts once a second follows within 2 s. Step length follows Weinberg (0.45 · swing^¼, clamped to 0.35–1 m).
- Each step moves the own position one step length in the direction of the view (compass plus the user's correction), on the same floor. Map matching: a step into a wall, a tall obstacle or off the floor keeps only the part along the wall (navigation grid); a position placed on an obstacle may walk off it. Tables and other obstacles up to 1.3 m and columns do not stop steps (they do stop routes): they are smaller than the error of the position. A user who walks on for 2 m head-on against something is past it, and the position goes on behind it (up to 8 m, never off the floor).
- The accuracy grows by 10 % of the distance walked. The position is labelled "moved by your steps" with the time since the user last set or confirmed it; it becomes "possibly outdated" 30 minutes after that fix, however recently the last step was. Confirming makes it a manual fix again; placing it again starts a new fix with the default accuracy.
- **Escalators:** getting on and off changes the vertical speed, which the accelerometer shows (`RideDetector`: at least 0.09 m/s one way where the user stops walking, the opposite way where they walk on, 10 to 120 s apart). If a staircase of the map fits (its start within 25 m, its direction within 50° of where the user looked), the follow bar asks "Did you just ride up to Level 1?". "Yes" sets the position to the end of that staircase plus the steps since, ±8 m, as a fix by hand; without an answer the question goes away after two minutes. It asks because friends see the floor too and the thresholds come from one walk with four rides (one phone, held in the hand, standing on the escalator). A fifth ride, on another day, was found too, and none was invented in 32 minutes of recordings.
- **Elevators:** the car starting and stopping shows in the same way, but stronger, and while the user stands still (`LiftDetector`: at least 0.5 m/s; the speed added up gives the height, which has to match the floors within 40 %). If an elevator of the map within 25 m leads to a floor that far up or down, the bar asks "Did you just take the elevator down to Level 1?", with the same rules as for escalators. This rests on a single recorded ride (3.9 m measured, two floors of 3 m apart) and no false ones in the same 32 minutes.
- Not detected: walking on an escalator, stairs (browsers have no barometer, and the altitude of the location service did not follow a floor change), or walking with the phone pointing elsewhere than the walking direction. The user moves the position by hand then. A "Steps" switch in the follow view turns walking off.
- iOS asks for motion access from the tap that starts the follow view. Accelerometer samples are only used for counting and never stored or sent; only the resulting position is kept, as before.

Excluded for the MVP:

- Camera-based positioning (see "Camera and photography" in section 2).
- Location QR checkpoints. They would require someone on site to place posters and organizer permission, and posters can be copied or moved to fake positions.

Calibration is done manually on the map.

### Accuracy

A target of approximately 1–5 meters is desirable, but must never be presented as guaranteed.

The actual accuracy depends on available sensors, calibration, device hardware, and environmental conditions.

Display uncertainty rather than pretending that a position is exact.

Use a visible accuracy radius or another understandable representation.

If positioning becomes unreliable, indicate this to the user.

### Manual fallback

Manual positioning is a mandatory MVP feature.

Users must be able to:

- Select their current floor.
- Tap the map to set their approximate position.
- Adjust their position manually.
- Continue sharing that position with friends.

If automatic positioning fails at the event, the social experience must remain usable.

Implementation decisions (manual positioning):

- The user enters placement mode ("Set my position", "Me" on phones, or "Tap new spot" on the position card), picks the floor with the level buttons and taps the map. Taps outside the known floor outline are accepted near the level but flagged, because floor outlines may be approximate.
- Accuracy is chosen by the user in steps between 2 m and 50 m (default 5 m) and drawn as a circle.
- A manual position is labelled "set manually" everywhere it is shown, with its age (a position moved by steps: "moved by your steps", with the age of the last manual fix). After 30 minutes without confirmation it is shown greyed out as "possibly outdated" and the user is asked to confirm or move it. Friends must see the same age and status once sharing exists.
- The current manual position is kept in memory and in `sessionStorage` (current value only, no history), so a reload of the same tab keeps it and closing the tab forgets it. Stored positions older than two hours are discarded.

---

## 8. Virtual Development and Venue Simulation

This is a core architectural requirement.

The developer might not be physically present at Messehallen before or during development.

The complete application must therefore be testable in a virtual 40C3 environment.

Simulation is not an optional debugging feature. It is an essential part of the development and validation workflow.

### 8.1 Virtual venue

Use the actual venue model and coordinate system.

The simulator must support:

- Multiple floors.
- Rooms and corridors.
- Walking paths.
- Floor transitions.
- Stairs.
- Escalators and elevators.
- Stationary attendees.
- Moving attendees.
- Different walking speeds.
- Changes of direction.
- Multiple attendees moving independently.

### 8.2 Simulated positioning

The simulator must generate realistic positioning data.

Support configurable:

- Position noise.
- Accuracy radius.
- Position drift.
- Delayed updates.
- Missing readings.
- Temporary sensor loss.
- Sudden position corrections.
- Different update frequencies.

Simulation should be capable of reproducing both ideal and problematic positioning behavior.

### 8.3 Multi-user simulation

Allow multiple independent simulated attendees.

Each simulated attendee should have:

- An independent identity.
- Independent cryptographic keys.
- Independent position.
- Independent movement behavior.
- Independent friend relationships.
- Independent sharing permissions.

Use synthetic identities and synthetic keys only.

The simulator must exercise the real application flow wherever possible.

It must not bypass:

- Identity management.
- Friendship establishment.
- Permission checks.
- Encryption.
- WebSocket communication.
- Location message validation.
- Frontend rendering.

### 8.4 Network simulation

Support configurable network conditions:

- Latency.
- Jitter.
- Packet loss.
- Delayed messages.
- Duplicate messages.
- Temporary disconnections.
- Reconnection.
- Server unavailability.

This must allow realistic testing of mobile-network conditions.

### 8.5 Repeatable scenarios

Provide predefined scenarios, including:

1. Two friends meeting in a corridor.
2. A group of five moving between floors.
3. One stationary attendee while another moves around them.
4. Two friends with different directional sharing permissions.
5. An attendee losing connectivity and reconnecting.
6. An attendee moving through a stairwell.
7. An attendee using an elevator.
8. Temporary positioning failure and recovery.
9. Multiple groups moving independently through the venue.
10. An attendee stopping sharing while other friends remain connected.
11. An attendee with two linked devices: a phone that shares its location and a laptop that only views (not for 40C3, see section 9).
12. Two attendees becoming friends through a link invitation, staying unverified (no location exchange) until they confirm the safety number.

Scenarios must be deterministic when supplied with the same random seed.

Provide controls to start, pause, resume, reset, and accelerate simulations.

### 8.6 Simulation interface

Provide a development-only panel that allows the developer to:

- Create simulated attendees.
- Remove simulated attendees.
- Select predefined scenarios.
- Select an individual attendee.
- Manually move an attendee.
- Change movement speed.
- Pause or resume movement.
- Simulate positioning problems.
- Simulate network problems.
- Inspect position and floor.
- Inspect accuracy.
- Inspect connection state.
- Inspect sharing permissions.

The simulation panel must not be available in production builds.

### 8.7 Production testing without venue access

Before the event, it must be possible to validate the production deployment remotely using synthetic clients.

Implement:

- Automated production smoke tests.
- Synthetic multi-user integration tests.
- WebSocket connection and reconnection tests.
- Encryption integration tests.
- Authorization tests.
- Venue model validation.
- Mobile browser tests.
- Health checks.
- Operational diagnostics.

The deployed production application must be tested with synthetic identities before real attendees are invited.

### 8.7a Implementation status

- `packages/simulator` implements the virtual venue (8.1, on the venue model and the on-device routing graph), simulated positioning (8.2), and the deterministic scenarios 1 to 10 and 12 of 8.5. Scenario 7: an attendee can have route options (step-free, elevators allowed) and then waits for the car and rides it, for the times the route estimates; it needs a venue model with elevators. Scenario 12: an attendee becomes a friend by link (unverified: listed, but nothing arrives, neither presence nor positions) and later compares the safety number; in the real-server mode the friendship goes through the `dev-auth` routes, the invitation flow itself is covered by the identity package's tests against the server. Scenario 4 uses the model of the server: each attendee shares with this device or not, precisely or approximately, with or without a last known position, and this device views them or not. The development panel (8.6) is only in development builds; production builds do not contain the code.
- Network simulation (8.4): each device has a connection with latency, jitter, packet loss and duplicates. Connections are modelled as WebSockets over TCP: in order, with packet loss turning into retransmission delay; messages are lost only when a connection drops. Devices (attendees and this one) go offline and reconnect with exponential backoff; the server can crash (losing presence and held positions) and come back.
- Messages pass either through a **model** of the server (authorization conditions 4–6, presence TTL, maximum message age and sequence check, held last known positions with the sender's retention, presence and held-position sync on connect; deterministic, any speed) or, in the real-server mode, through `apps/server` itself (§8.3): every attendee and this device get a synthetic identity (`dev-auth`) and their own WebSocket client, in real time. In that mode simulated positions travel **unencrypted** in the envelope's ciphertext field (synthetic data only, development builds and `dev-auth` servers only), so that the simulator can run hundreds of attendees without keys for each; the app's own feed encrypts (§12). Network conditions are those of the local connection, and server crashes are tested by restarting the process. `pnpm test:server` runs this path automatically.
- `apps/server` implements the relay side of §11–13 without cryptography: authorization conditions 1–6, envelope checks (version, sender and session binding, age and clock skew, retention bound, the exact length of an envelope's ciphertext), per-session sequence numbers, a rate limit, presence with TTL, held last known positions in memory, global stop and immediate revocation, and the directional permissions of §11 over HTTP. The server cannot verify an envelope: its signature is inside the ciphertext (§12). It stores the signed location keys (`PUT /location-keys`), checks their signature and hands them to friends verified on both sides. Identities register and sign in by challenge-response (§9) and become friends through invitations (§10); with `DATABASE_URL`, identities and friendships with their permissions are kept in PostgreSQL (§14), otherwise in memory only. The development-only `dev-auth` identities are never stored.
- Production testing (8.7): `pnpm smoke <app URL>` checks a deployment with synthetic identities and the app's own client code (static app and its security headers, health and readiness, CSRF and origin checks, registration, a QR friendship, location keys reaching the friend, an end-to-end encrypted envelope that the friend opens and a stranger does not get, reconnecting to a held position that still opens, revoking), then deletes them. What the envelopes carry is no place at all. `pnpm load-test` runs many synthetic clients in groups of friends against a release build with `dev-auth` (local or staging, never production) and reports delivery, latency and the server's memory and CPU (`packages/synthetic`, docs/RUNBOOK.md). Its envelopes are random bytes of an envelope's exact length: the relay cannot tell the difference.
- Not yet possible: 11 (linked devices).

### 8.8 Simulation limitations

Simulation can validate application behavior, networking, encryption, permissions, rendering, and positioning algorithms against synthetic inputs.

It cannot prove real-world indoor positioning accuracy.

Do not use simulated accuracy results as evidence of actual venue performance.

Clearly distinguish simulated positions from real positions in development.

---

## 9. Anonymous Identity

There must be no conventional registration process.

Users create an identity locally on their device.

### Requirements

- No email address.
- No telephone number.
- No password.
- No real name.
- No social login.
- No mandatory profile information.
- No account recovery.

### Identity creation

On first launch:

1. Generate a random identity ID with a cryptographically secure random generator.
2. Generate an identity signing key pair (Ed25519).
3. Generate an encryption key pair (X25519).
4. Store the private keys locally.
5. Register the public keys with the backend.

A display name and an avatar are optional. They are visible only to accepted friends and must never be required. Avatars are chosen from presets or generated (for example from the key fingerprint). No photo uploads. Users can also assign a local label to each friend, which never leaves their device.

The server knows an identity only by its random ID and public keys. Display name and avatar are **never stored on the server in plaintext**. After a friendship is established, each client sends its profile end-to-end encrypted to that friend (same encryption as location messages). The server keeps only the latest encrypted profile per friend pair, so that the friend's other devices and later reconnects receive it, and deletes it when the friendship ends.

Implementation status: built as in `docs/CRYPTOGRAPHY.md` ("Profile"). Friends panel → "Your name for friends": a name of up to 40 characters and one of 16 preset symbols, both optional, kept on the device (`localStorage`). The device seals them once for each friend verified on both sides, to that friend's location key, signed inside the ciphertext, always 276 bytes (`packages/crypto/src/profile.ts`), and uploads them with `PUT /profiles`. The server keeps the latest per pair in memory only, not in the database: after a restart the devices send theirs again when they next load the friend list. The friend's device checks the signature against the pinned key, takes only a higher version than the one it has, validates the name (length, normalization, no control, direction or invisible-only characters) and keeps it with the pinned keys. The name the user gave a friend comes first; without one, the friend's own name is shown. The app warns when a friend's display name is, written alike, another friend's name too. Not built: generated avatars.

### Local key storage

- Never upload private keys or send private key material to the backend.
- Never write private keys to logs or error reports.
- Prefer non-extractable Web Crypto keys where the selected primitives support them on all target browsers.
- Otherwise store key material in IndexedDB. Never store keys or session credentials in `localStorage`.
- Account for browser storage being cleared or evicted (for example by iOS storage eviction for sites not added to the home screen), and explain this to the user.

### No recovery

If a user loses their local identity and keys, their identity is permanently lost.

There is no email, phone, password, administrator or server-side key-backup recovery.

For 40C3 an identity lives on one device only (see "Linked devices"), so losing that device or its browser storage loses the identity.

Before identity creation is finalized, the UI must explain this, and the user must explicitly acknowledge that losing local data means creating a new identity and reconnecting with friends.

### Linked devices

**Not for 40C3** (decided 2026-12-19, following the independent review): one device per identity. Without linking there is no client state carrying private location keys, so location keys keep their forward secrecy (docs/CRYPTOGRAPHY.md), and the identity keys never have to be copied. The design below stays for a later event.

A user can use the same identity on several devices, for example an iPhone and a Mac.

For the MVP, linking **copies the identity keys** to the new device. Per-device keys signed by the identity key are a possible later improvement (see "Known limitations" below).

#### Linking flow

The new device displays a QR code and an existing device scans it. This also works when the new device is a laptop: the phone scans the laptop's screen.

1. On the new device, the user chooses "Link to an existing identity". The new device generates an ephemeral X25519 key pair and requests a short-lived pairing session from the server (about 2 minutes, single use).
2. The new device displays a QR code containing the pairing ID and its ephemeral public key. It also displays a short pairing code for the camera-free path.
3. On the existing device, the user opens "Settings → Devices → Link a new device" and scans the QR code (or types the pairing code).
4. Both devices display a short confirmation code derived from both ephemeral public keys. The user confirms on both devices that the codes match; a mismatch aborts the linking.
5. The existing device encrypts a transfer bundle for the ephemeral public key and sends it through the server. The bundle contains:
   - the identity keys;
   - the pinned friend fingerprints and verification states;
   - local friend labels and per-friend settings.
6. The new device decrypts the bundle, stores the keys locally and authenticates with the normal challenge-response protocol. The pairing session is destroyed.

Requirements:

- The server only relays ciphertext; it can never read the transfer bundle.
- Identity keys must never travel inside a URL, a link or a QR code.
- The camera-free path must use the same confirmation-code check as the QR path.
- Linking can only be started from the dedicated Devices screen. The friend-invitation scanner must reject linking QR codes, and the linking scanner must reject invitation QR codes.
- Before sending the bundle, the existing device shows a clear warning: "This gives the other device full control of your identity. Only continue if it is your own device."

#### Sync between linked devices

Pinned fingerprints, labels and per-friend settings change after linking (for example, when a friend is added on the phone). Sync them through an **encrypted client-state blob** stored on the server:

- Encrypted and signed with the identity keys, so the server can neither read nor forge it.
- Versioned with a monotonically increasing counter. Clients reject older versions, so the server cannot hide a key change by serving an old copy.
- Merged per friend; on conflicts, the newer change wins.

Friendships and permissions that the server already stores as metadata do not need to be in the blob, but pinned fingerprints and verification states must be, because the server must never be trusted for them.

#### Location with multiple devices

- Each device has its own device ID, session and presence.
- Each device has a "share my location from this device" setting. It is on by default for the first device and off for linked devices.
- If several devices of the same identity share, friends see one marker based on the most recent fresh update.

#### Known limitations

- Because linked devices hold the same keys, a lost or stolen linked device cannot be revoked individually. The only remedy is to create a new identity and ask friends to remove the old one. Document this in `docs/PRIVACY.md` and in the linking warning.
- The server learns how many devices an identity uses.

### Authentication protocol

Use challenge-response authentication with the identity signing key:

1. The client requests an authentication challenge.
2. The server generates a short-lived, single-use random nonce.
3. The client signs the nonce (bound to a fixed context string and the server origin) with its private signing key.
4. The server verifies the signature against the registered public key and invalidates the nonce.
5. The server issues a short-lived session credential.

Requirements:

- Hold the session credential in a `Secure`, `HttpOnly`, `SameSite` cookie.
- Protect all state-changing requests against CSRF.
- Authenticate the WebSocket handshake with the same session.
- Never use a permanent bearer token stored in `localStorage`.
- Challenges must expire quickly and must not be replayable.
- Sessions must expire and be revocable.

Implementation status: built as specified in `docs/CRYPTOGRAPHY.md` ("Authentication"; independently reviewed 2026-12-19). `packages/crypto` builds and signs the messages (Web Crypto Ed25519 and X25519), `packages/identity` keeps the keys in IndexedDB and registers or signs in, and the server (`apps/server/src/auth.rs`) verifies with `ed25519-dalek` (`verify_strict`). Shared test vectors (`packages/crypto/test-vectors/v1.json`) are checked on both sides. Challenges last 60 s and are consumed by the first attempt; the `__Host-session` cookie expires after 24 h, or 2 h without use; state-changing requests need an allowed `Origin` and the `X-Event-Map: 1` header. The server still keeps identities in memory only: after a restart the app registers its identity again with the same keys.

---

## 10. Friend Connections

Friends connect using QR codes.

There must be no public user directory or attendee discovery.

### Invitation flow

Key verification must work in **both** directions. If only B scans A, then A receives B's public key from the server, and a malicious server could substitute it. The flow therefore requires a scan in each direction:

1. User A opens the friend invitation screen.
2. The application creates a short-lived invitation on the server.
3. User A displays a QR code containing the invitation token and A's public-key fingerprint.
4. User B scans A's QR code. B's client fetches A's public keys and checks them against the scanned fingerprint.
5. User B accepts: B's client pins A's keys and confirms. Only then does the server reveal B to A; redeeming alone tells the inviter nothing about who opened the code or link.
6. User B's client displays a response QR code containing B's public-key fingerprint and a reference to the invitation.
7. User A scans B's response QR code. A's client fetches B's public keys, checks them against the scanned fingerprint, pins them and confirms.
8. The friendship becomes active, and sharing follows the default and per-friend permissions.

### Link and short-code invitations

Users can also invite friends without a camera:

- **Link:** User A shares an invitation link through any channel (a messenger, email, etc.).
- **Short code:** User A reads out or shows a short code, which User B types in.

A friendship created this way is **unverified**, because the link or code passed through a channel that may be untrusted. Both clients display a safety number derived from both public keys, as in established messengers. The users compare it in person (on screen or read aloud) and both confirm. Until then:

- No locations are exchanged.
- The friend is clearly marked as unverified.

The same safety-number check is also the fallback when a second QR scan is impractical.

Short codes need enough entropy to resist guessing within their lifetime (at least about 40 bits, for example 8 base32 characters), and code redemption must be strictly rate-limited.

Implementation status: built as in `docs/CRYPTOGRAPHY.md` ("Friend connections"). Friends → Add a friend shows a QR code, an 8-character Crockford base32 code (`ABCD-EFGH`) and a shareable link, or scans with the in-app scanner (the browser's `BarcodeDetector`, otherwise jsQR; the camera image stays on the device). Each client pins the other's keys in IndexedDB with a local name; the friend list shows the verification state and the key fingerprint, warns when the server reports a different key, and removes friends. A friend added by link or short code is verified by a safety code: each of the two scans a QR code on the other's phone, a hash of both key fingerprints that names neither, and the app compares all of it (`docs/CRYPTOGRAPHY.md`, "Link or short code"). The safety number is there for when no camera works. While a friendship waits for the other side (to join, or to check the keys), the list asks the server again every 3 s while the page is visible, so "Verified" appears without reopening the panel. The server (`apps/server/src/friends.rs`) keeps invitations, friendships and verifications in memory only. Friends verified on both sides exchange positions, end-to-end encrypted (§12); a verified friend's row in the list says where they are.

### Scanner and URL rules

- Put the invitation token and fingerprint in the URL fragment (`#…`), so they never appear in HTTP requests, proxy logs or `Referer` headers. The client submits the token through the API.
- Use an in-app QR scanner. On iOS, the system Camera app opens links in Safari, whose storage is separate from the Home Screen PWA (see section 17).
- If an invitation link opens in a browser context without an identity, do not silently create a new identity. Explain that the identity may live in the installed app, and show the short code so the user can enter it there.

### Invitation requirements

- Cryptographically random, single-use invitation tokens.
- Expiration after approximately five minutes.
- Invalidated immediately after use.
- Only a hash of the token is stored on the server.
- Rate-limited creation and redemption.
- Never put private keys, persistent account secrets or a permanent account identifier in invitation URLs or QR codes.
- Users can regenerate an invitation at any time.

Scanning a QR code must never by itself establish a friendship or grant location access, and no location may be exposed during the invitation process. Opening an invitation link must not act by itself either: anyone can make a phone open a link (a chat message, another website), so the app redeems it only after the user taps Continue.

### Key verification

The QR-based connection process must establish a trustworthy association between the identities and their public keys.

The server must not be able to silently substitute public keys. Clients pin each friend's public-key fingerprint and never trust a different key merely because the backend returned it.

Show each friend's key fingerprint (or safety number) and verification status in the friend details view.

If an existing friend's public key changes unexpectedly, suspend location sharing with that friend and require re-verification in person.

### Friendship management

Users must be able to:

- View their friends.
- Accept or reject invitations.
- Remove friends.
- Block unwanted invitations.
- Revoke existing friendships.

A removed friendship must immediately stop future location delivery.

Already received locations cannot be cryptographically recalled.

---

## 11. Directional Sharing Permissions

Sharing permissions are independent in both directions.

For every friendship, support:

- `shareMyLocation`
- `allowViewingTheirLocation`
- `shareOnlyWhileActive`
- `locationPrecision`

The precise schema can be adjusted as long as the semantics remain intact.

### Default behavior

Location sharing should be active by default once a friendship is accepted.

However, this does not mean sharing with everyone.

Sharing is permitted only with accepted friends for whom the sender has enabled sharing.

The sender must also have the relevant receiving relationship and authorization established.

Location sharing is active only while the application is running in the foreground.

### Examples

| User A          | User B                 | Result                  |
| --------------- | ---------------------- | ----------------------- |
| Shares location | Allows viewing         | B can see A             |
| Does not share  | Allows viewing         | B cannot see A          |
| Shares location | Does not allow viewing | B cannot see A          |
| Shares location | Shares location        | Both can see each other |

### Server-side authorization

The server may relay a location message from a sender to a recipient only if **all** of these are true:

1. An accepted, key-verified friendship exists between them.
2. The sender allows sharing with that recipient.
3. The recipient allows viewing the sender.
4. The sender has an active sharing session.
5. The message is fresh (within the maximum accepted message age).
6. The recipient is authenticated and connected.

If any condition fails, the recipient receives no location information.

A held last known position (see below) is delivered under conditions 1–3 only, checked again at delivery time, and only until its `retainUntil` time. Conditions 4–6 do not apply to it: its purpose is to remain visible after the sender's session has ended.

Enforce this on the backend, not only in the frontend. Never rely on client-side filtering for authorization. The server must not accept arbitrary recipient lists supplied by a client without checking each recipient against these conditions, even though the client encrypts only for authorized recipients.

### Location precision

Support two modes per friend:

- `precise`: the full estimated position and floor.
- `approximate`: intentionally reduced precision (for example, snapped to the room/area or to a coarse grid on the correct floor).

Reduce precision on the sender's device **before** encryption. Never transmit a precise position and merely display it less precisely.

### Changing permissions

Users must be able to change permissions at any time.

Permission changes must take effect immediately. Revoking a permission must immediately stop delivery and clear any ephemeral ciphertext held for that relationship on the server, as well as any cached decrypted position on the recipient's client.

The UI must clearly communicate whether the user is currently sharing their location and with whom.

Provide an obvious global stop-sharing control.

### Last known position

Friends can see where someone was last, with the time, even after that person closed the app or lost connection (for example "last seen 14:32, Hall H").

Why the server does not store positions in plaintext, even under a random ID: a pseudonym does not anonymize a location trace. A few points of place and time identify most people (a speaker is on stage during their talk; an assembly member keeps returning to a public assembly). One linked pseudonym would reveal that person's whole stored movement, and a breached or seized server would expose everyone. So the server holds only ciphertext it cannot read.

Rules:

- **Encrypted:** the server keeps the **last** location envelope per sender and recipient, as sent (encrypted for that recipient, with that recipient's precision). Each new update replaces it: no history.
- **Sender's choice of retention:** off, 1 hour (default), or until the end of the event. The sender's client writes the resulting `retainUntil` time into the signed envelope. The server deletes the envelope at that time, and recipients discard any position past it, so neither a server nor a recipient can extend it.
- **Deleted immediately** when the sender uses the global stop-sharing control, when either side revokes sharing or viewing, and when the friendship is removed or its key changes unexpectedly.
- **Memory only:** held envelopes live in server memory, never in PostgreSQL, logs or backups. A server restart loses them, by design.
- **Multiple devices:** the latest envelope from any of the sender's devices wins.
- Recipients display a held position as last known, with its time and age, never as current (see section 16).

The server still learns what it already sees from live relaying (that A sent something to B, and when), and in addition holds that timing until the retention ends. Document this in `docs/PRIVACY.md`.

Implementation status: the server stores the four settings per direction (`PUT /friends/{id}/permissions`, returned with `GET /friends`) and the global switch (`GET`/`PUT /sharing`, and `StartSharing`/`StopSharing` over the WebSocket). It checks conditions 1–3 on every relay and on delivering held positions; revoking either direction, the global stop and switching on "only while active" delete the held positions at once and tell the friend to forget the position. "Only while active" is also applied by the sender (no `retainUntil` for that friend). The `approximate` reduction is a pure function on the sender's device (`packages/positioning`, `createApproximator`): the centre of the smallest room or area of at least 150 m² around the position, otherwise the centre of a 25 m grid cell on the same floor, so updates from one place are identical. The app shows whether the user shares and with whom, the global stop, the retention choice and the settings per friend. All of them are kept and decided on the device (the switch in `localStorage`, the settings per friend with the pinned keys); the server's copy is only made to match, and a differing copy is overwritten with a warning (docs/CRYPTOGRAPHY.md, "Sharing settings live on the sender's device"). The sender's device applies them before it encrypts (§12): a friend not shared with gets no envelope, a friend set to approximate is sent only the reduced position, "only while active" sends no `retainUntil`, and nothing is accepted from a friend this user chose not to see. "Until the event ends" does not depend on the schedule: until it is loaded, the end of the last day in `event.json` counts (built into the app). Simulator scenario 4 shows the effect with simulated friends.

---

## 12. End-to-End Encryption

E2EE is mandatory for the MVP.

The server must never receive plaintext coordinates.

### Security model

- Cryptographic operations happen on clients.
- Private keys never leave the device.
- Location updates are encrypted for authorized recipients.
- The server relays encrypted messages.
- The server cannot decrypt location data.
- No plaintext coordinates are stored in PostgreSQL.
- No plaintext coordinates are written to logs.

### Cryptographic implementation

Use established, maintained cryptographic libraries.

Potential building blocks include:

- Ed25519 for digital signatures.
- X25519 for key agreement.
- Authenticated encryption using a vetted implementation.
- libsodium or another appropriate, maintained library.

Do not invent cryptographic algorithms or protocols.

Use a well-reviewed protocol design rather than composing primitives casually.

The implementation must provide:

- Confidentiality.
- Message integrity.
- Sender authentication.
- Replay protection.
- Message sequence handling.
- Key verification.
- Safe handling of key changes.
- Recipient-specific authorization.

Use timestamps, sequence numbers, and session identifiers where appropriate.

### Protocol design gate

Before implementing any E2EE code, write `docs/CRYPTOGRAPHY.md` covering:

- Key generation and storage.
- Key verification and pinning.
- Message encryption and signatures.
- Replay protection.
- Key changes.
- Friend revocation.
- Multiple-recipient delivery.
- Protocol versioning.
- Known limitations, including forward secrecy.

Have that design reviewed before proceeding with the cryptographic implementation.

### Message format

For each location update:

1. Build the location payload, applying the per-recipient precision.
2. Sign the routing and protocol metadata and the payload with the sender's signing key.
3. Encrypt the payload and the signature separately for each authorized recipient, bound to the metadata. The signature travels only inside the ciphertext, so the server holds no proof of who sent what to whom (decided 2026-12-19, docs/CRYPTOGRAPHY.md, "Location envelope").
4. Send the envelopes over WSS.
5. The server checks authentication and authorization, then relays the ciphertext without decrypting it.
6. Recipients check freshness and sequence, decrypt locally, then verify the signature before they accept anything.

Example logical structures:

```ts
interface LocationPayload {
  version: 1;
  floorId: string;
  x: number;
  y: number;
  accuracyMeters: number;
  source: "real" | "manual" | "simulated";
  timestamp: number;
  sequence: number;
  sessionId: string;
}

interface EncryptedLocationEnvelope {
  protocolVersion: 1;
  senderId: string;
  recipientId: string;
  sessionId: string;
  sequence: number;
  timestamp: number;
  /** End of the sender's last-known retention, or null when it is off. Signed. */
  retainUntil: number | null;
  /** The recipient's location key the envelope is encrypted to. */
  keyId: string;
  /** The encrypted payload and signature. */
  ciphertext: string;
}
```

Payloads contain only what is needed to display the position. Never include raw sensor data.

Rules:

- Version the protocol from the first release.
- Never silently downgrade encryption or accept unversioned messages.
- Reject invalid signatures, stale messages and non-increasing sequence numbers. A held last known position is exempt from the freshness check but not from the others, and is rejected once `retainUntil` has passed.
- TLS remains mandatory; E2EE does not replace transport encryption.

### Multiple recipients

A sender may have multiple friends authorized to receive their location.

Encrypt location updates separately for each authorized recipient, or use another properly designed group-encryption approach.

Do not introduce custom group cryptography merely to optimize message size.

### Important security limitation

A basic public-key encryption construction does not automatically provide forward secrecy.

Document the security properties and limitations of the chosen protocol.

If a suitable established protocol can provide forward secrecy without jeopardizing delivery, prefer it.

Otherwise, document the limitation explicitly.

### Release requirement

Do not enable real public location sharing if the cryptographic implementation has not been tested and its security properties reviewed.

Before public release, the protocol and key-management implementation must be reviewed by someone other than the implementer. Do not describe the product as audited or "fully secure" unless such a review has actually happened.

A limited demo is preferable to an insecure public location-sharing system.

Implementation status: positions between friends verified on both sides are end-to-end encrypted as in `docs/CRYPTOGRAPHY.md` ("Location keys", "Location envelope", "Replay protection"): HPKE to a location key that changes every 12 hours, the signature inside the ciphertext, one envelope of a fixed length per friend and update. `packages/crypto` seals and opens envelopes; `packages/identity` holds the device's rules (who gets what and how precisely, the recipient's checks in order, the replay state in IndexedDB); the server stores and hands out the signed location keys and relays ciphertext it cannot read. Shared test vectors are checked on both sides, by two HPKE implementations. The design was reviewed independently (2026-12-19). Display name and avatar go the same way (§9; "Profile"). A lost identity is revoked for good with a revocation certificate that the app offers after creation ("Revoking an identity"): the server deletes the identity and never registers its ID again, and friends' apps check the identity's signature against their pinned key, mark the friend revoked and refuse its invitations. This code was reviewed independently at `24eb85f` (2026-12-20), and the reviewer approved running 40C3 with it once his fixes were in (docs/CRYPTOGRAPHY.md, "Review log"); that is not an audit. Not for 40C3: the app lock (decided 2026-12-19). Not for 40C3: linked devices and client state.

---

## 13. Real-Time Communication

Use WebSockets for real-time updates.

### Requirements

- Authenticated WebSocket sessions.
- Authorization checks for every recipient.
- Encrypted location messages.
- Heartbeats.
- Reconnection.
- Stale-position detection.
- Message size limits.
- Rate limits.
- Session expiration.

Suggested initial parameters:

| Parameter                | Initial value |
| ------------------------ | ------------: |
| Presence heartbeat       |     5 seconds |
| Location updates         |   1–2 seconds |
| Presence TTL             |    15 seconds |
| Stale position threshold |    15 seconds |
| Max accepted message age |    15 seconds |
| Invitation lifetime      |     5 minutes |
| Last known retention     | off / 1 h (default) / until the event ends |

These are initial tuning values, not immutable requirements.

Avoid unnecessary updates when a user is stationary.

Do not persist location history.

Use ephemeral in-memory state for current presence, message delivery and held last known positions.

When an attendee disconnects, friends see the live position turn into a last known position (with its time) if the sender's retention is on; otherwise it disappears after the presence TTL. When an attendee stops sharing, their position disappears immediately, including the held last known position.

Missing heartbeats mean loss of presence. Never assume a suspended client is still sharing.

The server must validate, for every message:

- Sender authentication and ownership of the session.
- The authorization conditions in section 11.
- Message age and sequence progression.
- Rate limits and payload size limits.

Lifecycle:

- On connect: authenticate, then synchronize friend presence.
- On a permission change: invalidate the affected routing state immediately.
- On disconnect: mark presence as potentially stale.
- On presence TTL expiry: remove presence. Held last known positions follow their own `retainUntil`.
- On `retainUntil`: delete the held envelope.

A server restart must never restore old presence or location messages. Held last known positions are lost on restart.

Presence, sessions and sequence numbers are tracked per device. A linked device uses its own session ID, so its sequence numbers are independent of the identity's other devices.

If the backend is unavailable (including after the event shutdown), clients reconnect with exponential backoff instead of retrying endlessly at a fixed rate, and must never show sharing as active while disconnected.

Implementation status: the app connects to `/ws` when the user is signed in and has a friend verified on both sides. It announces one session per start of the app (`hello`), keeps it across reconnects, and reconnects with backoff; after a failed attempt it checks the sign-in session first. While the server cannot be reached, friends stay listed as they were, with their last known positions. While sharing it sends its position every 2 seconds, moved or not, and only while it is on screen: hidden, it closes the connection, and friends see the last known position if the user keeps one. Presence, held positions on connect and "stopped sharing" are shown for verified friends only (`packages/identity/src/location-feed.ts`, `apps/web/app/composables/useLocationFeed.ts`). "Your identity" in the Friends panel counts what was sent, received and refused since the app was opened, without positions or IDs.

---

## 14. Backend Data Model

PostgreSQL should contain only the metadata required for the application.

Potential entities:

### Identity

- Random identity ID.
- Public signing key.
- Public encryption key.
- Public-key fingerprint.
- Creation timestamp.
- Relevant key and protocol version information.

No email, phone number, real-name, password, display-name or avatar fields. Display name and avatar travel end-to-end encrypted between friends (section 9).

### Encrypted friend profile

- Sender identity and recipient identity.
- Ciphertext and signature (display name and avatar choice, encrypted for the recipient).
- Update timestamp.

Only the latest per pair. Deleted when the friendship ends.

Implementation status: kept in memory only (`apps/server/src/hub.rs`), per (sender, recipient): the profile's version (a counter the sender's device raises), the ID of the recipient's location key and 276 bytes of ciphertext with the signature inside. No update time. Only for friends verified in both directions; deleted with the friendship or either identity, and gone at a restart.

### Friendship

- Friendship ID.
- Participating identities (enforce uniqueness of the unordered pair).
- Friendship status.
- Key verification status.
- Creation and acceptance timestamps.

### Friend permissions

- Friendship ID.
- Sender identity.
- Recipient identity.
- Sharing permission.
- Viewing permission.
- Precision preference.

### Invitation

- Invitation token hash.
- Creator identity.
- Expiration timestamp.
- Consumed timestamp (single use).
- Kind: QR, link or short code.

Delete expired invitations periodically.

### Device

- Device ID.
- Identity ID.
- Optional user-chosen label (visible only to the owner).
- Creation and last-seen timestamps.

### Encrypted client state

Not for 40C3 (section 9, "Linked devices").

- Identity ID.
- Version counter.
- Ciphertext.
- Signature.
- Update timestamp.

Device pairing sessions are ephemeral (in memory, about 2 minutes) and are never persisted.

Do not persist:

- Private keys.
- Plaintext coordinates.
- Raw sensor data.
- Location history.
- Real names.
- Email addresses.
- Telephone numbers.

Presence, encrypted location messages and held last known positions are ephemeral (memory only), never in PostgreSQL.

Define appropriate cleanup behavior for expired invitations, sessions, and friendships.

Implementation status: PostgreSQL holds five tables (`apps/server/migrations/`). `revoked_identities`: per revoked identity a hash of its ID and its signature over the revocation, kept until all data is deleted, so that the ID is never registered again and friends can check the revocation (`POST /auth/revoke`, `POST /revocations`; docs/CRYPTOGRAPHY.md, "Revoking an identity"). `location_keys`: the unexpired location-key certificates of an identity (key ID, expiry, public key, signature; §12), at most 4, deleted when they run out and with the identity. `identities`: ID, public signing and encryption keys, key version, the global sharing switch, the creation time and the day of the last sign-in; the fingerprint is derived from the keys, not stored. `friendships`: one row per unordered pair (smaller ID first, enforced), with each side's key verification and permissions (share, view, only while active, precision) and creation and update times, so ending a friendship deletes all of it at once. Memory stays authoritative while the server runs: each change marks its record, and one writer writes the current state of marked records in a transaction, retries while the database is unreachable and flushes on shutdown. Invitations, sessions, presence and held positions stay in memory (invitations last minutes and a restart only cancels them; clients sign in again by themselves), so their cleanup is the existing sweep. Deleting: an identity's owner deletes it with `DELETE /auth/identity` (Friends → Delete identity): its friendships end at once (friends are told, as when unfriended), its held positions, invitations, sessions and connections go, and its row is deleted with its friendships. The app deletes on the server first and then on the device; when the server cannot be reached it deletes nothing and offers to retry, or to delete on the device only. After the event, `event-map-server delete-all-data --yes` deletes every identity, friendship, tombstone and revocation. A running server holds a PostgreSQL advisory lock, so that command (and a second server on the same tables) refuses to run while it does. Encrypted friend profiles are kept in memory only (see "Encrypted friend profile"). Not for 40C3: devices and encrypted client state (one device per identity). Identities that have not signed in for 60 days (`DELETE_INACTIVE_AFTER_DAYS`) are deleted like a deletion by their owner; the server stores the day of the last sign-in for that, not the time. A returning app registers the same identity again, without its friendships. A deleted identity leaves a tombstone of hashes (`deleted_identities`), so its ID can be registered again only with its own keys (docs/CRYPTOGRAPHY.md, "Registration (first time)").

---

## 15. Privacy and Security

Privacy is a fundamental product requirement.

### Data minimization

Collect only what is required to provide the application.

Avoid analytics and third-party tracking.

Do not load unnecessary external fonts, scripts, or trackers.

Do not store location history.

### Logging

Never log:

- Coordinates or plaintext location payloads.
- Sensor readings.
- Private keys.
- Invitation tokens.
- Session secrets or cookies.
- Authentication challenges and signatures.
- Full encrypted payloads.

Logs contain only the operational metadata needed to run the service. Avoid persistent IP logging: disable or redact the reverse proxy's access logs (Caddy logs client IPs by default) and review the hosting provider's defaults. Never include location data in error reports.

### Entry points and posters

QR codes on posters and flyers only open the website.

- Every poster uses the same plain URL. No per-poster query parameters or paths: they would tell the server where someone was standing when they opened the site.
- Poster QR codes never set or reveal a position.

### Network security

- HTTPS only.
- WSS only.
- HSTS.
- Secure cookie settings where cookies are used.
- Appropriate Content Security Policy.

  Implementation status: every build generates the static app's headers (`apps/web/security-headers`, written to `.output/security-headers.json`, with the policy also in each page as a `<meta>` tag), and the server adds its own to every API response; see docs/HARDENING.md, "Security headers". The deployment (`deploy/`) sends them.
- Strict CORS policy.
- CSRF protection where applicable.
- Rate limiting.
- Payload size limits.
- Input validation.
- Authentication and authorization on every relevant endpoint.

### Infrastructure

- Keep PostgreSQL inaccessible from the public internet.
- Use separate application and database credentials.
- Protect secrets outside the repository.
- Apply least-privilege permissions.
- Keep dependencies updated.
- Backups must not retain sensitive data longer than necessary.

### Threat model

Document at least the following threats:

- Malicious attendees trying to discover another user's location.
- Malicious attendees trying to impersonate a friend.
- Unauthorized location access.
- QR invitation theft.
- Public-key substitution by a malicious or compromised server.
- Replay attacks.
- WebSocket authorization bypass.
- Server compromise.
- Database compromise.
- Unauthorized access to operational logs.
- Device compromise or theft.
- Browser storage loss or eviction.
- Malicious dependencies (supply chain).
- Metadata exposure, including re-identification of a random ID from timing and social-graph metadata.
- Accidental production exposure of development features.
- Device-linking phishing: tricking a user into scanning an attacker's linking QR code, which would hand over the identity keys (not for 40C3: no linking).
- A lost or stolen linked device, which cannot be revoked individually (not for 40C3: no linking).
- Fake posters or QR codes pointing to look-alike sites.
- Camera misuse: frames being stored or transmitted.

For each threat, document mitigations and residual risks.

### Anonymity limitations

The application provides pseudonymous identities, not absolute anonymity.

The hosting provider, reverse proxy, or network infrastructure may observe IP addresses and connection metadata.

Explain this honestly in the privacy documentation.

E2EE protects location content from the application server, but does not hide all communication metadata.

### Privacy transparency

`docs/PRIVACY.md` and the in-app privacy screen must clearly explain:

- What data is stored, and for how long.
- What data is transmitted.
- What friends can see.
- When location sharing is active.
- What happens when the app is backgrounded or suspended.
- That the server relays encrypted location messages but cannot decrypt them.
- That the server only knows a random ID per person, never a name.
- The last known position: who sees it, how long it is kept (the user's setting), and that the server holds it encrypted, in memory only.
- That network metadata (IP addresses, timing, who talks to whom) remains visible to the server and infrastructure providers.
- That recipients can remember or record positions they have already received.
- That account recovery is impossible.

Implementation status: `docs/PRIVACY.md` covers these points, separating what is built from what is planned. The in-app privacy screen (`PrivacyDialog.vue`) is a shorter version of it, opened from the Friends panel and from identity creation; the two must be kept in step.

---

## 16. User Interface

The UI should be optimized for quick use during a busy conference.

Avoid unnecessary configuration screens and complicated workflows.

### Main screen

The primary screen should be the 3D venue map.

Show:

- The user's current position.
- Friends' positions.
- Friend names or locally assigned labels.
- Floor information.
- Positioning accuracy.
- Connection state.
- Sharing state.

Provide fast access to:

- Friend list.
- QR invitation.
- Sharing permissions, including how long friends see the last known position (off, 1 hour, until the event ends).
- Manual positioning.
- Settings.

### Friend list

Show:

- Friend identity or locally assigned name.
- Current floor.
- Last known position status.
- Connection status.
- Whether location sharing is active.

Do not imply that a stale position is current. A last known position shows its time and age ("last seen 14:32, 25 min ago") and uses a distinct, muted marker. On the map the age stands below that marker ("last seen 25 min ago"; "last update …" while the friend is still connected); it gives way to the names of friends where there is no room.

### Friend details

Show the friend's key fingerprint or safety number, its verification status, and the per-friend controls: outgoing sharing, incoming visibility and precision.

Unverified friends (from link or short-code invitations) are clearly marked, with a prominent action to compare the safety number.

### Devices

Settings contain a Devices screen that:

- Lists the identity's linked devices with their labels and last-seen time.
- Starts linking a new device (see section 9).
- Controls "share my location from this device" for the current device.
- Explains that a lost linked device cannot be revoked individually.

Not for 40C3: with one device per identity there is no Devices screen.

### Onboarding

Keep onboarding short, but explain:

1. Anonymous identity creation.
2. That losing local data means irrecoverable identity loss (explicit acknowledgment required).
3. QR-based friend connections and in-person verification.
4. Active-by-default sharing with accepted friends, and how to stop it.
5. Foreground-only sharing on mobile browsers.
6. E2EE and its limitations (metadata, recipients can retain what they received).
7. Why motion-sensor permissions are requested.
8. That the camera is used only to read QR codes.

On iOS, if the app is running in a Safari tab, recommend adding it to the Home Screen **before** creating the identity (see section 17). Offer "Link to an existing identity" as an alternative to creating a new one.

Request sensor permissions only when they are needed, in response to a user gesture (iOS requires this), and handle denial gracefully.

### Positioning indicators

Distinguish between:

- Real sensor-based positioning.
- Manual positioning.
- Simulated positioning.

Clearly show when positioning is unavailable or inaccurate.

### Mobile usability

- Touch-friendly controls.
- Minimal navigation depth.
- Responsive layout.
- Avoid tiny buttons.
- Avoid unnecessarily complex gestures.
- Keep the map usable in portrait orientation.

---

## 17. PWA and Browser Lifecycle

The application must account for mobile browser lifecycle limitations.

### Requirements

- Installable PWA where supported.
- Works without installation.
- HTTPS.
- Service worker for application assets.
- Appropriate offline fallback.
- Clear connection status.
- WebSocket reconnection.
- Sensor permission handling.
- Foreground-only location sharing.

Do not promise that location tracking continues when:

- The browser is backgrounded.
- The screen is locked.
- The browser process is suspended.
- The operating system terminates the application.

When the application resumes, it must:

1. Re-establish the connection.
2. Validate the session.
3. Re-check sharing permissions.
4. Refresh current positioning.
5. Resume location updates if authorized.

Use the Screen Wake Lock API only as an optional convenience where supported. It must not be treated as a guarantee of continued execution.

### iOS storage separation

On iOS, a Home Screen PWA and Safari tabs have **separate storage**. An identity created in Safari is not available in the installed app, and vice versa. Links opened from other apps or from the system Camera app open in Safari.

- Detect whether the app runs standalone (`display-mode: standalone` / `navigator.standalone`).
- Recommend installing to the Home Screen before creating an identity.
- Never silently create a second identity when a link opens in a context without one (see section 10).
- An identity cannot move between contexts for 40C3 (no device linking, section 9): the onboarding has to get the choice right the first time.
- Safari may evict storage for sites that are not on the Home Screen after a period without use. Explain this risk to users who stay in Safari.

### Implementation status

- Web app manifest and icons (`apps/web/public/manifest.webmanifest`, `icons/`, rendered from `icons/icon.svg`), standalone display, iOS Home Screen meta tags.
- Service worker, production builds only: `apps/web/modules/service-worker.ts` writes `sw.js` after `nuxt generate`, with the app shell (HTML, all scripts and styles, icons) cached at install and a version that changes with their contents. Venue and schedule data are fetched network first and served from the device's copy when offline; that copy is marked, and the schedule panel shows "Offline copy from …" next to the schedule's update time and version. `/api/` is never cached. A new version shows an "Update" chip that reloads into it.
- Header shows "Offline" without network. Back in the foreground the app checks the session, refreshes friends and looks for a new version.
- Install guide (`apps/web/install/platform.ts`, `InstallGuide.vue`): people arrive by scanning a code on a wall and want the map, so installing does not stand in the way. Phones and tablets in a browser tab get a hint under the header ("Install for full screen and offline use"), which opens the browser's install dialog or the guide, and stays closed on the device once closed; the first welcome card links to the guide too. The browser is detected from the user agent (a hint only):
  - iOS: Safari, Chrome, Edge and Firefox get the Share menu steps. Browsers that cannot add to the Home Screen (Opera) and the built-in browsers of apps get "Open in Safari" (`x-safari-https://`, unofficial) and "Copy link".
  - Android: the browser's install dialog where it offers one, otherwise the menu steps. Built-in browsers of apps get "Open in Chrome" (an `intent://` link).
  - Computers: "made for your phone", with a QR code of the start page, and installing on the computer where the browser can (Chrome, Edge, Safari's Add to Dock).
- Identity creation on iOS outside the installed app first shows the same guide (with "create it here anyway", which leads straight to the no-recovery warning; the warning there adds that the identity is kept in the browser, apart from the Home Screen app's), and an identity kept in a browser carries a note; the note about eviction is for Safari only.
- `pnpm preview:web` serves the production build on localhost (with `/api` passed to the local server) to try the service worker; `nuxt dev` has none.

---

## 18. Event Configuration and Reusability

Separate the generic application from the event-specific configuration.

Example:

```ts
interface EventConfig {
  id: string;
  name: string;
  venueId: string;
  startsAt: string;
  endsAt: string;

  timeZone: string;

  schedule?: {
    sources: string[]; // for example the public schedule.json URL
    roomMapping: string; // path to the room → venue location mapping
    refreshIntervalSeconds: number;
  };

  features: {
    locationSharing: boolean;
    friendConnections: boolean;
    threeDimensionalMap: boolean;
    manualPositioning: boolean;
    schedule: boolean;
  };
}
```

Keep venue geometry, POIs, event metadata, and simulation scenarios outside the core application logic.

The application should not contain hardcoded assumptions that only make sense for 40C3.

A future event should ideally require a new event configuration and venue dataset rather than a new application implementation.

---

## 19. Deployment and Operations

Use a small EU-based VPS.

Initial deployment:

```text
Internet
   |
   v
Caddy / Reverse Proxy
   |
   +---- Nuxt PWA
   |
   +---- Rust Axum API
              |
              +---- PostgreSQL
              |
              +---- Ephemeral presence
```

Use Docker Compose for deployment.

### Operational requirements

- HTTPS.
- Automated container restart.
- Database migrations.
- Health endpoint.
- Readiness checks.
- Structured logs.
- Basic resource monitoring.
- Backup and restore documentation.
- Deployment documentation.
- Rollback instructions.
- Environment variable documentation.
- Load testing against the expected event concurrency.
- An event-day runbook (`docs/RUNBOOK.md`).
- Graceful shutdown.
- Session expiration.
- Clear handling of backend unavailability.

Backups contain only persistent metadata, never location data.

Health endpoints must not expose secrets, attendee information, or internal infrastructure details.

Do not log private location data.

### Event shutdown

The application may be shut down after 40C3.

Provide a documented shutdown procedure:

1. Announce the planned shutdown.
2. Stop accepting new invitations.
3. Stop location-sharing sessions.
4. Notify connected clients where possible.
5. Disable the event.
6. Delete production identity, friendship, and invitation data according to the documented retention policy.
7. Remove database backups containing data that is no longer meant to be retained.
8. Decommission infrastructure.
9. Keep the public source repository available.

Production user data and public source code must remain separate.

Implementation status: the operational requirements are covered in `deploy/` and `docs/RUNBOOK.md`. For 40C3, `main` is production: a deployment outside this repository takes every commit on `main` whose checks all pass, verifies that both images were built from it by `.github/workflows/images.yml`, and runs them on both hosts with that commit's `deploy/` files, live within minutes; rolling back is a revert on `main` (`deploy/README.md`, "40C3: `main` is production"). Elsewhere what goes live is a release, a `v*` tag on `main`: `.github/workflows/release.yml` runs the checks on it, publishes both images as that version and then the GitHub release (`deploy/README.md`, "Releases"); deploying a release to the hosts by itself is not built. HTTPS and certificates by Caddy; containers restart unless stopped; the relay applies migrations at start; `/health` and `/ready` (the database answers), with a container health check (`event-map-server healthcheck`); JSON logs (`LOG_FORMAT=json`) with a status line of totals once a minute, rotated by Docker; backup, restore and rollback in the runbook; environment variables in `deploy/README.md`; `pnpm load-test` against a release build; on SIGTERM the relay stops accepting, closes every WebSocket so clients reconnect with backoff, and writes what is left; sessions expire (§9); clients reconnect with backoff and show that they are reconnecting. Shutdown: step 2 is `INVITATIONS_CLOSED=true` (creating and redeeming invitations fail with 410, which the app explains), steps 3 and 4 are stopping the relay, step 6 is `event-map-server delete-all-data --yes` with the server stopped; invitations, sessions and held positions are memory only and end with the server. The runbook lists the other steps; they are manual.

---

## 20. Testing Strategy

Testing is required at multiple levels.

### Unit tests

Test:

- Coordinate transformations.
- Venue model validation.
- Position providers.
- Movement simulation.
- Map matching.
- Permission evaluation.
- Cryptographic message handling.
- Protocol validation.
- Expiration behavior.

### Integration tests

Test:

- Identity creation.
- QR invitation lifecycle.
- Friendship establishment.
- Permission changes.
- Encrypted location delivery.
- Unauthorized delivery rejection.
- WebSocket lifecycle.
- Reconnection.
- Stale-position cleanup.

### End-to-end tests

Use Playwright where appropriate.

Test:

- Initial application startup.
- Identity creation.
- Friend invitations.
- Friendship acceptance.
- Sharing permissions.
- Location display.
- Manual positioning.
- Map interactions.
- Mobile layouts.
- Error states.

### Security tests

Test explicitly that:

1. An unrelated user cannot receive another user's location.
2. A friend receives nothing when the sender disables sharing.
3. A friend receives nothing when their own viewing permission is disabled.
4. A revoked friend receives no subsequent updates.
5. The backend cannot decrypt location messages.
6. A substituted public key is detected and suspends sharing.
7. Replayed or out-of-sequence messages are rejected.
8. Expired or consumed invitations cannot be reused.
9. Forged sender signatures are rejected.
10. Authentication challenges cannot be replayed.
11. Expired presence is never exposed as live.
12. A client-supplied recipient list cannot bypass authorization.
13. Approximate precision is applied before encryption.
14. Unverified friends (link or short-code invitations) receive no locations until the safety number is confirmed.
15. Short-code redemption is rate-limited and codes expire.
16. The server cannot read the device-linking transfer bundle (16–19 only once linking is built; not for 40C3).
17. A confirmation-code mismatch aborts device linking, and pairing sessions expire and cannot be reused.
18. The friend scanner rejects linking QR codes and the linking scanner rejects invitation QR codes.
19. Clients reject an older version of the encrypted client-state blob.
20. Invitation tokens never appear in HTTP request paths, query strings or logs.
21. No camera frames are persisted or transmitted.

### Simulation tests

Use deterministic scenarios to validate the entire application.

Include multiple simulated clients communicating through the real backend.

### Browser compatibility

Test representative versions of:

- iOS Safari.
- Android Chrome.
- Desktop Chrome.
- Desktop Firefox.
- Desktop Safari where available.

Pay particular attention to sensor permission differences and browser lifecycle behavior.

---

## 21. Development Workflow and Priorities

Do not attempt to implement everything simultaneously.

Use small, independently testable milestones.

### Phase 0 — Technical validation

- Inspect available 40C3 venue data.
- Establish coordinate conventions.
- Validate the proposed technology stack.
- Define the security threat model.
- Write `docs/CRYPTOGRAPHY.md` (the E2EE protocol design) and get it reviewed.
- Create the monorepo.
- Set up Rust → TypeScript contract generation with a CI freshness check.
- Establish CI and development tooling.

Identify technical blockers early.

### Phase 1 — Venue and 3D map

- Import or construct the venue model.
- Render floors, rooms, and corridors.
- Implement floor selection.
- Implement camera controls.
- Validate coordinate transformations.
- Create the first virtual venue.

- Import the public schedule and create the room → venue location mapping.
- Show current and upcoming events on map locations.

The 3D map must be usable without any backend. For backend-free development, the schedule can be loaded from a committed snapshot.

### Phase 2 — Simulation foundation

- Implement `SimulatedPositionProvider`.
- Implement `ManualPositionProvider`.
- Create synthetic attendees.
- Implement deterministic movement scenarios.
- Add the development simulation panel.
- Verify that positions render correctly on the actual venue model.

This phase should make it possible to develop without physical access to Messehallen.

### Phase 3 — Real positioning

- Implement `RealPositionProvider`.
- Investigate browser sensor support.
- Implement available sensor integration.
- Implement positioning and map matching.
- Display accuracy and uncertainty.
- Implement manual fallback.

Do not block the rest of the application on achieving ideal indoor positioning accuracy.

### Phase 4 — Identity and friendships

- Implement anonymous identity creation with the no-recovery acknowledgment.
- Implement local key storage.
- Implement challenge-response authentication and sessions.
- Implement QR invitations.
- Implement mutual key verification (two-way scan or safety number).
- Implement link and short-code invitations with the unverified state.
- Implement device linking and the encrypted client-state sync (after 40C3).
- Implement friendship lifecycle.
- Implement directional permissions.

### Phase 5 — Encryption and real-time communication

- Implement the established cryptographic protocol.
- Implement encrypted location messages.
- Implement authorization.
- Implement WebSockets.
- Implement presence and expiration.
- Integrate multiple simulated clients.

Do not skip cryptographic testing to save time.

### Phase 6 — Production hardening

- Implement security controls.
- Test mobile browser behavior.
- Test network failures.
- Run automated end-to-end tests.
- Verify production configuration.
- Remove development-only functionality from production builds.
- Verify operational diagnostics.

### Phase 7 — Event deployment

- Deploy to EU infrastructure.
- Validate the deployed application with synthetic clients.
- Test on real iOS and Android devices remotely.
- Verify the venue model.
- Verify the manual positioning fallback.
- Confirm that no simulation functionality is accidentally exposed.
- Prepare the shutdown procedure.

---

## 22. Acceptance Criteria

The application is ready for its initial production release only when the following conditions are satisfied.

### Venue and map

- [ ] The actual 40C3 venue model is available.
- [ ] Coordinate conventions are documented.
- [ ] Multiple floors are represented correctly.
- [ ] The 3D map works on representative mobile devices.
- [ ] Friends can be displayed at the correct map coordinates.
- [ ] Locations show current and upcoming events from the official schedule.
- [ ] Every schedule room is either mapped to a venue location or listed as unmapped; no mapping points to an unknown location.
- [ ] The schedule works offline from the device cache and shows its version and last update.
- [ ] The server cannot tell which events or locations a user looks at.

### Simulation

- [ ] Development works without physical access to Messehallen.
- [ ] Multiple simulated attendees can move independently.
- [ ] Simulated attendees use the actual venue coordinate system.
- [ ] Positioning imperfections can be reproduced.
- [ ] Network problems can be simulated.
- [ ] Friendship and encrypted sharing work between synthetic clients.
- [ ] Scenarios are deterministic and reproducible.
- [ ] Simulation controls are absent from production builds.

### Identity and privacy

- [ ] No conventional registration is required.
- [ ] Users explicitly acknowledge that identity loss is irrecoverable.
- [ ] Private keys never leave the client and are not stored in `localStorage`.
- [ ] Authentication uses challenge-response; challenges cannot be replayed.
- [ ] QR-based friendships work.
- [ ] Public-key verification is mutual, and a substituted key is detected.
- [x] `docs/CRYPTOGRAPHY.md` exists and has been reviewed.
- [ ] Directional sharing permissions are enforced server-side.
- [ ] Approximate precision is applied before encryption.
- [ ] Unauthorized users cannot access location updates.
- [ ] Replayed and forged messages are rejected.
- [ ] No plaintext coordinates are stored or logged.
- [ ] Reverse-proxy logs do not persist client IPs or secrets.
- [ ] A server restart does not restore old locations.
- [ ] Users can stop sharing immediately.
- [ ] Friends can be added by link or short code; they stay unverified and receive no locations until the safety number is confirmed.
- [ ] An identity can be linked to a second device (for example iPhone → Mac) with a matching confirmation code, and pinned fingerprints sync between devices.
- [ ] The camera is used only for QR decoding, and every camera flow has a camera-free alternative.
- [ ] Poster QR codes contain one plain URL without location or tracking information.
- [ ] On iOS, Safari and the Home Screen PWA storage split is handled without silently creating duplicate identities.

### Positioning

- [ ] Real positioning is supported where browser capabilities permit.
- [ ] Positioning accuracy and uncertainty are visible.
- [ ] Manual positioning works.
- [ ] Users can continue using the social experience without automatic positioning.
- [ ] The application does not promise background tracking.

### Production

- [ ] Production deployment passes automated smoke tests.
- [ ] Multiple synthetic clients can communicate through production.
- [ ] WebSocket reconnect behavior works.
- [ ] Mobile browser compatibility has been tested.
- [ ] Health checks and operational diagnostics work.
- [ ] No development simulation functionality is enabled in production.
- [ ] Shutdown and data deletion procedures are documented.

---

## 23. Instructions to the Implementation Agent

You are responsible for turning this specification into a working application.

Follow these principles:

1. Prioritize a working, secure MVP over architectural perfection.
2. Do not silently omit requirements.
3. Do not implement placeholder security or fake encryption.
4. Do not invent venue geometry or claim that unverified data is authoritative.
5. Do not claim real positioning accuracy based on simulated results.
6. Do not introduce native-app requirements for the initial release.
7. Do not implement background tracking promises that browsers cannot reliably fulfill.
8. Keep simulation and real positioning behind the same interfaces.
9. Test integration between frontend, backend, cryptography, and simulation continuously.
10. Keep documentation synchronized with implementation.
11. Use maintained dependencies and established cryptographic protocols.
12. Prefer simple solutions that can be deployed and operated by one developer.
13. Validate all external input with runtime schemas, and keep Rust and TypeScript contracts generated from one source.
14. Create an ADR when changing an architectural decision.
15. Never add analytics or tracking without explicit approval.
16. Never invent or assume c3nav data formats; inspect the real data.

### Work management

Start by inspecting the repository and the available venue data.

Then:

- Identify ambiguities and technical blockers.
- Propose a short implementation plan.
- Establish the foundational architecture.
- Implement one milestone at a time.
- Run relevant tests after every milestone.
- Keep a clear list of completed work, remaining work, and known limitations.

Do not spend excessive time debating technology choices that are already specified.

If a requirement cannot be implemented reliably with the chosen architecture, explain the limitation and propose the smallest viable alternative.

Do not pretend that an incomplete feature is finished.

**The final objective is a privacy-respecting, working social map that can be developed and tested virtually, deployed remotely, and used at 40C3 from day one even if automatic indoor positioning needs to be supplemented by manual positioning.**
