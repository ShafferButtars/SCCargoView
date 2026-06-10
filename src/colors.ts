/** Maps the container Color names in SCCargoData.json to display hexes. */
const COLOR_MAP: Record<string, number> = {
  blue: 0x3b82f6,
  purple: 0xa855f7,
  red: 0xef4444,
  orange: 0xf97316,
  green: 0x22c55e,
  yellow: 0xeab308,
  navy: 0x1e3a8a,
};

export function containerColor(name: string): number {
  return COLOR_MAP[name.toLowerCase()] ?? 0x9ca3af;
}

export function hexCss(hex: number): string {
  return '#' + hex.toString(16).padStart(6, '0');
}
