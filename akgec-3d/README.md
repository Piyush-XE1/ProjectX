# AKGEC 3D Campus Simulation

An interactive 3D model of the AKGEC campus built with Three.js and Vite.
Students walk between buildings along the road network, vehicles circulate on the roads,
and you can toggle day/night, pause or speed up the crowd, walk around on foot, and fly to any building.

## Run it

```bash
cd akgec-3d
npm install
npm run dev        # http://localhost:5173
```

Production build: `npm run build` (output in `dist/`), preview with `npm run preview`.

## Sources and measurements

- Footprints, roads and paths: OpenStreetMap (ODbL, © OpenStreetMap contributors), stored in
  `src/campus-data.js`. Building outlines that OSM maps in detail are in `src/osm-outlines.js`.
- Storey counts and details: checked against campus photographs.
  Storey height is **3.3 m** (`FLOOR_H` in `src/main.js`).
  Floors: Main Block 4, Back Block 4, Lecture Complex 3, CS-IT 8, Mechanical Block 3,
  CS-IT and hostels as tagged in OSM; Faith Centre is one tall storey (5.4 m eave).
- Modelled from the campus photos, not from invented measurements:
  - **Main Gate**: four round brick columns 11.6 m tall with stone bands; 42 × 22 m arched steel
    space-frame canopy; brick screen wall with the college name board; iron ring gate; low brick
    walls with stone coping; brick security cabin with a hipped tiled roof on a stone plinth;
    twin-arm street lamps.
  - **Lecture Complex**: three-storey curved cream concrete frame on a brick body, round columns,
    white railings, brick end towers with cream fins and louvred windows, brick stair tower, and
    the raised curved walkway on brick piers with lamp posts.
  - **Amphitheatre**: sunken round bowl 41 m across, about 28 m south of the water tank (position and
    size measured on the satellite screenshots 063547 and 063536 with their scale bars), with nine
    seating tiers, grass strips, stone benches and two radial stairs; circular stage; brick backstage
    block with a curved cream veranda; curved steel space-frame shell; two tall lattice masts on stone
    plinths. The OSM Mechanical Block outline includes this courtyard, so the bowl is cut out of it.
  - **Main Gate position and frontage**: on the campus wall at the entrance road; 44 m frontage across
    the 12–15 m wide entrance road, measured on satellite screenshots 063530 and 063536.
  - **Campus wall**: 8 m outside the outer OSM buildings, cut back at the north-west corner to meet
    the main gate (the gate frontage is one edge of the wall).
  - **Faith Centre entrance**: rubble stone piers, iron gate, sign board, brick cabin with three
    arched hoods, hedge planter.
  - **Boundary walls** (girls' hostels, Faith Centre, main campus): 1.45 m brick base with stone
    coping, 0.95 m iron grille fence on top, brick piers with stone caps every ~5.5 m.
  - **Water tank**: green steel drum on a 7.5 m braced steel staging.

## Editing the campus

- `src/campus-data.js`: blocks as bounding boxes `[minLat, minLon, maxLat, maxLon]`, optional
  `levels`, `h` (explicit height), `photo`, and the road/path polylines.
- `src/buildings.js`: converts latitude/longitude to metres, picks the outline (OSM polygon or
  bounding box) and sets floors. The gate sits at the road junction (its `w`/`d` are the gate
  apron only; the gate geometry is built in `main.js`).
- `src/osm-outlines.js`: real OSM outlines, roof colours, grass outlines and mapped trees.
- Units are metres. x = east, z = south (north is -z).

## Controls

- Drag: rotate, right-drag: pan, scroll: zoom
- Click a building (or pick it from the list) to inspect it and fly to it
- Night mode, pause/speed for people, auto-rotate, label toggle, reset view
- **Walk around campus**: WASD/arrows to walk, Shift to run, drag to look, E to inspect, Esc to stop.
  On touch screens there is a joystick, Run and Inspect buttons.

## Android

`capacitor.config.json` and the `android/` project package the same web build with Capacitor.
`ci/android-apk.yml` builds a debug APK when moved to `.github/workflows/`.
