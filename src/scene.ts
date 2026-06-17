import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Container, Hold, HoldSection, Ship } from './types';
import {
  makeHoldState,
  holdSections,
  evaluateDrop,
  placeBox,
  canRemove,
  removeBox,
} from './placement';
import type { DropResult, Footprint, HoldState, PlacedBox } from './placement';
import { containerColor } from './colors';

/**
 * Camera view direction, derived from two angles so it's easy to retune:
 *  - azimuth: rotation around vertical (45deg = corner-on, the classic iso look)
 *  - elevation: tilt above the horizontal floor (lower = shallower / more "2.5D")
 */
const ISO_AZIMUTH_DEG = 45;
const ISO_ELEVATION_DEG = 30;

const ISO_DIR = ((): THREE.Vector3 => {
  const az = (ISO_AZIMUTH_DEG * Math.PI) / 180;
  const el = (ISO_ELEVATION_DEG * Math.PI) / 180;
  const cosEl = Math.cos(el);
  return new THREE.Vector3(Math.sin(az) * cosEl, Math.sin(el), Math.cos(az) * cosEl).normalize();
})();

const HOLD_GAP = 1.5;
const COLOR_BG = 0x0e1014;
const COLOR_GRID = 0x39424f;
const COLOR_VOLUME = 0x4fd1ff;
const COLOR_VOLUME_HIDDEN = 0xff8a5c;
const COLOR_FLOOR = 0x161b22;
const COLOR_EDGE = 0x10141a;
const COLOR_GHOST_OK = 0x22c55e;
const COLOR_GHOST_BAD = 0xef4444;
const CLICK_THRESHOLD_PX = 5;

interface HoldView {
  index: number;
  state: HoldState;
  group: THREE.Group;
  boxMeshes: Map<number, THREE.Group>;
}

interface DragState {
  origHold: HoldView;
  container: Container;
  fp: Footprint;
  origX: number;
  origZ: number;
  /** which cell within the box was grabbed, so it stays under the cursor */
  offsetX: number;
  offsetZ: number;
}

export interface SizeCount {
  size: number;
  name: string;
  color: number;
  count: number;
}

export interface LoadSummary {
  capacity: number;
  used: number;
  free: number;
  counts: SizeCount[];
}

interface Pick {
  holdView: HoldView;
  cellX: number;
  cellZ: number;
  boxId?: number;
}

export class SceneView {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.OrthographicCamera;
  private readonly controls: OrbitControls;
  private readonly holdsGroup = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private frustumSize = 20;

  private holdViews: HoldView[] = [];
  private pickables: THREE.Object3D[] = [];
  /** Persistent per-hold cargo, keyed by Hold object, so loads survive ship / hidden-hold toggles. */
  private readonly holdStates = new Map<Hold, HoldState>();

  private selected: Container | null = null;
  private readonly ghost: THREE.Mesh;
  private readonly ghostEdges: THREE.LineSegments;
  private hoverHold: HoldView | null = null;
  private lastDrop: DropResult | null = null;
  private nextId = 1;

  private downX = 0;
  private downY = 0;
  private downButton = -1;
  private dragging = false;
  private lastPointer: { x: number; y: number } | null = null;

  /** 90° yaw applied to the container currently being placed (swaps W <-> L). */
  private rotated = false;

  /** A movable box pressed (left button, no container selected) but not yet lifted. */
  private grabCandidate: { holdView: HoldView; box: PlacedBox; downCellX: number; downCellZ: number } | null = null;
  /** A box currently being dragged to a new spot (lifted out of occupancy). */
  private dragState: DragState | null = null;

