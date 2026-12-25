export interface GeoPoint {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_KM = 6371;
const AVERAGE_SPEED_KMPH = 20;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineDistanceKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return EARTH_RADIUS_KM * c;
}

export function calculateEtaMinutes(
  restaurant: GeoPoint,
  user: GeoPoint,
  prepMinutesList: readonly number[]
): { distanceKm: number; travelMinutes: number; maxPrepMinutes: number; etaMinutes: number } {
  const distanceKm = haversineDistanceKm(restaurant, user);
  const travelMinutes = Math.ceil((distanceKm / AVERAGE_SPEED_KMPH) * 60);
  const maxPrepMinutes = prepMinutesList.length > 0 ? Math.max(...prepMinutesList) : 15;
  return {
    distanceKm: Number(distanceKm.toFixed(2)),
    travelMinutes,
    maxPrepMinutes,
    etaMinutes: maxPrepMinutes + travelMinutes,
  };
}
