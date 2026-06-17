import type { Container, Hold, HoldSection } from './types';

/**
 * Pure cargo-placement logic — no Three.js, no DOM.
 *
 * Model: gravity + full-support means a box always lands on a flat surface and
 * every column is a gap-free stack from the floor. So a hold's occupancy is
 * captured exactly by a 2D heightmap: `heights[x + z*W]` = stack height of that
 * column. This makes drop, collision, and top-down removal simple and correct.
 *
 * Irregular hulls: a hold can be a union of sub-boxes (`Hold.Sections`). From
 * that union we precompute, per column, the usable vertical span `[colFloor,
 * colCeil)` — `colFloor < 0` means the column is outside the hull. The headroom
 * check then uses each column's own ceiling instead of one flat height, so a
 * tall box only fits where the hull is tall enough. A plain box hold is just the
 * special case of a single full-size section, so the model is unchanged for it.
 */

export interface Footprint {
  w: number;
  h: number;
  l: number;
}

export interface PlacedBox {
  id: number;
  container: Container;
  /** min-corner cell coords */
  x: number;
  y: number;
  z: number;
  /** footprint (kept separate from container dims so rotation can vary it later) */
  w: number;
  h: number;
  l: number;
}

export interface HoldState {
  hold: Hold;
  W: number;
  H: number;
  L: number;
  /** column stack heights, length W*L, indexed x + z*W */
  heights: number[];
  /** per-column lowest usable y (the hull floor); < 0 ⇒ column outside the hull */
  colFloor: number[];
  /** per-column ceiling: usable y range is [colFloor, colCeil) */
  colCeil: number[];
  /** usable volume in SCU (Σ per-column span); replaces W*H*L for irregular holds */
  capacity: number;
  boxes: PlacedBox[];
}

export interface DropResult {
  /** clamped min-corner where the box would land */
  x: number;
  z: number;
  restY: number;
  valid: boolean;
  reason: string;
}

const col = (x: number, z: number, W: number): number => x + z * W;

/**
 * A hold's sub-boxes, defaulting to one full-size section when none are given.
 *
 * Sections are authored **front-relative**: `Z = 0` is flush with the front (+Z)
 * face. The engine and renderer index columns from the rear (`z = 0`), so we
 * convert to rear-relative here — the single choke point both consume.
 */
export function holdSections(hold: Hold): HoldSection[] {
  if (!hold.Sections || hold.Sections.length === 0) {
    return [{ X: 0, Y: 0, Z: 0, Width: hold.Width, Height: hold.Height, Depth: hold.Depth }];
  }
  return hold.Sections.map((s) => ({ ...s, Z: hold.Depth - s.Z - s.Depth }));
}

/** Per-column usable vertical span derived from a hold's section union. */
interface Hull {
  W: number;
  H: number;
  L: number;
  /** per-column lowest usable y; < 0 ⇒ column outside the hull */
  colFloor: number[];
  /** per-column ceiling: usable y range is [colFloor, colCeil) */
  colCeil: number[];
  /** usable volume in SCU (Σ per-column span) */
  capacity: number;
}

function computeHull(hold: Hold): Hull {
  const W = hold.Width;
  const H = hold.Height;
  const L = hold.Depth;
  const sections = holdSections(hold);

  const colFloor = new Array(W * L).fill(-1);
  const colCeil = new Array(W * L).fill(0);
  let capacity = 0;

  // For each column, mark which y-cells the section union fills, then keep the
  // contiguous run from the lowest filled cell up — cargo can't float over a gap.
  for (let z = 0; z < L; z++) {
    for (let x = 0; x < W; x++) {
      const filled = new Array(H).fill(false);
      for (const s of sections) {
        if (x < s.X || x >= s.X + s.Width) continue;
        if (z < s.Z || z >= s.Z + s.Depth) continue;
        for (let y = s.Y; y < s.Y + s.Height && y < H; y++) filled[y] = true;
      }
      const floor = filled.indexOf(true);
      if (floor < 0) continue;
      let ceil = floor;
      while (ceil < H && filled[ceil]) ceil++;
      const c = col(x, z, W);
      colFloor[c] = floor;
      colCeil[c] = ceil;
      capacity += ceil - floor;
    }
  }

  return { W, H, L, colFloor, colCeil, capacity };
}

