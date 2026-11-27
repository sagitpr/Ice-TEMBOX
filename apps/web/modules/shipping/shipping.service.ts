import crypto from 'crypto';

export const ORIGIN_CILOLOHAN = {
  lon: 108.2230,
  lat: -7.3347,
  label: 'Cilolohan, Tasikmalaya',
} as const;

export interface ShippingItemInput {
  id: string;
  quantity: number;
}

export interface ShippingQuoteInput {
  city?: string;
  address?: string;
  fallbackCoords?: { lat: number; lon: number } | null;
  items?: ShippingItemInput[];
}

export interface ShippingQuoteResult {
  distanceKm: number;
  durationMinutes: number;
  estimatedHours: number;
  shippingCost: number;
  resolvedLocation: string;
  addressHash: string;
  coords: { lat: number; lon: number };
  routingMethod: 'osrm' | 'haversine_fallback' | 'local_default';
}

const VOLUME_MULTIPLIERS: Record<string, number> = {
  mini: 1.0,
  pro: 1.25,
  enterprise: 1.5,
};

export function computeAddressHash(city: string, address: string): string {
  const normalized = `${city.trim().toLowerCase()}|${address.trim().toLowerCase()}`;
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

async function geocodeNominatim(query: string): Promise<{ lat: number; lon: number; displayName: string } | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=id&q=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'TEMBOX-ColdChain-Logistics/1.0 (https://ice-tembox.web.id)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Array<{ lat?: string; lon?: string; display_name?: string }>;
    if (Array.isArray(data) && data.length > 0 && data[0].lat && data[0].lon) {
      const lat = Number(data[0].lat);
      const lon = Number(data[0].lon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        return {
          lat,
          lon,
          displayName: data[0].display_name || query,
        };
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function geocodePhoton(query: string): Promise<{ lat: number; lon: number; displayName: string } | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=1`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      features?: Array<{
        geometry?: { coordinates?: [number, number] };
        properties?: { name?: string; city?: string; state?: string };
      }>;
    };
    const feature = data?.features?.[0];
    const coords = feature?.geometry?.coordinates;
    if (Array.isArray(coords) && coords.length === 2) {
      const [lon, lat] = coords;
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const label = [feature?.properties?.name, feature?.properties?.city, feature?.properties?.state]
          .filter(Boolean)
          .join(', ');
        return { lat, lon, displayName: label || query };
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveDestinationCoords(
  city: string,
  address: string,
  fallbackCoords?: { lat: number; lon: number } | null
): Promise<{ lat: number; lon: number; resolvedLocation: string } | null> {
  const cleanCity = city.trim();
  const cleanAddress = address.trim();

  // Step A1: Prioritize explicit shipping address text (address + city + Indonesia)
  if (cleanAddress || cleanCity) {
    const fullQuery = [cleanAddress, cleanCity, 'Indonesia'].filter(Boolean).join(', ');
    const fullMatch = await geocodeNominatim(fullQuery);
    if (fullMatch) {
      return {
        lat: fullMatch.lat,
        lon: fullMatch.lon,
        resolvedLocation: cleanCity || fullMatch.displayName.split(',')[0] || fullQuery,
      };
    }

    // Retry with city + Indonesia if full street address was too specific for OSM
    if (cleanCity) {
      const cityQuery = `${cleanCity}, Indonesia`;
      const cityMatch = (await geocodeNominatim(cityQuery)) || (await geocodePhoton(cityQuery));
      if (cityMatch) {
        return {
          lat: cityMatch.lat,
          lon: cityMatch.lon,
          resolvedLocation: cleanCity,
        };
      }
    }
  }

  // Step A2: Use browser GPS fallback only if address is empty or could not be geocoded
  if (
    fallbackCoords &&
    Number.isFinite(fallbackCoords.lat) &&
    Number.isFinite(fallbackCoords.lon)
  ) {
    return {
      lat: fallbackCoords.lat,
      lon: fallbackCoords.lon,
      resolvedLocation: cleanCity || 'Lokasi GPS Anda',
    };
  }

  return null;
}

async function fetchOsrmDrivingRoute(
  destLon: number,
  destLat: number
): Promise<{ distanceKm: number; durationMinutes: number } | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${ORIGIN_CILOLOHAN.lon},${ORIGIN_CILOLOHAN.lat};${destLon},${destLat}?overview=false`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      code?: string;
      routes?: Array<{ distance?: number; duration?: number }>;
    };

    if (data.code === 'Ok' && Array.isArray(data.routes) && data.routes.length > 0) {
      const route = data.routes[0];
      if (typeof route.distance === 'number' && typeof route.duration === 'number') {
        return {
          distanceKm: Math.round((route.distance / 1000) * 10) / 10,
          durationMinutes: Math.round(route.duration / 60),
        };
      }
    }

    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export function computeShippingCostFromDistance(
  distanceKm: number,
  items: ShippingItemInput[] = [{ id: 'pro', quantity: 1 }]
): number {
  const baseCost =
    distanceKm <= 15
      ? 25000
      : Math.round((20000 + distanceKm * 600) / 1000) * 1000;

  let maxVolumeMultiplier = 1.0;
  let totalQuantity = 0;

  for (const item of items) {
    const mult = VOLUME_MULTIPLIERS[String(item.id || 'pro').toLowerCase()] ?? 1.25;
    if (mult > maxVolumeMultiplier) {
      maxVolumeMultiplier = mult;
    }
    const qty = Number.isFinite(item.quantity) && item.quantity > 0 ? Math.floor(item.quantity) : 1;
    totalQuantity += qty;
  }

  if (totalQuantity <= 0) totalQuantity = 1;
  if (items.length === 0) maxVolumeMultiplier = 1.25;

  const extraUnitFactor = 1 + 0.2 * Math.max(0, totalQuantity - 1);
  return Math.round((baseCost * maxVolumeMultiplier * extraUnitFactor) / 1000) * 1000;
}

export async function calculateShippingQuote(
  input: ShippingQuoteInput
): Promise<ShippingQuoteResult> {
  const city = typeof input.city === 'string' ? input.city.trim() : '';
  const address = typeof input.address === 'string' ? input.address.trim() : '';
  const items = Array.isArray(input.items) && input.items.length > 0
    ? input.items
    : [{ id: 'pro', quantity: 1 }];
  const addressHash = computeAddressHash(city, address);

  const dest = await resolveDestinationCoords(city, address, input.fallbackCoords);

  if (!dest) {
    const defaultDistanceKm = 10;
    return {
      distanceKm: defaultDistanceKm,
      durationMinutes: 25,
      estimatedHours: 0.4,
      shippingCost: computeShippingCostFromDistance(defaultDistanceKm, items),
      resolvedLocation: city || ORIGIN_CILOLOHAN.label,
      addressHash,
      coords: { lat: ORIGIN_CILOLOHAN.lat, lon: ORIGIN_CILOLOHAN.lon },
      routingMethod: 'local_default',
    };
  }

  const osrm = await fetchOsrmDrivingRoute(dest.lon, dest.lat);

  let distanceKm: number;
  let durationMinutes: number;
  let routingMethod: ShippingQuoteResult['routingMethod'];

  if (osrm) {
    distanceKm = osrm.distanceKm;
    durationMinutes = osrm.durationMinutes;
    routingMethod = 'osrm';
  } else {
    const straightKm = haversineDistanceKm(
      ORIGIN_CILOLOHAN.lat,
      ORIGIN_CILOLOHAN.lon,
      dest.lat,
      dest.lon
    );
    distanceKm = Math.round(straightKm * 1.35 * 10) / 10;
    durationMinutes = Math.max(15, Math.round((distanceKm / 45) * 60));
    routingMethod = 'haversine_fallback';
  }

  const estimatedHours = Math.max(0.5, Math.round((durationMinutes / 60) * 10) / 10);
  const shippingCost = computeShippingCostFromDistance(distanceKm, items);

  return {
    distanceKm,
    durationMinutes,
    estimatedHours,
    shippingCost,
    resolvedLocation: dest.resolvedLocation,
    addressHash,
    coords: { lat: dest.lat, lon: dest.lon },
    routingMethod,
  };
}
