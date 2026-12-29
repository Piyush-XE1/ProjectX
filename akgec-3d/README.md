# AKGEC 3D Campus Simulation

An interactive, stylised 3D model of the AKGEC campus built with Three.js and Vite.
Students walk between buildings along the road network, vehicles circulate on the ring roads,
and you can toggle day/night, pause or speed up the crowd, and fly to any building.

## Run it

```bash
cd akgec-3d
npm install
npm run dev        # http://localhost:5173
```

Production build: `npm run build` (output in `dist/`), preview with `npm run preview`.

## Editing the campus

All layout data is in `src/buildings.js`:

- Each entry has `name`, `type`, `kind` (`building`, `field`, `parking`, `plaza`, `lawn`, `court`, `gate`),
  a cell centre `cx`/`cz`, footprint `w`/`d` in metres, and `floors` (or `h` for height).
- The campus is a grid of roads (`LANES_X`, `LANES_Z`). Keep footprints inside their cell
  (roughly 60 x 50 m, footprint up to 44 x 34 m) so roads stay clear.
- The current layout is **illustrative**, not surveyed. Replace the names and positions with the
  real ones from campus maps or photos to make it accurate.

## Controls

- Drag: rotate, right-drag: pan, scroll: zoom
- Click a building (or pick it from the list) to inspect it and fly to it
- Night mode, pause/speed for people, auto-rotate, label toggle, reset view

## Sources for the layout

- Block names and descriptions: AKGEC official website (visual tour page) and the
  AKGEC information booklet 2024-25 (academic blocks, hostels, sports grounds, amphitheatre).
- Architecture style: red-brick and white-concrete blocks, curved lecture theatre, hedge-lined
  brick paths and lawns, as seen in the campus photos.
- Location: 27th km milestone, Delhi-Meerut Expressway, Ghaziabad (approx. 28.6756 N, 77.5023 E).

The positions are an approximate arrangement based on those descriptions, not a surveyed map.

## Play mode (GTA-style)

Click **Play as a student** in the sidebar (or press nothing and it starts from the main gate).

- **WASD / arrows**: walk (camera-relative). **Shift**: run.
- **Drag**: look around. **E**: get into or out of the red car when you are next to it.
- **In the car**: W/S accelerate and brake (S reverses), A/D steer.
- Bump into students to knock them over (+10), or hit them with the car (+25).
- **Mission**: collect the 12 gold certificates around campus, then drive or walk to the Main Gate.
- **R**: restart the mission. **Esc**: back to the free camera.
