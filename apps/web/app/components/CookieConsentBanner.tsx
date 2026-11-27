'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';

const COOKIE_NAME = 'tembox_cookie_consent';
const PREFS_COOKIE_NAME = 'tembox_cookie_prefs';
const MAX_AGE_180_DAYS = 180 * 24 * 60 * 60;

export type CookieConsentChoice = 'accepted' | 'essential_only' | 'custom';

export interface CookiePreferences {
  essential: true;
  analytics: boolean;
  marketing: boolean;
}

function getCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp('(^|;\\s*)(' + name + ')=([^;]*)'));
  return match ? decodeURIComponent(match[3]) : null;
}

function writeCookie(name: string, value: string): void {
  if (typeof document === 'undefined') return;
  const isSecure = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const secureFlag = isSecure ? '; Secure' : '';
  document.cookie = `${name}=${encodeURIComponent(value)}; max-age=${MAX_AGE_180_DAYS}; path=/; SameSite=Lax${secureFlag}`;
}

function saveConsent(choice: CookieConsentChoice, prefs: CookiePreferences): void {
  writeCookie(COOKIE_NAME, choice);
  writeCookie(PREFS_COOKIE_NAME, JSON.stringify(prefs));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('tembox:cookie-consent-updated', {
        detail: {
          consent: choice,
          analytics: prefs.analytics,
          marketing: prefs.marketing,
        },
      })
    );
  }
}