/** Usable volume of a hold in SCU (the section union, not the bounding box). */
export function holdCapacity(hold: Hold): number {
  return computeHull(hold).capacity;
}

export function makeHoldState(hold: Hold): HoldState {
  const { W, H, L, colFloor, colCeil, capacity } = computeHull(hold);

  // Empty columns rest at their hull floor (0 for a plain box). Out-of-hull
  // columns (floor < 0) are never placed on, so a harmless 0 is fine.
  const heights = colFloor.map((f) => Math.max(0, f));

  return { hold, W, H, L, heights, colFloor, colCeil, capacity, boxes: [] };
}

/**
 * Given a target column (rawX,rawZ) and a footprint, work out where the box
 * lands and whether that placement is legal. The min-corner is clamped so the
 * footprint stays inside the hold.
 */
export function evaluateDrop(
  state: HoldState,
  fp: Footprint,
  rawX: number,
  rawZ: number,
  maxSize: number,
  containerSize: number,
): DropResult {
  const { W, L, heights, colFloor, colCeil } = state;

  if (fp.w > W || fp.l > L) {
    return { x: 0, z: 0, restY: 0, valid: false, reason: 'too big for this hold' };
  }

  const x = clamp(rawX, 0, W - fp.w);
  const z = clamp(rawZ, 0, L - fp.l);

  if (containerSize > maxSize) {
    return { x, z, restY: 0, valid: false, reason: `over hold max (${maxSize} SCU)` };
  }

  // Every column under the footprint must be inside the hull shape.
  for (let dz = 0; dz < fp.l; dz++) {
    for (let dx = 0; dx < fp.w; dx++) {
      if (colFloor[col(x + dx, z + dz, W)] < 0) {
        return { x, z, restY: 0, valid: false, reason: 'outside hold shape' };
      }
    }
  }

  // Landing height = tallest column under the footprint.
  let restY = 0;
  for (let dz = 0; dz < fp.l; dz++) {
    for (let dx = 0; dx < fp.w; dx++) {
      restY = Math.max(restY, heights[col(x + dx, z + dz, W)]);
    }
  }

  // Full support: every column under the footprint must reach restY (flat landing).
  for (let dz = 0; dz < fp.l; dz++) {
    for (let dx = 0; dx < fp.w; dx++) {
      if (heights[col(x + dx, z + dz, W)] !== restY) {
        return { x, z, restY, valid: false, reason: 'no full support (uneven)' };
      }
    }
  }

  // Headroom is per-column: the box must clear each column's own ceiling.
  for (let dz = 0; dz < fp.l; dz++) {
    for (let dx = 0; dx < fp.w; dx++) {
      if (restY + fp.h > colCeil[col(x + dx, z + dz, W)]) {
        return { x, z, restY, valid: false, reason: 'not enough headroom' };
      }
    }
  }

  return { x, z, restY, valid: true, reason: '' };
}

export function placeBox(
  state: HoldState,
  container: Container,
  fp: Footprint,
  x: number,
  z: number,
  restY: number,
  id: number,
): PlacedBox {
  const box: PlacedBox = { id, container, x, y: restY, z, w: fp.w, h: fp.h, l: fp.l };
  for (let dz = 0; dz < fp.l; dz++) {
    for (let dx = 0; dx < fp.w; dx++) {
      state.heights[col(x + dx, z + dz, state.W)] = restY + fp.h;
    }
  }
  state.boxes.push(box);
  return box;
}

/** A box can be removed only if nothing rests on it (topmost in every column). */
export function canRemove(state: HoldState, box: PlacedBox): boolean {
  for (let dz = 0; dz < box.l; dz++) {
    for (let dx = 0; dx < box.w; dx++) {
      if (state.heights[col(box.x + dx, box.z + dz, state.W)] !== box.y + box.h) {
        return false;
      }
    }
  }
  return true;
}

export function removeBox(state: HoldState, box: PlacedBox): boolean {
  if (!canRemove(state, box)) return false;
  for (let dz = 0; dz < box.l; dz++) {
    for (let dx = 0; dx < box.w; dx++) {
      state.heights[col(box.x + dx, box.z + dz, state.W)] = box.y;
    }
  }
  const i = state.boxes.indexOf(box);
  if (i >= 0) state.boxes.splice(i, 1);
  return true;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(v, hi));
}
