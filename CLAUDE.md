# CLAUDE.md — SC Cargo View

Agent-oriented project doc (for resuming work). User-facing run notes live in `README.md`.

## What this is

A browser tool for planning **Star Citizen** cargo loads. Pick a ship → see its cargo
hold(s) as an isometric 3D grid → click containers from a palette to drop them in (they
snap to 1‑SCU cells and fall with gravity) → a live panel summarizes used/free SCU and a
count per box size.

SCU = Standard Cargo Unit. The grid is measured in SCU cells (1 cell = 1×1×1 SCU).

## Stack & commands

- **Vite + TypeScript + Three.js** (vanilla — no React/framework). Orthographic camera = true isometric.
- Dev env: Node 22 / npm 11.
- `npm install`
- `npm run dev` → http://localhost:5173 (hot-reloads on source edits; full page reload for these modules, HMR for CSS)
- `npm run build` → `tsc` type-check **then** `vite build` into `dist/`
- `npm run preview` → serve the built `dist/`
- `npx tsc --noEmit` → **type-check only, does NOT create `dist/`** (use this to verify; `tsconfig` has `noEmit: true`)
- `.\deploy-to-dadbot.ps1` → build + vendor the bundle into the dadbot Django project for hosting (see "Hosting on dadbot")

## Data

