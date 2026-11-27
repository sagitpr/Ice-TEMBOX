import { NextResponse } from 'next/server';
import { createDokuCheckoutSession } from '../../../../../modules/payment/doku.service';
import { requireServerAuth } from '../../../../../modules/auth/serverAuth';
import { getSupabaseAdmin } from '../../../../../modules/supabase/supabaseAdmin';
import { MARKET_PRODUCTS } from '../../../../../modules/market/market.data';
import { calculateShippingQuote } from '../../../../../modules/shipping/shipping.service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    // 1. Strict Server-Side Anti-IDOR Authentication Guard
    const authResult = await requireServerAuth(request);
    if (authResult.response) {
      return authResult.response;
    }

    const verifiedUser = authResult.user;

    const body = await request.json().catch(() => ({}));
    const {
      product,
      quantity = 1,
      shippingAddress,
      fallbackCoords,
    } = body;

    // Validate essential inputs
    if (!shippingAddress || !shippingAddress.fullName || !shippingAddress.phone || !shippingAddress.streetAddress) {
      return NextResponse.json(
        { error: 'Data penerima dan alamat pengiriman wajib diisi dengan lengkap.' },
        { status: 400 }
      );
    }

    // 2. Server-Side Price & Quantity Validation (Prevents Price Tampering)
    const parsedQuantity = Number(quantity);
    if (!Number.isInteger(parsedQuantity) || parsedQuantity < 1 || parsedQuantity > 100) {
      return NextResponse.json(
        { error: 'Jumlah unit harus berupa bilangan bulat antara 1 dan 100.' },
        { status: 400 }
      );
    }

    const requestedProductId = typeof product?.id === 'string' ? product.id.trim().toLowerCase() : 'pro';
    const catalogProduct = MARKET_PRODUCTS.find((p) => p.id.toLowerCase() === requestedProductId);
    if (!catalogProduct) {
      return NextResponse.json(
        { error: 'Produk tidak ditemukan dalam katalog resmi TEMBOX.' },
        { status: 400 }
      );
    }

    // 3. Authoritative Server-Side OSRM Shipping Re-calculation
    const validFallbackCoords =
      fallbackCoords &&
      typeof fallbackCoords.lat === 'number' &&
      typeof fallbackCoords.lon === 'number' &&
      Number.isFinite(fallbackCoords.lat) &&
      Number.isFinite(fallbackCoords.lon)
        ? { lat: fallbackCoords.lat, lon: fallbackCoords.lon }
        : null;

    const shippingQuote = await calculateShippingQuote({
      city: typeof shippingAddress.city === 'string' ? shippingAddress.city : '',
      address: typeof shippingAddress.streetAddress === 'string' ? shippingAddress.streetAddress : '',
      fallbackCoords: validFallbackCoords,
      items: [{ id: catalogProduct.id, quantity: parsedQuantity }],
    });

    const unitPrice = catalogProduct.price;
    const subtotal = unitPrice * parsedQuantity;
    const serverShippingCost = shippingQuote.shippingCost;
    const totalAmount = subtotal + serverShippingCost;

    // Generate strict invoice number
    const timestamp = Date.now();
    const invoiceNumber = `INV-TBX-${timestamp}`;

    const customerEmail =
      verifiedUser.email ||
      (shippingAddress.email && shippingAddress.email.includes('@')
        ? shippingAddress.email
        : 'pelanggan@ice-tembox.id');

    const productName = catalogProduct.name;
    const items = [
      {
        id: catalogProduct.id,
        name: productName,
        quantity: parsedQuantity,
        price: unitPrice,
        variant: catalogProduct.name,
      },
    ];

    const enrichedShippingAddress = {
      ...shippingAddress,
      distance_km: shippingQuote.distanceKm,
      estimated_hours: shippingQuote.estimatedHours,
      dest_coords: shippingQuote.coords,
      resolved_location: shippingQuote.resolvedLocation,
      shipping_cost: serverShippingCost,
      address_hash: shippingQuote.addressHash,
      routing_method: shippingQuote.routingMethod,
    };

    // Pre-persist pending order to Supabase orders table
    const hasSupabase = Boolean(
      process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    if (hasSupabase) {
      try {
        const admin = getSupabaseAdmin();
        const userId = verifiedUser.id.startsWith('usr_') ? null : verifiedUser.id;
        await admin.from('orders').insert({
          order_code: invoiceNumber,
          user_id: userId,
          buyer_name: shippingAddress.fullName || verifiedUser.name,
          buyer_email: customerEmail,
          buyer_phone: shippingAddress.phone || '',
          shipping_address: enrichedShippingAddress,
          items: items,
          total_amount: totalAmount,
          payment_status: 'pending',
          payment_method: 'doku',
        });
      } catch (dbErr) {
        console.warn('[DOKU Checkout] Note saving pending order to DB:', dbErr);
      }
    }

    const result = await createDokuCheckoutSession({
      invoiceNumber,
      amount: totalAmount,
      customer: {
        id: verifiedUser.id,
        name: shippingAddress.fullName || verifiedUser.name,
        email: customerEmail,
        phone: shippingAddress.phone,
        address: `${shippingAddress.streetAddress}, ${shippingAddress.city || ''}`,
      },
      lineItems: [
        {
          name: `${productName} (${parsedQuantity} unit)`,
          price: unitPrice,
          quantity: parsedQuantity,
        },
        {
          name: `Ongkos Kirim (${shippingQuote.distanceKm} km dari Cilolohan, Tasikmalaya)`,
          price: serverShippingCost,
          quantity: 1,
        },
      ],
    });

    return NextResponse.json({
      success: true,
      paymentUrl: result.paymentUrl,
      invoiceNumber: result.invoiceNumber,
    });
  } catch (error: unknown) {
    console.error('API DOKU Checkout Error:', error);
    const message = error instanceof Error ? error.message : 'Terjadi kendala saat menghubungkan ke gateway pembayaran DOKU.';
    return NextResponse.json(
      { error: message },
      { status: 500 }
    );
  }
}
