/** Shapes mirror SCCargoData.json. Invariant for containers: Size === Width * Height * Length. */

/**
 * A sub-box of a hold, used to describe irregular (non-box) hulls. Offsets and
 * dims are in cells; a hold's usable volume is the UNION of its sections.
 * Anchors: X = 0 left wall, Y = 0 floor, Z = 0 **front** (+Z) face. So a
 * front-flush shelf is Z = 0; `holdSections()` converts Z to the engine's
 * rear-relative indexing.
 */
export interface HoldSection {
  X: number;
  Y: number;
  Z: number;
  Width: number;
  Height: number;
  Depth: number;
}

export interface Hold {
  Name: string;
  IsHidden: boolean;
  Mechanism: string;
  /** SCU cells along X (left/right). Bounding extent when Sections is present. */
  Width: number;
  /** SCU cells along Y (up). Bounding extent when Sections is present. */
  Height: number;
  /** SCU cells along Z (back/front). Bounding extent when Sections is present. */
  Depth: number;
  /** Largest container Size this hold will accept. */
  MaxBoxSize: number;
  /**
   * Optional 3D placement on the ship. Holds sharing the same `Row` + `Tier`
   * render side-by-side along X (left→right in array order); `Row` lays rows out
   * front (low) → back (high) along Z; `Tier` stacks decks bottom (low) → top (Y).
   * Defaults: `Row` = array index (so unset ⇒ each hold its own front→back slot),
   * `Tier` = 0. Give holds the same `Row` (and `Tier`) to group them.
   */
  Row?: number;
  Tier?: number;
  /**
   * Optional: irregular hull described as a union of sub-boxes within the
   * Width×Height×Depth bounding box. Omit (or empty) for a plain full box.
   */
  Sections?: HoldSection[];
}

export interface Ship {
  Name: string;
  Manufacturer: string;
  /** Ordered front -> back: Holds[0] renders nearest the viewer (+Z). */
  Holds: Hold[];
}

export interface Container {
  Name: string;
  /** SCU; equals Width * Height * Length. */
  Size: number;
  Width: number;
  Height: number;
  Length: number;
  Color: string;
}

export interface CargoData {
  Ships: Ship[];
  Containers: Container[];
}