export function CookieConsentBanner() {
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [analyticsEnabled, setAnalyticsEnabled] = useState(true);
  const [marketingEnabled, setMarketingEnabled] = useState(true);

  useEffect(() => {
    setMounted(true);
    const existing = getCookie(COOKIE_NAME);
    if (!existing) {
      const timer = setTimeout(() => {
        setVisible(true);
      }, 500);
      return () => clearTimeout(timer);
    }
  }, []);

  const handleAcceptAll = () => {
    saveConsent('accepted', {
      essential: true,
      analytics: true,
      marketing: true,
    });
    setManageOpen(false);
    setVisible(false);
  };

  const handleSavePreferences = () => {
    const choice: CookieConsentChoice =
      analyticsEnabled && marketingEnabled
        ? 'accepted'
        : !analyticsEnabled && !marketingEnabled
          ? 'essential_only'
          : 'custom';

    saveConsent(choice, {
      essential: true,
      analytics: analyticsEnabled,
      marketing: marketingEnabled,
    });
    setManageOpen(false);
    setVisible(false);
  };

  if (!mounted || (!visible && !manageOpen)) return null;

  return (
    <>
      {visible && !manageOpen && (
        <aside
          role="region"
          aria-label="Pemberitahuan Cookie dan Privasi"
          style={{
            position: 'fixed',
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 9998,
            backgroundColor: '#071A27',
            borderTop: '1px solid rgba(125, 220, 232, 0.25)',
            boxShadow: '0 -12px 36px rgba(0, 0, 0, 0.5)',
            padding: '22px 24px',
            color: '#E2E8F0',
            fontFamily: 'inherit',
          }}
        >
          <div
            style={{
              maxWidth: '1200px',
              margin: '0 auto',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '28px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ flex: '1 1 560px', minWidth: '280px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 800, color: '#FFFFFF', margin: '0 0 8px 0' }}>
                Kami menghargai Privasi Anda
              </h3>
              <p style={{ fontSize: '13px', color: '#CBD5E1', margin: 0, lineHeight: 1.6 }}>
                Situs web ini menyimpan cookies di perangkat Anda. Cookies ini digunakan untuk mengumpulkan informasi tentang bagaimana Anda berinteraksi dengan situs web TEMBOX dan memungkinkan kami untuk mengingat sesi Anda. Kami menggunakan informasi ini untuk meningkatkan dan menyesuaikan pengalaman penjelajahan Anda serta untuk analitik dan metrik pengunjung kami baik di situs web ini maupun media lainnya. Untuk mengetahui lebih lanjut tentang cookies yang kami gunakan, lihat{' '}
                <Link
                  href="/kebijakan-cookie"
                  style={{
                    color: '#7DDCE8',
                    fontWeight: 700,
                    textDecoration: 'underline',
                  }}
                >
                  Kebijakan Cookie
                </Link>
                .
              </p>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '16px',
                flexShrink: 0,
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                onClick={() => setManageOpen(true)}
                style={{
                  backgroundColor: 'transparent',
                  border: '1px solid rgba(125, 220, 232, 0.35)',
                  color: '#7DDCE8',
                  padding: '10px 18px',
                  borderRadius: '8px',
                  fontSize: '13.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Kelola Cookie
              </button>

              <button
                type="button"
                onClick={handleAcceptAll}
                style={{
                  backgroundColor: '#0284C7',
                  border: 'none',
                  color: '#FFFFFF',
                  padding: '11px 22px',
                  borderRadius: '8px',
                  fontSize: '13.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  boxShadow: '0 4px 14px rgba(2, 132, 199, 0.45)',
                }}
              >
                Terima Semua Cookie
              </button>
            </div>
          </div>
        </aside>
      )}

      {manageOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cookie-modal-title"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            backgroundColor: 'rgba(3, 12, 20, 0.78)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '540px',
              backgroundColor: '#091E2C',
              border: '1px solid rgba(125, 220, 232, 0.28)',
              borderRadius: '16px',
              padding: '28px',
              color: '#E2E8F0',
              boxShadow: '0 24px 48px rgba(0, 0, 0, 0.6)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h3 id="cookie-modal-title" style={{ fontSize: '18px', fontWeight: 800, color: '#FFFFFF', margin: 0 }}>
                Pengaturan Preferensi Cookie
              </h3>
              <button
                type="button"
                onClick={() => setManageOpen(false)}
                aria-label="Tutup pengaturan cookie"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#94A3B8',
                  fontSize: '20px',
                  cursor: 'pointer',
                  lineHeight: 1,
                }}
              >
                &times;
              </button>
            </div>

            <p style={{ fontSize: '13px', color: '#94A3B8', lineHeight: 1.6, margin: '0 0 20px 0' }}>
              Atur jenis cookie yang ingin Anda izinkan pada situs TEMBOX. Anda dapat membaca rincian lengkapnya di halaman{' '}
              <Link href="/kebijakan-cookie" style={{ color: '#7DDCE8', textDecoration: 'underline' }}>
                Kebijakan Cookie
              </Link>
              .
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '24px' }}>
              {/* Essential */}
              <div style={{ padding: '14px 16px', borderRadius: '10px', backgroundColor: '#071520', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <strong style={{ fontSize: '14px', color: '#FFFFFF' }}>Cookie Esensial (Wajib)</strong>
                  <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#34D399' }}>Selalu Aktif</span>
                </div>
                <p style={{ fontSize: '12.5px', color: '#94A3B8', margin: 0, lineHeight: 1.5 }}>
                  Diperlukan untuk fungsi dasar sistem seperti sesi login, keamanan autentikasi, keranjang checkout, dan koneksi dashboard IoT.
                </p>
              </div>

              {/* Analytics */}
              <label style={{ padding: '14px 16px', borderRadius: '10px', backgroundColor: '#071520', border: '1px solid rgba(255, 255, 255, 0.08)', cursor: 'pointer', display: 'block' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <strong style={{ fontSize: '14px', color: '#FFFFFF' }}>Cookie Analitik &amp; Performa</strong>
                  <input
                    type="checkbox"
                    checked={analyticsEnabled}
                    onChange={(e) => setAnalyticsEnabled(e.target.checked)}
                    style={{ width: '16px', height: '16px', accentColor: '#0284C7', cursor: 'pointer' }}
                  />
                </div>
                <p style={{ fontSize: '12.5px', color: '#94A3B8', margin: 0, lineHeight: 1.5 }}>
                  Membantu kami mengukur jumlah pengunjung dan sumber trafik (Google Analytics 4) guna meningkatkan kecepatan serta keandalan layanan.
                </p>
              </label>

              {/* Marketing */}
              <label style={{ padding: '14px 16px', borderRadius: '10px', backgroundColor: '#071520', border: '1px solid rgba(255, 255, 255, 0.08)', cursor: 'pointer', display: 'block' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <strong style={{ fontSize: '14px', color: '#FFFFFF' }}>Cookie Pemasaran &amp; Pengiklanan</strong>
                  <input
                    type="checkbox"
                    checked={marketingEnabled}
                    onChange={(e) => setMarketingEnabled(e.target.checked)}
                    style={{ width: '16px', height: '16px', accentColor: '#0284C7', cursor: 'pointer' }}
                  />
                </div>
                <p style={{ fontSize: '12.5px', color: '#94A3B8', margin: 0, lineHeight: 1.5 }}>
                  Digunakan oleh Google Ads dan Meta Pixel untuk mengukur efektivitas kampanye iklan dan menampilkan informasi produk yang relevan.
                </p>
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={handleSavePreferences}
                style={{
                  backgroundColor: 'rgba(255, 255, 255, 0.08)',
                  border: '1px solid rgba(255, 255, 255, 0.16)',
                  color: '#FFFFFF',
                  padding: '10px 18px',
                  borderRadius: '8px',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Simpan Preferensi
              </button>
              <button
                type="button"
                onClick={handleAcceptAll}
                style={{
                  backgroundColor: '#0284C7',
                  border: 'none',
                  color: '#FFFFFF',
                  padding: '10px 20px',
                  borderRadius: '8px',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Terima Semua Cookie
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default CookieConsentBanner;
