import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { MARKET_PRODUCTS } from './market.data';
import type { ProductItem, CartItem, ShippingAddress, PaymentMethodType, OrderResult } from './market.types';
import { createDokuOrder } from './market.service';

interface AuthSessionUser {
  userId: string;
  name: string;
  email: string;
  token?: string;
}

const VOLUME_MULTIPLIERS: Record<string, number> = {
  mini: 1.0,
  pro: 1.25,
  enterprise: 1.5,
};

function computeLocalShippingCost(distanceKm: number, productId: string, quantity: number): number {
  const baseCost =
    distanceKm <= 15
      ? 25000
      : Math.round((20000 + distanceKm * 600) / 1000) * 1000;
  const volMult = VOLUME_MULTIPLIERS[productId] ?? 1.25;
  const extraFactor = 1 + 0.2 * Math.max(0, quantity - 1);
  return Math.round((baseCost * volMult * extraFactor) / 1000) * 1000;
}

export function useCheckoutLogic(initialProductId: string = 'pro') {
  const router = useRouter();

  // Find selected product
  const [selectedProductId, setSelectedProductId] = useState<string>(initialProductId);
  const [quantity, setQuantity] = useState<number>(1);

  // Address State: ALL fields start completely empty
  const [shippingAddress, setShippingAddress] = useState<ShippingAddress>({
    fullName: '',
    phone: '',
    email: '',
    city: '',
    province: '',
    postalCode: '',
    streetAddress: '',
    harborOrTpi: '',
  });

  // OSRM Shipping & Idempotent Lock State
  const [shippingCost, setShippingCost] = useState<number>(25000);
  const [distanceKm, setDistanceKm] = useState<number | null>(null);
  const [estimatedHours, setEstimatedHours] = useState<number | null>(null);
  const [resolvedLocation, setResolvedLocation] = useState<string>('');
  const [calculatingShipping, setCalculatingShipping] = useState<boolean>(false);
  const [fallbackCoords, setFallbackCoords] = useState<{ lat: number; lon: number } | null>(null);

  const lockedAddressKeyRef = useRef<string>('');
  const initialGpsFetchedRef = useRef<boolean>(false);

  // Payment Method State - DOKU Checkout
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodType>('doku');
  const [notes, setNotes] = useState<string>('');

  // Processing State
  const [submittingOrder, setSubmittingOrder] = useState<boolean>(false);
  const [orderError, setOrderError] = useState<string>('');
  const [orderResult, setOrderResult] = useState<OrderResult | null>(null);

  // Auth Guard State
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<AuthSessionUser | null>(null);

  // Strict Auth Guard + Read GPS Cache on Mount
  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        const cachedWeather = localStorage.getItem('tembox_last_weather');
        if (cachedWeather) {
          const parsedWeather = JSON.parse(cachedWeather) as { lat?: number; lon?: number };
          if (typeof parsedWeather.lat === 'number' && typeof parsedWeather.lon === 'number') {
            setFallbackCoords({ lat: parsedWeather.lat, lon: parsedWeather.lon });
          }
        }
      } catch {
        // Ignore cache read error
      }

      try {
        const storedAuth = localStorage.getItem('tembox_auth_session');
        if (storedAuth) {
          const parsed = JSON.parse(storedAuth) as AuthSessionUser;
          if (parsed && (parsed.userId || parsed.email || parsed.token)) {
            setIsLoggedIn(true);
            setCurrentUser(parsed);
            setAuthChecking(false);
            return;
          }
        }

        setIsLoggedIn(false);
        setCurrentUser(null);
        setAuthChecking(false);
        const redirectUrl = `/checkout?product=${encodeURIComponent(selectedProductId)}`;
        router.push(`/login?redirect=${encodeURIComponent(redirectUrl)}`);
      } catch {
        setIsLoggedIn(false);
        setAuthChecking(false);
        const redirectUrl = `/checkout?product=${encodeURIComponent(selectedProductId)}`;
        router.push(`/login?redirect=${encodeURIComponent(redirectUrl)}`);
      }
    }
  }, [router, selectedProductId]);

  const product: ProductItem = useMemo(() => {
    return (
      MARKET_PRODUCTS.find((p) => p.id === selectedProductId) ||
      MARKET_PRODUCTS[1]
    );
  }, [selectedProductId]);

  const fetchShippingQuote = useCallback(
    async (city: string, address: string, coords: { lat: number; lon: number } | null) => {
      setCalculatingShipping(true);
      try {
        const res = await fetch('/api/shipping/quote', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            city,
            address,
            fallbackCoords: coords,
            items: [{ id: product.id, quantity }],
          }),
        });
        const data = await res.json();
        if (res.ok && data.success) {
          setDistanceKm(data.distanceKm);
          setEstimatedHours(data.estimatedHours);
          setResolvedLocation(data.resolvedLocation || '');
          setShippingCost(data.shippingCost);
        }
      } catch {
        // Keep current estimate on transient network failure
      } finally {
        setCalculatingShipping(false);
      }
    },
    [product.id, quantity]
  );

  // Initial automatic GPS estimate when form address is still empty
  useEffect(() => {
    if (
      !initialGpsFetchedRef.current &&
      fallbackCoords &&
      !shippingAddress.city.trim() &&
      !shippingAddress.streetAddress.trim()
    ) {
      initialGpsFetchedRef.current = true;
      fetchShippingQuote('', '', fallbackCoords);
    }
  }, [fallbackCoords, shippingAddress.city, shippingAddress.streetAddress, fetchShippingQuote]);

  // Debounced (1200ms) OSRM quote with Idempotent Address Lock
  useEffect(() => {
    const cleanCity = shippingAddress.city.trim();
    const cleanAddr = shippingAddress.streetAddress.trim();
    if (!cleanCity && !cleanAddr) return;

    const currentAddressKey = `${cleanCity.toLowerCase()}|${cleanAddr.toLowerCase()}`;
    if (lockedAddressKeyRef.current === currentAddressKey) {
      return;
    }

    const timer = setTimeout(() => {
      lockedAddressKeyRef.current = currentAddressKey;
      fetchShippingQuote(cleanCity, cleanAddr, fallbackCoords);
    }, 1200);

    return () => clearTimeout(timer);
  }, [shippingAddress.city, shippingAddress.streetAddress, fallbackCoords, fetchShippingQuote]);

  // Recalculate unit & quantity factor locally without re-calling OSRM when address hasn't changed
  useEffect(() => {
    if (distanceKm !== null) {
      setShippingCost(computeLocalShippingCost(distanceKm, product.id, quantity));
    }
  }, [distanceKm, product.id, quantity]);

  const subtotal = useMemo(() => {
    return product.price * quantity;
  }, [product.price, quantity]);

  const totalAmount = useMemo(() => {
    return subtotal + shippingCost;
  }, [subtotal, shippingCost]);

  const updateAddressField = useCallback((field: keyof ShippingAddress, value: string) => {
    setShippingAddress((prev) => ({ ...prev, [field]: value }));
  }, []);

  // Submit Order and Redirect to DOKU Checkout
  const handlePlaceOrder = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setOrderError('');

    if (!isLoggedIn || !currentUser) {
      const redirectUrl = `/checkout?product=${encodeURIComponent(selectedProductId)}`;
      router.push(`/login?redirect=${encodeURIComponent(redirectUrl)}`);
      return;
    }

    if (!shippingAddress.fullName.trim()) {
      setOrderError('Nama penerima / pemilik armada wajib diisi.');
      return;
    }
    if (!shippingAddress.phone.trim()) {
      setOrderError('Nomor WhatsApp wajib diisi.');
      return;
    }
    if (!shippingAddress.city.trim()) {
      setOrderError('Kota / Pelabuhan wajib diisi.');
      return;
    }
    if (!shippingAddress.streetAddress.trim()) {
      setOrderError('Alamat lengkap dermaga / pengiriman wajib diisi.');
      return;
    }

    setSubmittingOrder(true);
    try {
      const items: CartItem[] = [{ product, quantity }];
      const { paymentUrl, orderResult: result } = await createDokuOrder({
        items,
        shippingAddress: {
          ...shippingAddress,
          email: shippingAddress.email || currentUser.email,
        },
        fallbackCoords,
        shippingCost,
        subtotal,
        totalAmount,
        paymentMethod: 'doku',
        notes,
        userId: currentUser.userId,
        token: currentUser.token,
      });

      setOrderResult(result);

      if (typeof window !== 'undefined' && paymentUrl) {
        window.location.href = paymentUrl;
      }
    } catch (err: unknown) {
      setOrderError(err instanceof Error ? err.message : 'Terjadi kendala saat menghubungkan ke gateway pembayaran DOKU.');
      setSubmittingOrder(false);
    }
  };

  return {
    product,
    selectedProductId,
    setSelectedProductId,
    quantity,
    setQuantity,
    shippingAddress,
    updateAddressField,
    shippingCost,
    distanceKm,
    estimatedHours,
    resolvedLocation,
    calculatingShipping,
    paymentMethod,
    setPaymentMethod,
    notes,
    setNotes,
    subtotal,
    totalAmount,
    submittingOrder,
    orderError,
    orderResult,
    authChecking,
    isLoggedIn,
    currentUser,
    handlePlaceOrder,
  };
}
