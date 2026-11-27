'use client';

type GtagFn = (...args: unknown[]) => void;
type FbqFn = (...args: unknown[]) => void;

interface TrackingWindow extends Window {
  gtag?: GtagFn;
  fbq?: FbqFn;
  dataLayer?: unknown[];
}

const UTM_STORAGE_KEY = 'tembox_ad_attribution';

export interface AdAttribution {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
  gclid?: string;
  fbclid?: string;
  landing_path?: string;
  captured_at?: string;
}

/**
 * Captures UTM and ad click IDs (gclid, fbclid) from URL into sessionStorage.
 */
export function captureAdAttribution(): void {
  if (typeof window === 'undefined') return;
  try {
    const params = new URLSearchParams(window.location.search);
    const keys: (keyof AdAttribution)[] = [
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_term',
      'utm_content',
      'gclid',
      'fbclid',
    ];

    const captured: AdAttribution = {};
    let hasParam = false;

    for (const key of keys) {
      const val = params.get(key);
      if (val) {
        captured[key] = val;
        hasParam = true;
      }
    }

    if (hasParam) {
      captured.landing_path = window.location.pathname;
      captured.captured_at = new Date().toISOString();
      sessionStorage.setItem(UTM_STORAGE_KEY, JSON.stringify(captured));
    }
  } catch {
    // Ignore storage errors in private mode
  }
}

export function getAdAttribution(): AdAttribution | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(UTM_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as AdAttribution) : null;
  } catch {
    return null;
  }
}

export function trackPageView(url: string): void {
  if (typeof window === 'undefined') return;
  const win = window as TrackingWindow;
  const gaId = process.env.NEXT_PUBLIC_GA_ID;
  const adsId = process.env.NEXT_PUBLIC_GOOGLE_ADS_ID;

  if (typeof win.gtag === 'function') {
    if (gaId) {
      win.gtag('config', gaId, { page_path: url });
    }
    if (adsId) {
      win.gtag('config', adsId, { page_path: url });
    }
  }

  if (typeof win.fbq === 'function') {
    win.fbq('track', 'PageView');
  }
}

export function trackBeginCheckout(productId: string, productName: string, price: number): void {
  if (typeof window === 'undefined') return;
  const win = window as TrackingWindow;

  if (typeof win.gtag === 'function') {
    win.gtag('event', 'begin_checkout', {
      currency: 'IDR',
      value: price,
      items: [{ item_id: productId, item_name: productName, price, quantity: 1 }],
    });
  }

  if (typeof win.fbq === 'function') {
    win.fbq('track', 'InitiateCheckout', {
      content_ids: [productId],
      content_name: productName,
      value: price,
      currency: 'IDR',
    });
  }
}

export function trackPurchase(orderNumber: string, totalAmount: number, paymentMethod = 'doku'): void {
  if (typeof window === 'undefined') return;
  const win = window as TrackingWindow;
  const adsId = process.env.NEXT_PUBLIC_GOOGLE_ADS_ID;
  const convLabel = process.env.NEXT_PUBLIC_GOOGLE_ADS_CONVERSION_LABEL;

  if (typeof win.gtag === 'function') {
    win.gtag('event', 'purchase', {
      transaction_id: orderNumber,
      value: totalAmount,
      currency: 'IDR',
      payment_type: paymentMethod,
    });

    if (adsId && convLabel) {
      win.gtag('event', 'conversion', {
        send_to: `${adsId}/${convLabel}`,
        value: totalAmount,
        currency: 'IDR',
        transaction_id: orderNumber,
      });
    }
  }

  if (typeof win.fbq === 'function') {
    win.fbq('track', 'Purchase', {
      value: totalAmount,
      currency: 'IDR',
      order_id: orderNumber,
    });
  }
}

export function trackLead(source: string): void {
  if (typeof window === 'undefined') return;
  const win = window as TrackingWindow;

  if (typeof win.gtag === 'function') {
    win.gtag('event', 'generate_lead', { event_category: 'engagement', event_label: source });
  }

  if (typeof win.fbq === 'function') {
    win.fbq('track', 'Lead', { content_name: source });
  }
}