  /** Called whenever the placed-box set changes (for the summary panel). */
  onChange: (() => void) | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const { width, height } = this.viewportSize();

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height, false);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(COLOR_BG);

    const aspect = width / height;
    this.camera = new THREE.OrthographicCamera(
      (-this.frustumSize * aspect) / 2,
      (this.frustumSize * aspect) / 2,
      this.frustumSize / 2,
      -this.frustumSize / 2,
      0.1,
      2000,
    );
    this.camera.position.copy(ISO_DIR.clone().multiplyScalar(200));
    this.camera.lookAt(0, 0, 0);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const key = new THREE.DirectionalLight(0xffffff, 0.85);
    key.position.set(12, 22, 8);
    this.scene.add(key);

    this.scene.add(this.holdsGroup);

    // Reusable placement ghost (a unit cube scaled to the active footprint).
    const ghostGeo = new THREE.BoxGeometry(1, 1, 1);
    this.ghost = new THREE.Mesh(
      ghostGeo,
      new THREE.MeshBasicMaterial({ color: COLOR_GHOST_OK, transparent: true, opacity: 0.32, depthWrite: false }),
    );
    this.ghostEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(ghostGeo),
      new THREE.LineBasicMaterial({ color: COLOR_GHOST_OK }),
    );
    this.ghost.add(this.ghostEdges);
    this.ghost.visible = false;
    this.ghost.renderOrder = 5;
    this.scene.add(this.ghost);

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointerleave', this.onPointerLeave);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    // move/up live on window so a box drag keeps tracking even off the canvas
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('resize', () => this.onResize());

    this.animate();
  }

  // --- public API -----------------------------------------------------------

  /** Rebuilds the scene for a ship; resets any placed cargo. */
  renderShip(ship: Ship, showHidden: boolean): void {
    this.resetScene();

    const holds = showHidden ? ship.Holds : ship.Holds.filter((h) => !h.IsHidden);
    if (holds.length === 0) {
      this.onChange?.();
      return;
    }

    layoutHolds(holds).forEach(({ hold, index, x, y, z }) => {
      const view = this.buildHoldView(hold, index);
      view.group.position.set(x, y, z);
      this.holdsGroup.add(view.group);
      this.holdViews.push(view);
    });

    this.frameHolds();
    this.onChange?.();
  }

  setSelectedContainer(container: Container | null): void {
    this.selected = container;
    this.rotated = false;
    if (!container) {
      this.ghost.visible = false;
      this.lastDrop = null;
    }
  }

  /** Toggle the active container's 90° orientation and refresh the ghost in place. */
  rotateSelection(): void {
    if (!this.selected) return;
    this.rotated = !this.rotated;
    if (this.lastPointer) this.updateHover(this.lastPointer.x, this.lastPointer.y);
  }

  summary(): LoadSummary {
    let capacity = 0;
    let used = 0;
    const bySize = new Map<number, { container: Container; count: number }>();

    for (const hv of this.holdViews) {
      capacity += hv.state.capacity;
      for (const box of hv.state.boxes) {
        used += box.container.Size;
        const entry = bySize.get(box.container.Size) ?? { container: box.container, count: 0 };
        entry.count += 1;
        bySize.set(box.container.Size, entry);
      }
    }

    const counts: SizeCount[] = [...bySize.values()]
      .sort((a, b) => a.container.Size - b.container.Size)
      .map((e) => ({
        size: e.container.Size,
        name: e.container.Name,
        color: containerColor(e.container.Color),
        count: e.count,
      }));

    return { capacity, used, free: capacity - used, counts };
  }

  /** Total placed boxes across the given holds (includes holds not currently shown). */
  shipBoxCount(holds: Hold[]): number {
    let n = 0;
    for (const hold of holds) n += this.holdStates.get(hold)?.boxes.length ?? 0;
    return n;
  }

  /** Drop all saved cargo for the given holds; the next render rebuilds them empty. */
  forgetHolds(holds: Hold[]): void {
    for (const hold of holds) this.holdStates.delete(hold);
  }

  // --- pointer interaction --------------------------------------------------

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.downX = e.clientX;
    this.downY = e.clientY;
    this.downButton = e.button;
    this.dragging = false;

    // Edit mode (no container selected): pressing a movable box arms a drag and
    // suspends OrbitControls so the move doesn't also orbit the camera.
    if (e.button === 0 && this.selected === null) {
      const pick = this.pick(e.clientX, e.clientY);
      if (pick && pick.boxId !== undefined) {
        const box = pick.holdView.state.boxes.find((b) => b.id === pick.boxId);
        if (box && canRemove(pick.holdView.state, box)) {
          this.grabCandidate = { holdView: pick.holdView, box, downCellX: pick.cellX, downCellZ: pick.cellZ };
          this.controls.enabled = false;
        }
      }
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.downButton !== -1) {
      const dist = Math.hypot(e.clientX - this.downX, e.clientY - this.downY);
      if (dist > CLICK_THRESHOLD_PX) this.dragging = true;
    }
    this.lastPointer = { x: e.clientX, y: e.clientY };
    if (this.grabCandidate && !this.dragState && this.dragging) this.liftGrab();
    this.updateHover(e.clientX, e.clientY);
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    const wasClick = !this.dragging;
    const button = this.downButton;
    this.downButton = -1;

    // Finish a box drag: drop it (or snap home) and restore orbiting.
    if (this.dragState) {
      this.dropDrag(e.clientX, e.clientY);
      this.dragState = null;
      this.grabCandidate = null;
      this.controls.enabled = true;
      return;
    }
    // Pressed a box but never moved it: release with no change, restore orbiting.
    if (this.grabCandidate) {
      this.grabCandidate = null;
      this.controls.enabled = true;
      return;
    }

    if (!wasClick) return;
    const pick = this.pick(e.clientX, e.clientY);
    if (!pick) return;
    if (button === 0) this.tryPlace(pick);
    else if (button === 2) this.tryRemove(pick);
  };

  private readonly onPointerLeave = (): void => {
    if (this.dragState) return; // a drag in progress keeps its ghost
    this.hoverHold = null;
    this.lastDrop = null;
    this.ghost.visible = false;
  };

  private readonly onPointerCancel = (): void => {
    if (this.dragState) {
      this.restoreToOrigin(this.dragState);
      this.dragState = null;
      this.ghost.visible = false;
      this.onChange?.();
    }
    this.grabCandidate = null;
    this.downButton = -1;
    this.controls.enabled = true;
  };

  private tryPlace(pick: Pick): void {
    if (!this.selected) return;
    const fp = footprintOf(this.selected, this.rotated);
    const drop = evaluateDrop(
      pick.holdView.state,
      fp,
      pick.cellX,
      pick.cellZ,
      pick.holdView.state.hold.MaxBoxSize,
      this.selected.Size,
    );
    if (!drop.valid) return;
    const box = placeBox(pick.holdView.state, this.selected, fp, drop.x, drop.z, drop.restY, this.nextId++);
    this.addBoxMesh(pick.holdView, box);
    this.onChange?.();
  }

  private tryRemove(pick: Pick): void {
    if (pick.boxId === undefined) return;
    const hv = pick.holdView;
    const box = hv.state.boxes.find((b) => b.id === pick.boxId);
    if (!box || !canRemove(hv.state, box)) return;
    removeBox(hv.state, box);
    this.removeBoxMesh(hv, box);
    this.onChange?.();
  }

  private updateHover(clientX: number, clientY: number): void {
    if (this.dragState) {
      this.updateDragGhost(clientX, clientY);
      return;
    }
    if (!this.selected) {
      this.hoverHold = null;
      this.lastDrop = null;
      this.ghost.visible = false;
      return;
    }
    const pick = this.pick(clientX, clientY);
    if (!pick) {
      this.hoverHold = null;
      this.lastDrop = null;
      this.ghost.visible = false;
      return;
    }
    const fp = footprintOf(this.selected, this.rotated);
    this.hoverHold = pick.holdView;
    this.lastDrop = evaluateDrop(
      pick.holdView.state,
      fp,
      pick.cellX,
      pick.cellZ,
      pick.holdView.state.hold.MaxBoxSize,
      this.selected.Size,
    );
    this.updateGhost(fp);
  }

  /** First movement after grabbing: lift the box out of occupancy and start dragging. */
  private liftGrab(): void {
    const gc = this.grabCandidate;
    if (!gc) return;
    const box = gc.box;
    const offsetX = Math.max(0, Math.min(gc.downCellX - box.x, box.w - 1));
    const offsetZ = Math.max(0, Math.min(gc.downCellZ - box.z, box.l - 1));
    removeBox(gc.holdView.state, box);
    this.removeBoxMesh(gc.holdView, box);
    this.dragState = {
      origHold: gc.holdView,
      container: box.container,
      fp: { w: box.w, h: box.h, l: box.l },
      origX: box.x,
      origZ: box.z,
      offsetX,
      offsetZ,
    };
    this.grabCandidate = null;
  }

  private updateDragGhost(clientX: number, clientY: number): void {
    const ds = this.dragState;
    if (!ds) return;
    const pick = this.pick(clientX, clientY);
    if (!pick) {
      this.hoverHold = null;
      this.lastDrop = null;
      this.ghost.visible = false;
      return;
    }
    this.hoverHold = pick.holdView;
    this.lastDrop = evaluateDrop(
      pick.holdView.state,
      ds.fp,
      pick.cellX - ds.offsetX,
      pick.cellZ - ds.offsetZ,
      pick.holdView.state.hold.MaxBoxSize,
      ds.container.Size,
    );
    this.updateGhost(ds.fp);
  }

  private dropDrag(clientX: number, clientY: number): void {
    const ds = this.dragState;
    if (!ds) return;
    this.ghost.visible = false;

    const pick = this.pick(clientX, clientY);
    if (pick) {
      const target = pick.holdView;
      const drop = evaluateDrop(
        target.state,
        ds.fp,
        pick.cellX - ds.offsetX,
        pick.cellZ - ds.offsetZ,
        target.state.hold.MaxBoxSize,
        ds.container.Size,
      );
      if (drop.valid) {
        const box = placeBox(target.state, ds.container, ds.fp, drop.x, drop.z, drop.restY, this.nextId++);
        this.addBoxMesh(target, box);
        this.onChange?.();
        return;
      }
    }
    // Invalid or off-grid drop: snap back to where it came from.
    this.restoreToOrigin(ds);
    this.onChange?.();
  }

  private restoreToOrigin(ds: DragState): void {
    const drop = evaluateDrop(
      ds.origHold.state,
      ds.fp,
      ds.origX,
      ds.origZ,
      ds.origHold.state.hold.MaxBoxSize,
      ds.container.Size,
    );
    const restY = drop.valid ? drop.restY : 0;
    const box = placeBox(ds.origHold.state, ds.container, ds.fp, ds.origX, ds.origZ, restY, this.nextId++);
    this.addBoxMesh(ds.origHold, box);
  }

  private updateGhost(fp: Footprint): void {
    if (!this.hoverHold || !this.lastDrop) {
      this.ghost.visible = false;
      return;
    }
    const d = this.lastDrop;
    this.ghost.scale.set(fp.w, fp.h, fp.l);
    const center = new THREE.Vector3(d.x + fp.w / 2, d.restY + fp.h / 2, d.z + fp.l / 2);
    this.hoverHold.group.localToWorld(center);
    this.ghost.position.copy(center);

    const color = d.valid ? COLOR_GHOST_OK : COLOR_GHOST_BAD;
    (this.ghost.material as THREE.MeshBasicMaterial).color.setHex(color);
    (this.ghostEdges.material as THREE.LineBasicMaterial).color.setHex(color);
    this.ghost.visible = true;
  }

  private pick(clientX: number, clientY: number): Pick | null {
    this.holdsGroup.updateMatrixWorld(true);
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickables, false);
    if (hits.length === 0) return null;

    const hit = hits[0];
    const data = hit.object.userData as { holdIndex: number; boxId?: number };
    const holdView = this.holdViews[data.holdIndex];
    if (!holdView) return null;

    const local = holdView.group.worldToLocal(hit.point.clone());
    return {
      holdView,
      cellX: Math.floor(local.x),
      cellZ: Math.floor(local.z),
      boxId: data.boxId,
    };
  }

  // --- scene building -------------------------------------------------------

  private buildHoldView(hold: Hold, index: number): HoldView {
    const group = new THREE.Group();
    const { Width: W, Height: H, Depth: L } = hold;
    const volumeColor = hold.IsHidden ? COLOR_VOLUME_HIDDEN : COLOR_VOLUME;

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(W, L),
      new THREE.MeshBasicMaterial({ color: COLOR_FLOOR, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(W / 2, 0, L / 2);
    floor.userData = { holdIndex: index };
    group.add(floor);
    this.pickables.push(floor);

    group.add(makeFloorGrid(W, L, COLOR_GRID));

    // Outline only the union's feature edges (its stepped silhouette), so the
    // seams where sections meet don't clutter the view. A plain box hold reduces
    // to the 12 edges of a single box.
    group.add(buildHullEdges(holdSections(hold), W, H, L, volumeColor));

    const label = makeTextSprite(`${hold.Name}  ·  max ${hold.MaxBoxSize}`, volumeColor);
    label.position.set(W / 2, H + 0.9, L / 2);
    group.add(label);

    let state = this.holdStates.get(hold);
    if (!state) {
      state = makeHoldState(hold);
      this.holdStates.set(hold, state);
    }

    const view: HoldView = { index, state, group, boxMeshes: new Map() };
    // Re-create meshes for any cargo persisted from a previous render of this hold.
    for (const box of state.boxes) this.addBoxMesh(view, box);
    return view;
  }

  private addBoxMesh(hv: HoldView, box: PlacedBox): void {
    const group = new THREE.Group();
    group.position.set(box.x, box.y, box.z);

    const color = containerColor(box.container.Color);
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(box.w, box.h, box.l),
      new THREE.MeshLambertMaterial({ color }),
    );
    body.position.set(box.w / 2, box.h / 2, box.l / 2);
    body.userData = { holdIndex: hv.index, boxId: box.id };
    group.add(body);

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(body.geometry),
      new THREE.LineBasicMaterial({ color: COLOR_EDGE }),
    );
    edges.position.copy(body.position);
    group.add(edges);

    const texture = makeNumberTexture(String(box.container.Size));
    addFaceLabels(group, box.w, box.h, box.l, texture);

    hv.group.add(group);
    hv.boxMeshes.set(box.id, group);
    this.pickables.push(body);
  }

  private removeBoxMesh(hv: HoldView, box: PlacedBox): void {
    const group = hv.boxMeshes.get(box.id);
    if (!group) return;
    hv.group.remove(group);
    disposeTree(group);
    hv.boxMeshes.delete(box.id);
    this.pickables = this.pickables.filter((p) => (p.userData as { boxId?: number }).boxId !== box.id);
  }

  private resetScene(): void {
    for (const child of [...this.holdsGroup.children]) disposeTree(child);
    this.holdsGroup.clear();
    this.holdViews = [];
    this.pickables = [];
    this.hoverHold = null;
    this.lastDrop = null;
    this.dragState = null;
    this.grabCandidate = null;
    this.controls.enabled = true;
    this.ghost.visible = false;
  }

  // --- camera framing -------------------------------------------------------

  private frameHolds(): void {
    const box = new THREE.Box3().setFromObject(this.holdsGroup);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;

    this.frustumSize = maxDim * 1.6;
    this.applyFrustum();

    this.camera.position.copy(center).add(ISO_DIR.clone().multiplyScalar(maxDim * 6 + 50));
    this.controls.target.copy(center);
    this.controls.update();
  }

  private applyFrustum(): void {
    const { width, height } = this.viewportSize();
    const aspect = width / height;
    this.camera.left = (-this.frustumSize * aspect) / 2;
    this.camera.right = (this.frustumSize * aspect) / 2;
    this.camera.top = this.frustumSize / 2;
    this.camera.bottom = -this.frustumSize / 2;
    this.camera.updateProjectionMatrix();
  }

  private onResize(): void {
    const { width, height } = this.viewportSize();
    this.renderer.setSize(width, height, false);
    this.applyFrustum();
  }

  private viewportSize(): { width: number; height: number } {
    const parent = this.canvas.parentElement as HTMLElement;
    return { width: parent.clientWidth || 1, height: parent.clientHeight || 1 };
  }

  private readonly animate = (): void => {
    requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };
}