- **Single source of truth: `public/SCCargoData.json`.** Served at runtime via `fetch(import.meta.env.BASE_URL + 'SCCargoData.json')` — resolves to `/SCCargoData.json` in dev and `/static/cargo/SCCargoData.json` in the dadbot build. Data edits need **no rebuild** in dev — just save and refresh.
- **EDIT `public/`, NEVER `dist/`.** `dist/` is build output (a copy); it's gitignored and currently deleted. Hand-editing `dist/` does nothing for the dev server.
- The user maintains the game data themselves — **don't make speculative/test edits** to `SCCargoData.json`.
- Schema is in `src/types.ts` (`Ship` → `Hold[]`, plus `Container[]`). Key rules:
  - **Invariant: container `Size === Width × Height × Length`** (SCU = cells occupied). Three rows (8/24/32 SCU) were buggy and fixed early. Keep this invariant when adding containers.
  - **Axes: Width = X** (left/right), **Height = Y** (up), **Z = back/front** — holds/sections call this **`Depth`**, containers still call it **`Length`**.
  - **Hold layout is a 3D grid** (`layoutHolds()` in `scene.ts`). Each hold has optional **`Row`** (front→back, Z) and **`Tier`** (vertical deck, Y); holds sharing a `Row`+`Tier` render **side-by-side along X** (left→right in array order). Defaults: `Row` = array index, `Tier` = 0 — so with neither set, holds lay out front→back (array[0] nearest the viewer, +Z), i.e. the original behavior. A row is sized to its deepest hold and a tier to its tallest (holds align into tracks); the grid is centered on X/Z and rests on the floor (Y=0), with `HOLD_GAP` between cells on every axis. All holds share one `holdsGroup`, so they orbit/zoom together.
  - **`Hold.MaxBoxSize`** = hard access cap: a hold rejects any container with `Size > MaxBoxSize`, independent of whether it would geometrically fit.
  - **`Hold.IsHidden`** = concealed bay; off by default, "Show hidden holds" toggles it.
  - **`Hold.Sections?`** = optional irregular (non-box) hull, a union of sub-boxes `{X,Y,Z,Width,Height,Depth}` (cell offsets/dims) inside the `Width×Height×Depth` bounding box. Omit for a plain full box. **Authored front-relative**: `X=0` left wall, `Y=0` floor, `Z=0` **front** (+Z) face — so a front-flush section is `Z=0`. (`holdSections()` converts `Z` to the engine's rear-relative indexing: `internalZ = Depth − Z − sectionDepth`.) Example: Caterpillar Front hold (5×3×6 bound) = a 5×2×6 base (`Z=0`) + a 5×1×4 front shelf (`Z=0`), leaving a 5×1×2 rear-top void.
  - `Hold.Mechanism` (Elevator/Ramp/Manual) — informational, currently unused.

## Files

| File | Role |
|------|------|
| `index.html` | 3-column shell: `#sidebar` (ship picker + palette), `#viewport` (canvas), `#summary` |
| `src/main.ts` | Bootstrap + all DOM/UI: load data, ship dropdown, build palette, selection state, summary rendering, Esc key |
| `src/scene.ts` | Three.js `SceneView` class: iso ortho camera + OrbitControls, hold rendering, raycast picking, hover ghost, place/remove block meshes, camera framing, `summary()` |
| `src/placement.ts` | **Pure cargo logic — no Three.js/DOM.** The heightmap model (see below) |
| `src/data.ts` | `loadCargoData()` — fetch the JSON |
| `src/types.ts` | `Ship` / `Hold` / `Container` / `CargoData` interfaces |
| `src/colors.ts` | container `Color` name → hex map, `hexCss()` |
| `src/style.css` | all styling |

## The placement model (the non-obvious core — read `src/placement.ts`)

**Gravity + full-support ⇒ every column is a gap-free stack from the floor.** So a hold's
occupancy is captured *exactly* by a **2D heightmap** `heights[x + z*W]` (per-column stack
height), not a 3D grid. This keeps drop/collision/removal trivial:

- `evaluateDrop(state, footprint, rawX, rawZ, maxSize, containerSize)` → `{x, z, restY, valid, reason}`. Clamps the min-corner into bounds; `restY` = tallest column under the footprint; **valid** requires: all those columns equal `restY` (flat landing = full support), `restY + h ≤ H` (headroom), `Size ≤ maxSize`, footprint fits the hold.
- `placeBox(...)` raises the footprint's columns to `restY + h` and records the box.
- `canRemove(state, box)` → box is removable **iff it is topmost in every column it occupies** (nothing stacked on it). `removeBox` lowers those columns back to `box.y`. ⇒ removal is **top-down only**, which preserves the gap-free invariant.
- **Footprint is kept separate from container dims** so the upcoming **rotation** feature just passes a swapped `{w, h, l}` — no changes needed to the model.
- **Irregular hulls (`Hold.Sections`):** `makeHoldState` precomputes per-column `colFloor`/`colCeil` (usable `y` span) from the section union — `colFloor < 0` ⇒ column outside the hull. `evaluateDrop` rejects footprints with any out-of-hull column, and headroom is checked **per column** against `colCeil` (not one flat `H`), so a tall box only fits where the hull is tall enough. `state.capacity` (Σ per-column span) replaces `W*H*L` for the summary. A plain box hold = one full-size section, so behavior is unchanged. `holdSections(hold)` returns the sections (defaulting to one full box), converting their front-relative `Z` to rear-relative, and is shared by the model and the renderer (the single choke point for that conversion). The renderer (`buildHullEdges`) voxelizes the union and draws only its **feature edges** (the stepped silhouette), so coplanar seams where sections meet aren't drawn — no interior clutter.

## Persistence (in-memory)

`SceneView.holdStates: Map<Hold, HoldState>` keeps each hold's cargo keyed by the `Hold`
object (stable for the session). `renderShip` rebuilds only the *meshes* each time; the
logical state is reused, so cargo survives ship switches and hidden-hold toggles.
`buildHoldView` looks the state up (creating it once) and re-adds a mesh for every box in
`state.boxes`. `resetScene` disposes meshes but never touches `holdStates`. Nothing is
saved across page reloads (in-memory only).

## Interaction (`src/scene.ts`)

- **Click vs. drag** is distinguished by a 5px threshold (`CLICK_THRESHOLD_PX`) so OrbitControls (orbit/pan) and click-to-place coexist. Left-click (no drag) = place; right-click (no drag) on a box = remove (contextmenu prevented); `pointerleave` hides the ghost.
- `pick()` raycasts against `pickables` = hold **floor planes** + placed **box bodies** (each tagged `userData.holdIndex` / `boxId`). Nearest hit → map `hit.point` to hold-local coords → cell = `floor(localX/Z)`. Floor plane yields the column even under a stack; a box-top hit yields the column to stack onto.
- **Ghost** = one reusable unit-cube mesh scaled to the footprint, colored green/red by validity, positioned via `hold.group.localToWorld`.
- **Rotation**: `rotateSelection()` (bound to `R` in `main.ts`) toggles `this.rotated`; `footprintOf(container, rotated)` swaps W↔L. Placed boxes store their resolved `w,h,l`, so a rotated box's mesh is just geometry built from swapped dims — no quaternion needed. Resets to unrotated when a new container is selected.
- **Two modes**: with a container selected = *stamp* mode (click places, drag orbits); with nothing selected (Esc) = *edit* mode (drag a box to move it).
- **Drag-to-move** (`scene.ts`, edit mode only): `pointerdown` on a movable box (`canRemove` is true) arms `grabCandidate` and disables OrbitControls; first move past the threshold lifts it (`removeBox` + remove mesh) into `dragState`; `pointerup` re-places via `placeBox` at the cursor, or snaps back to origin if the drop is invalid. Target hold = whatever's under the cursor, so moves can cross holds. A grab offset keeps the grabbed cell under the cursor. `pointermove`/`pointerup`/`pointercancel` are on `window` so the drag tracks off-canvas.
- **Camera**: `OrthographicCamera`; `ISO_DIR` is derived from `ISO_AZIMUTH_DEG = 45` + `ISO_ELEVATION_DEG = 30` at the top of `scene.ts` (single-number tweak). `frameHolds()` fits the frustum to the holds' bounding box.

## Design decisions (settled — confirm before changing)

- **Stack: web / Three.js**, chosen over Godot and Raylib_cs for max sharing (a link, no install).
- **Rotation: yes** — 90° **yaw** (swaps W↔L, keeps Height). Implemented; only orientations that fit can be placed. (Tipping a box onto its side is intentionally not supported.)
- **Placement: gravity + full support required** (not free-floating).
- **Auto-fill / packing recommendation: deferred.** 3D bin-packing is NP-hard; v1 only shows used/free SCU. Revisit later as a heuristic "pack it for me."

## Hosting on dadbot (home server)

Built as a static bundle and served by the **dadbot** Django project (`C:\Projects\dadbot`) at
`/projects/cargo/`. How it fits together:
- `vite.config.ts` sets `base: '/static/cargo/'` **for builds only** (dev stays at `/`), so built
  asset URLs and `import.meta.env.BASE_URL` resolve under dadbot's WhiteNoise static path.
- **`deploy-to-dadbot.ps1`** builds and vendors the output: JS/CSS/JSON → `dadbot/static/cargo/`,
  `index.html` → `dadbot/cargo/templates/cargo/index.html`. The built bundle is committed in dadbot
  (its `static/` is tracked; `staticfiles/` is the gitignored `collectstatic` output).
- dadbot side: a small `cargo` app (view renders `cargo/index.html`), `'cargo'` in `INSTALLED_APPS`,
  and `path('projects/cargo/', include('cargo.urls'))` in `dadbot/urls.py`.

**Update flow:** `.\deploy-to-dadbot.ps1` → in dadbot `python manage.py collectstatic --noinput` →
restart gunicorn. dadbot stays Node-free — the build happens here; only static output is vendored.

## Status — done

Data load + ship picker (+ **manufacturer filter**: "All Ships" default, per-session) · isometric hold rendering (1 SCU/cell, front→back layout, hidden-hold
toggle) · container palette · click-to-place with gravity-drop, bounds, MaxBoxSize, headroom, and
full-support collision · right-click top-down removal · **90° yaw rotation** (`R`) · **drag-to-move** placed boxes (incl. across holds) · **multi-hold ships** (3D grid layout via `Row`/`Tier`: front→back, side-by-side, stacked decks; shared orbit/zoom) · **irregular hulls** (`Hold.Sections` union of sub-boxes; per-column ceilings) · live load summary (used/free SCU + count per size; info panel shows **usable** capacity via `holdCapacity()`) · **loads persist** across ship / hidden-hold toggles (in-memory, per session) · **Clear all cargo** button (per ship, confirmed).

## Roadmap

The app now covers the user's original brief. One optional item from that brief remains:
- **Auto-fill recommendation** — "fewest boxes to fill the remaining space." Explicitly deferred in v1 (3D bin-packing is NP-hard); revisit as a heuristic only if the user asks.

Optional ideas — suggestions only, NOT requested; confirm before building:
- PNG export · full 3D rotation (tip onto side) · rotate-while-dragging · per-hold clear.

Dropped: a shareable loadout URL — I proposed it repeatedly, but the user confirmed they don't want it. Don't resurrect it.

## Known limitations / gotchas

- Loads persist **in memory only** (per session, keyed by hold). A page reload — including editing data/source in dev — clears everything. (A "Clear all cargo" button exists for intentional resets.) Hidden holds keep their cargo but it isn't counted in the summary/capacity until shown.
- Rotation is **yaw-only** (spins around vertical, swaps W↔L); boxes can't be tipped onto their side (keeps a consistent "up").
- Removal is top-down only.
- Pointing at a box's *vertical side face* can occasionally target the adjacent column; the ghost shows the real landing spot.
- **Naming asymmetry (intentional):** holds/sections use `Depth` (Z) and `MaxBoxSize`; **containers still use `Length`** for their Z dim (`Size = Width × Height × Length`). Renamed holds/sections only, by user request — don't "fix" the container field.
- **3D layout uses one `HOLD_GAP` (1.5) on every axis**, so stacked tiers float ~1.5 SCU above the deck below (decks don't sit flush). Cosmetic; make the Y gap separately tunable if the user wants tighter decks. Left/right within a `Row`+`Tier` group is **array order** (first = leftmost).
- ~500 kB JS bundle is just Three.js (expected).
- `npm audit` flags moderate issues in Vite's dev-only toolchain — not shipped; ignore for a local tool.
