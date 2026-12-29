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