interface HoldPlacement {
  hold: Hold;
  /** array index in ship.Holds — kept stable for pick mapping (userData.holdIndex) */
  index: number;
  /** min-corner world position */
  x: number;
  y: number;
  z: number;
}

/**
 * 3D grid layout of a ship's holds. Holds sharing a (Row, Tier) sit side-by-side
 * along X; rows run front (+Z) → back; tiers stack from the floor (Y=0) up. The
 * grid is centred on X and Z, and rests on the floor in Y. A row is as deep as
 * its deepest hold and a tier as tall as its tallest, so holds align into tracks.
 * Defaults (Row = array index, Tier = 0) reproduce the plain front→back layout.
 */
function layoutHolds(holds: Hold[]): HoldPlacement[] {
  const cells = holds.map((hold, index) => ({
    hold,
    index,
    row: hold.Row ?? index,
    tier: hold.Tier ?? 0,
  }));

  const rows = [...new Set(cells.map((c) => c.row))].sort((a, b) => a - b);
  const tiers = [...new Set(cells.map((c) => c.tier))].sort((a, b) => a - b);

  const rowDepth = new Map<number, number>();
  for (const r of rows) {
    rowDepth.set(r, Math.max(...cells.filter((c) => c.row === r).map((c) => c.hold.Depth)));
  }
  const tierHeight = new Map<number, number>();
  for (const t of tiers) {
    tierHeight.set(t, Math.max(...cells.filter((c) => c.tier === t).map((c) => c.hold.Height)));
  }

  // Z: rows front (+Z) → back, centred on 0; rowFront is each row's +Z edge.
  const totalDepth = rows.reduce((s, r) => s + rowDepth.get(r)!, 0) + HOLD_GAP * (rows.length - 1);
  const rowFront = new Map<number, number>();
  let zCursor = totalDepth / 2;
  for (const r of rows) {
    rowFront.set(r, zCursor);
    zCursor -= rowDepth.get(r)! + HOLD_GAP;
  }

  // Y: tiers bottom → top, resting on the floor (Y=0).
  const tierBottom = new Map<number, number>();
  let yCursor = 0;
  for (const t of tiers) {
    tierBottom.set(t, yCursor);
    yCursor += tierHeight.get(t)! + HOLD_GAP;
  }

  // X: spread each (row, tier) group side-by-side in array order, centred on 0.
  const groups = new Map<string, typeof cells>();
  for (const c of cells) {
    const key = `${c.row}|${c.tier}`;
    const g = groups.get(key);
    if (g) g.push(c);
    else groups.set(key, [c]);
  }
  const xMin = new Map<number, number>();
  for (const g of groups.values()) {
    const groupWidth = g.reduce((s, c) => s + c.hold.Width, 0) + HOLD_GAP * (g.length - 1);
    let xCursor = -groupWidth / 2;
    for (const c of g) {
      xMin.set(c.index, xCursor);
      xCursor += c.hold.Width + HOLD_GAP;
    }
  }

  return cells.map((c) => ({
    hold: c.hold,
    index: c.index,
    x: xMin.get(c.index)!,
    y: tierBottom.get(c.tier)!,
    z: rowFront.get(c.row)! - c.hold.Depth,
  }));
}

