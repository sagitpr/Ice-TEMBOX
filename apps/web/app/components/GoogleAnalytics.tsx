'use client';

import { useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { captureAdAttribution, trackPageView } from '../lib/tracking';

export interface GoogleAnalyticsProps {
  gaId?: string;
  googleAdsId?: string;
  metaPixelId?: string;
}

function getCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp('(^|;\\s*)(' + name + ')=([^;]*)'));
  return match ? decodeURIComponent(match[3]) : null;
}

/**
 * Google Analytics 4, Google Ads, and Meta Pixel Manager with Google Consent Mode v2.
 * Loads immediately with anonymized analytics_storage='granted' so all visitor traffic
 * is recorded accurately, and upgrades ad_storage/ad_personalization upon cookie consent.
 */
export function GoogleAnalytics({ gaId, googleAdsId, metaPixelId }: GoogleAnalyticsProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    captureAdAttribution();

    const primaryTagId = gaId || googleAdsId;
    if (primaryTagId && !document.getElementById('google-gtag-script')) {
      const win = window as unknown as {
        dataLayer: unknown[];
        gtag: (...args: unknown[]) => void;
      };

      win.dataLayer = win.dataLayer || [];
      function gtag(...args: unknown[]) {
        win.dataLayer.push(args);
      }
      win.gtag = gtag;

      const isConsented = getCookie('tembox_cookie_consent') === 'accepted';
      gtag('consent', 'default', {
        analytics_storage: 'granted',
        ad_storage: isConsented ? 'granted' : 'denied',
        ad_user_data: isConsented ? 'granted' : 'denied',
        ad_personalization: isConsented ? 'granted' : 'denied',
      });

      const script = document.createElement('script');
      script.id = 'google-gtag-script';
      script.async = true;
      script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(primaryTagId)}`;
      document.head.appendChild(script);

      gtag('js', new Date());

      if (gaId) {
        gtag('config', gaId, {
          page_path: window.location.pathname,
          anonymize_ip: true,
          cookie_flags: 'SameSite=Lax;Secure',
        });
      }

      if (googleAdsId) {
        gtag('config', googleAdsId);
      }
    }

    if (metaPixelId && !document.getElementById('meta-pixel-script')) {
      type FbqCallable = ((...args: unknown[]) => void) & {
        callMethod?: (...args: unknown[]) => void;
        queue?: unknown[];
        loaded?: boolean;
        version?: string;
        push?: (...args: unknown[]) => void;
      };
      const win = window as unknown as {
        fbq?: FbqCallable;
        _fbq?: unknown;
      };
      if (!win.fbq) {
        const fbqFunc: FbqCallable = (...args: unknown[]) => {
          if (fbqFunc.callMethod) {
            fbqFunc.callMethod(...args);
          } else {
            fbqFunc.queue?.push(args);
          }
        };
        fbqFunc.queue = [];
        fbqFunc.loaded = true;
        fbqFunc.version = '2.0';
        fbqFunc.push = fbqFunc;
        win.fbq = fbqFunc;
        win._fbq = fbqFunc;

        const pixelScript = document.createElement('script');
        pixelScript.id = 'meta-pixel-script';
        pixelScript.async = true;
        pixelScript.src = 'https://connect.facebook.net/en_US/fbevents.js';
        document.head.appendChild(pixelScript);
      }
      win.fbq('init', metaPixelId);
      win.fbq('track', 'PageView');
    }

    const handleConsentUpdate = (event: Event) => {
      const customEvent = event as CustomEvent<{
        consent: string;
        analytics?: boolean;
        marketing?: boolean;
      }>;
      const win = window as unknown as { gtag?: (...args: unknown[]) => void };
      if (typeof win.gtag === 'function' && customEvent.detail) {
        const allowAnalytics =
          customEvent.detail.analytics ?? customEvent.detail.consent === 'accepted';
        const allowMarketing =
          customEvent.detail.marketing ?? customEvent.detail.consent === 'accepted';

        win.gtag('consent', 'update', {
          ad_storage: allowMarketing ? 'granted' : 'denied',
          ad_user_data: allowMarketing ? 'granted' : 'denied',
          ad_personalization: allowMarketing ? 'granted' : 'denied',
          analytics_storage: allowAnalytics ? 'granted' : 'granted',
        });
      }
    };

    window.addEventListener('tembox:cookie-consent-updated', handleConsentUpdate);
    return () => {
      window.removeEventListener('tembox:cookie-consent-updated', handleConsentUpdate);
    };
  }, [gaId, googleAdsId, metaPixelId]);

  useEffect(() => {
    if (!pathname) return;
    const query = searchParams?.toString();
    const url = query ? `${pathname}?${query}` : pathname;
    trackPageView(url);
  }, [pathname, searchParams]);

  return null;
}

export default GoogleAnalytics;
