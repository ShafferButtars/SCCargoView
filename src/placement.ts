import type { Container, Hold } from './types';

/**
 * Pure cargo-placement logic — no Three.js, no DOM.
 *
 * Model: gravity + full-support means a box always lands on a flat surface and
 * every column is a gap-free stack from the floor. So a hold's occupancy is
 * captured exactly by a 2D heightmap: `heights[x + z*W]` = stack height of that
 * column. This makes drop, collision, and top-down removal simple and correct.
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

export function makeHoldState(hold: Hold): HoldState {
  return {
    hold,
    W: hold.Width,
    H: hold.Height,
    L: hold.Length,
    heights: new Array(hold.Width * hold.Length).fill(0),
    boxes: [],
  };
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
  const { W, H, L, heights } = state;

  if (fp.w > W || fp.l > L) {
    return { x: 0, z: 0, restY: 0, valid: false, reason: 'too big for this hold' };
  }

  const x = clamp(rawX, 0, W - fp.w);
  const z = clamp(rawZ, 0, L - fp.l);

  if (containerSize > maxSize) {
    return { x, z, restY: 0, valid: false, reason: `over hold max (${maxSize} SCU)` };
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

  if (restY + fp.h > H) {
    return { x, z, restY, valid: false, reason: 'not enough headroom' };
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