function footprintOf(c: Container, rotated: boolean): Footprint {
  // Yaw (around vertical): swap Width <-> Length, keep Height so the box still
  // rests on its proper bottom face. Square footprints (W === L) are unaffected.
  return rotated
    ? { w: c.Length, h: c.Height, l: c.Width }
    : { w: c.Width, h: c.Height, l: c.Length };
}

/**
 * Wireframe outline of an irregular hull (a union of sub-boxes), drawing only its
 * *feature* edges so coplanar seams where sections meet don't clutter the view.
 *
 * Voxelizes the union into a W×H×L cell grid, then for every grid edge inspects
 * the (up to) 4 cells around it: an edge is a feature edge unless those cells form
 * a flat face running straight through it. Concretely, with `n` of the 4 cells
 * filled — n∈{1,3} is a convex/concave corner (draw); n===2 draws only when the
 * two filled cells are diagonal (a true edge), and skips when they're adjacent
 * (the edge sits mid-face); n∈{0,4} is empty space or solid interior (skip).
 */
function buildHullEdges(
  sections: HoldSection[],
  W: number,
  H: number,
  L: number,
  color: number,
): THREE.LineSegments {
  const idx = (x: number, y: number, z: number): number => x + y * W + z * W * H;
  const occ = new Uint8Array(W * H * L);
  for (const s of sections) {
    for (let z = s.Z; z < s.Z + s.Depth && z < L; z++)
      for (let y = s.Y; y < s.Y + s.Height && y < H; y++)
        for (let x = s.X; x < s.X + s.Width && x < W; x++) occ[idx(x, y, z)] = 1;
  }
  const cell = (x: number, y: number, z: number): number =>
    x < 0 || y < 0 || z < 0 || x >= W || y >= H || z >= L ? 0 : occ[idx(x, y, z)];

  // a,b,c,d are the 4 cells around an edge, laid out as a 2×2 in the perpendicular
  // plane (a=(0,0) b=(0,1) c=(1,0) d=(1,1)).
  const isFeature = (a: number, b: number, c: number, d: number): boolean => {
    const n = a + b + c + d;
    if (n === 1 || n === 3) return true;
    if (n === 2) return (!!a && !!d && !b && !c) || (!!b && !!c && !a && !d);
    return false;
  };

  const pts: number[] = [];
  // edges along X — surrounding cells vary in (y,z)
  for (let z = 0; z <= L; z++)
    for (let y = 0; y <= H; y++)
      for (let x = 0; x < W; x++)
        if (isFeature(cell(x, y - 1, z - 1), cell(x, y - 1, z), cell(x, y, z - 1), cell(x, y, z)))
          pts.push(x, y, z, x + 1, y, z);
  // edges along Y — surrounding cells vary in (x,z)
  for (let z = 0; z <= L; z++)
    for (let y = 0; y < H; y++)
      for (let x = 0; x <= W; x++)
        if (isFeature(cell(x - 1, y, z - 1), cell(x - 1, y, z), cell(x, y, z - 1), cell(x, y, z)))
          pts.push(x, y, z, x, y + 1, z);
  // edges along Z — surrounding cells vary in (x,y)
  for (let z = 0; z < L; z++)
    for (let y = 0; y <= H; y++)
      for (let x = 0; x <= W; x++)
        if (isFeature(cell(x - 1, y - 1, z), cell(x - 1, y, z), cell(x, y - 1, z), cell(x, y, z)))
          pts.push(x, y, z, x, y, z + 1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color }));
}

