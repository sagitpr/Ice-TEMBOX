import { NextResponse } from 'next/server';
import { calculateShippingQuote, type ShippingItemInput } from '../../../../modules/shipping/shipping.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/shipping/quote
 * Calculates OSRM driving-distance shipping cost from Cilolohan, Tasikmalaya.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const city = typeof body.city === 'string' ? body.city.trim() : '';
    const address = typeof body.address === 'string' ? body.address.trim() : '';

    const rawFallback = body.fallbackCoords;
    const fallbackCoords =
      rawFallback &&
      typeof rawFallback.lat === 'number' &&
      typeof rawFallback.lon === 'number' &&
      Number.isFinite(rawFallback.lat) &&
      Number.isFinite(rawFallback.lon)
        ? { lat: rawFallback.lat, lon: rawFallback.lon }
        : null;

    const rawItems = Array.isArray(body.items) ? body.items : [];
    const items: ShippingItemInput[] = rawItems
      .filter((item: unknown): item is { id?: unknown; quantity?: unknown } => Boolean(item && typeof item === 'object'))
      .map((item: { id?: unknown; quantity?: unknown }) => ({
        id: typeof item.id === 'string' ? item.id : 'pro',
        quantity: typeof item.quantity === 'number' && item.quantity > 0 ? Math.floor(item.quantity) : 1,
      }));

    const quote = await calculateShippingQuote({
      city,
      address,
      fallbackCoords,
      items,
    });

    return NextResponse.json({
      success: true,
      distanceKm: quote.distanceKm,
      estimatedHours: quote.estimatedHours,
      shippingCost: quote.shippingCost,
      resolvedLocation: quote.resolvedLocation,
      addressHash: quote.addressHash,
      coords: quote.coords,
      routingMethod: quote.routingMethod,
    });
  } catch (err: unknown) {
    console.error('[Shipping Quote API Error]:', err);
    return NextResponse.json(
      { error: 'Gagal menghitung estimasi ongkos kirim.' },
      { status: 500 }
    );
  }
}
