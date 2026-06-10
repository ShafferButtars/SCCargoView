import type { CargoData } from './types';

/**
 * Loads the cargo dataset at runtime (served from /public) so ship/container
 * data can be edited without rebuilding the app.
 */
export async function loadCargoData(): Promise<CargoData> {
  // BASE_URL is '/' in dev and '/static/cargo/' in the dadbot build (see vite.config.ts).
  const res = await fetch(`${import.meta.env.BASE_URL}SCCargoData.json`);
  if (!res.ok) {
    throw new Error(`Failed to load SCCargoData.json: ${res.status} ${res.statusText}`);
  }
  return (await res.json()) as CargoData;
}
