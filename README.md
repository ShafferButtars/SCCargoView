# SC Cargo View

A browser tool for planning Star Citizen cargo loads. Pick a ship, see its cargo
grid(s) in an isometric 3D view, and (soon) drag containers in to plan a load.

## Stack

- **Vite + TypeScript** — build/dev server
- **Three.js** — 3D rendering (orthographic camera = true isometric, no perspective distortion)

## Run

```bash
npm install
npm run dev      # http://localhost:5173
```

```bash
npm run build    # type-check + production build into dist/
npm run preview  # serve the production build
```

## Data

All ship and container data lives in [`public/SCCargoData.json`](public/SCCargoData.json),
served at runtime so you can edit it without rebuilding.

Container invariant: **`Size === Width * Height * Length`** (SCU = grid cells occupied).

Axes: **Width = X** (left/right), **Height = Y** (up), **Length = Z** (back/front).
A ship's `Holds[]` are drawn back → front in array order.

## Status

- [x] Load data, ship picker, isometric hold rendering (1 SCU per grid cell)
- [ ] Container palette + drag-and-drop with snap
- [ ] Gravity/support + 90° rotation + collision + MaxSize enforcement
- [ ] Live load summary (counts per size, used/free SCU)
- [ ] Shareable loadout URL