function makeFloorGrid(width: number, length: number, color: number): THREE.LineSegments {
  const pts: number[] = [];
  for (let x = 0; x <= width; x++) pts.push(x, 0.002, 0, x, 0.002, length);
  for (let z = 0; z <= length; z++) pts.push(0, 0.002, z, width, 0.002, z);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color }));
}

function makeTextSprite(text: string, colorHex: number): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.font = 'bold 54px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#' + colorHex.toString(16).padStart(6, '0');
  ctx.fillText(text, canvas.width / 2, canvas.height / 2);
  return spriteFromCanvas(canvas, { depthTest: false, heightWorld: 1.3 });
}

/** Number-only texture (transparent background) stamped on each box face. */
function makeNumberTexture(text: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.font = 'bold 74px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(8,10,14,0.9)';
  ctx.strokeText(text, 64, 68);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, 64, 68);
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Stamps the size number on all six faces as small square decals, each oriented
 * outward and upright. FrontSide culling (the material default) means only faces
 * turned toward the camera show their number — so a box covered on top still
 * reads from whatever side is exposed. Square decals avoid stretching the digits
 * on non-square faces.
 */
function addFaceLabels(group: THREE.Group, w: number, h: number, l: number, texture: THREE.Texture): void {
  const eps = 0.012;
  const cx = w / 2;
  const cy = h / 2;
  const cz = l / 2;
  const faces: { pos: [number, number, number]; rot: [number, number, number]; a: number; b: number }[] = [
    { pos: [w + eps, cy, cz], rot: [0, Math.PI / 2, 0], a: l, b: h }, // +X
    { pos: [-eps, cy, cz], rot: [0, -Math.PI / 2, 0], a: l, b: h }, // -X
    { pos: [cx, cy, l + eps], rot: [0, 0, 0], a: w, b: h }, // +Z
    { pos: [cx, cy, -eps], rot: [0, Math.PI, 0], a: w, b: h }, // -Z
    { pos: [cx, h + eps, cz], rot: [-Math.PI / 2, 0, 0], a: w, b: l }, // +Y (top)
    { pos: [cx, -eps, cz], rot: [Math.PI / 2, 0, 0], a: w, b: l }, // -Y (bottom)
  ];
  for (const f of faces) {
    const s = Math.max(0.42, Math.min(1.25, 0.8 * Math.min(f.a, f.b)));
    const decal = new THREE.Mesh(
      new THREE.PlaneGeometry(s, s),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
    );
    decal.position.set(f.pos[0], f.pos[1], f.pos[2]);
    decal.rotation.set(f.rot[0], f.rot[1], f.rot[2]);
    group.add(decal);
  }
}

function spriteFromCanvas(
  canvas: HTMLCanvasElement,
  opts: { depthTest: boolean; heightWorld: number },
): THREE.Sprite {
  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: opts.depthTest,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.renderOrder = 10;
  sprite.scale.set((opts.heightWorld * canvas.width) / canvas.height, opts.heightWorld, 1);
  return sprite;
}

function disposeTree(obj: THREE.Object3D): void {
  obj.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose();
    const material = (o as Partial<THREE.Mesh>).material;
    if (Array.isArray(material)) material.forEach(disposeMaterial);
    else if (material) disposeMaterial(material);
  });
}

function disposeMaterial(material: THREE.Material): void {
  const map = (material as THREE.MeshBasicMaterial).map;
  if (map) map.dispose();
  material.dispose();
}
