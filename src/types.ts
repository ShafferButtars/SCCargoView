/** Shapes mirror SCCargoData.json. Invariant for containers: Size === Width * Height * Length. */

export interface Hold {
  Name: string;
  IsHidden: boolean;
  Mechanism: string;
  /** SCU cells along X (left/right). */
  Width: number;
  /** SCU cells along Y (up). */
  Height: number;
  /** SCU cells along Z (back/front). */
  Length: number;
  /** Largest container Size this hold will accept. */
  MaxSize: number;
}

export interface Ship {
  Name: string;
  Manufacturer: string;
  /** Ordered back -> front. */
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
