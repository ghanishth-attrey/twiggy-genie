import { config } from '../config.ts';

export interface Point {
  lat: number;
  lng: number;
}
const rad = (deg: number) => (deg * Math.PI) / 180;

export function distanceKm(a: Point, b: Point): number {
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** Cooking time plus travel in a straight line. Rounded up, because "30 minutes" must never mean 30.4. */
export const etaMinutes = (prepMinutes: number, from: Point, to: Point) =>
  Math.ceil(prepMinutes + (distanceKm(from, to) / config.travelKmh) * 60);
