export interface Coordinates {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_KM = 6371;
const ROAD_FACTOR = 1.3;
const SPEED_KMH = 20;

export function haversineKm(a: Coordinates, b: Coordinates): number {
  const toRad = (deg: number): number => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function travelMinutes(a: Coordinates, b: Coordinates): number {
  const roadKm = haversineKm(a, b) * ROAD_FACTOR;
  return (roadKm / SPEED_KMH) * 60;
}

export interface EtaResult {
  minutes: number;
  basis: "with_rider" | "after_pickup" | "estimate_without_rider";
}

export interface EtaInput {
  status: string;
  prepMinutes: number;
  acceptedAt: Date | null;
  createdAt: Date;
  restaurantCoords: Coordinates | null;
  dropCoords: Coordinates | null;
  riderCoords: Coordinates | null;
  now?: Date;
}

export function computeEta(input: EtaInput): EtaResult {
  const now = input.now ?? new Date();
  const baseStart = input.acceptedAt ?? input.createdAt;
  const elapsedMinutes = Math.max(0, (now.getTime() - baseStart.getTime()) / 60000);
  const prepLeft = Math.max(0, input.prepMinutes - elapsedMinutes);

  const restaurantToDrop =
    input.restaurantCoords && input.dropCoords
      ? travelMinutes(input.restaurantCoords, input.dropCoords)
      : 0;

  if (input.status === "DELIVERED" || input.status === "CANCELLED") {
    return {
      minutes: 0,
      basis: input.riderCoords ? "after_pickup" : "estimate_without_rider",
    };
  }

  if (input.status === "PICKED_UP" && input.riderCoords && input.dropCoords) {
    return {
      minutes: Math.max(1, Math.ceil(travelMinutes(input.riderCoords, input.dropCoords))),
      basis: "after_pickup",
    };
  }

  if (input.riderCoords && input.restaurantCoords) {
    const riderToRestaurant = travelMinutes(input.riderCoords, input.restaurantCoords);
    return {
      minutes: Math.max(1, Math.ceil(Math.max(riderToRestaurant, prepLeft) + restaurantToDrop)),
      basis: "with_rider",
    };
  }

  return {
    minutes: Math.max(1, Math.ceil(prepLeft + restaurantToDrop)),
    basis: "estimate_without_rider",
  };
}
