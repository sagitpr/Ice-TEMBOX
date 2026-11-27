import React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicHeader } from '../../components/ui/PublicHeader';

export const metadata: Metadata = {
  title: 'Kebijakan Cookie & Privasi Pengguna | TEMBOX',
  description:
    'Penjelasan resmi mengenai penggunaan cookie esensial, analitik (Google Analytics 4), dan pengiklanan (Google Ads & Meta Pixel) pada platform IoT rantai dingin TEMBOX.',
  alternates: {
    canonical: 'https://ice-tembox.vercel.app/kebijakan-cookie',
  },
};

export default function KebijakanCookiePage() {
  return (
    <div style={{ backgroundColor: '#071A27', color: '#E2E8F0', minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <PublicHeader />

      <section style={{ padding: '56px 20px 36px', borderBottom: '1px solid rgba(255, 255, 255, 0.08)' }}>
        <div style={{ maxWidth: '880px', margin: '0 auto' }}>
          <span
            style={{
              fontSize: '11px',
              fontWeight: 800,
              letterSpacing: '0.14em',
              textTransform: 'uppercase',
              color: '#7DDCE8',
              display: 'block',
              marginBottom: '10px',
            }}
          >
            TRANSPARANSI &amp; PRIVASI
          </span>
          <h1 style={{ fontSize: 'clamp(1.8rem, 3.2vw, 2.6rem)', fontWeight: 800, color: '#FFFFFF', marginBottom: '12px' }}>
            Kebijakan Cookie TEMBOX
          </h1>
          <p style={{ fontSize: '14.5px', color: '#94A3B8', margin: 0, lineHeight: 1.6 }}>
            Terakhir diperbarui: November 2026 &middot; Berlaku untuk seluruh situs web dan dashboard pemantauan IoT TEMBOX.
          </p>
        </div>
      </section>

      <main style={{ maxWidth: '880px', margin: '0 auto', padding: '40px 20px 80px', width: '100%', display: 'flex', flexDirection: 'column', gap: '32px' }}>
        <section>
          <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#FFFFFF', marginBottom: '10px' }}>
            1. Apa itu Cookie?
          </h2>
          <p style={{ fontSize: '14.5px', color: '#CBD5E1', lineHeight: 1.75, margin: 0 }}>
            Cookie adalah berkas teks kecil yang disimpan oleh peramban (browser) di komputer atau ponsel Anda saat mengunjungi situs web. Cookie membantu situs web mengingat status sesi login, preferensi tampilan, serta memahami bagaimana pengunjung berinteraksi dengan halaman produk dan layanan TEMBOX.
          </p>
        </section>

        <section>
          <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#FFFFFF', marginBottom: '14px' }}>
            2. Jenis Cookie yang Kami Gunakan
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ padding: '20px', borderRadius: '12px', backgroundColor: '#091E2C', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 700, color: '#7DDCE8', margin: '0 0 6px 0' }}>
                a. Cookie Esensial (Mutlak Diperlukan)
              </h3>
              <p style={{ fontSize: '14px', color: '#CBD5E1', lineHeight: 1.65, margin: 0 }}>
                Digunakan untuk menjaga keamanan akses akun (`tembox_session`), validasi formulir anti-bot (Google reCAPTCHA), proses checkout perangkat IoT, dan menyimpan pilihan persetujuan cookie Anda (`tembox_cookie_consent`). Cookie ini tidak dapat dinonaktifkan karena sistem tidak dapat berjalan tanpa cookie ini.
              </p>
            </div>

            <div style={{ padding: '20px', borderRadius: '12px', backgroundColor: '#091E2C', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 700, color: '#7DDCE8', margin: '0 0 6px 0' }}>
                b. Cookie Analitik &amp; Performa
              </h3>
              <p style={{ fontSize: '14px', color: '#CBD5E1', lineHeight: 1.65, margin: 0 }}>
                Kami menggunakan Google Analytics 4 (GA4) dengan anonimisasi IP untuk mengukur jumlah kunjungan, halaman katalog atau kategori palka ikan yang paling banyak dilihat, serta kinerja teknis website. Data ini digunakan secara agregat untuk meningkatkan pengalaman pengguna.
              </p>
            </div>

            <div style={{ padding: '20px', borderRadius: '12px', backgroundColor: '#091E2C', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 700, color: '#7DDCE8', margin: '0 0 6px 0' }}>
                c. Cookie Pemasaran &amp; Pengiklanan
              </h3>
              <p style={{ fontSize: '14px', color: '#CBD5E1', lineHeight: 1.65, margin: 0 }}>
                Apabila Anda menyetujui cookie pemasaran, kami menggunakan tag konversi Google Ads dan Meta Pixel untuk mengukur efektivitas iklan kami di mesin pencari dan media sosial serta memastikan informasi produk TEMBOX menjangkau nelayan dan pelaku usaha perikanan yang tepat.
              </p>
            </div>
          </div>
        </section>

        <section>
          <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#FFFFFF', marginBottom: '10px' }}>
            3. Mengelola Preferensi Cookie Anda
          </h2>
          <p style={{ fontSize: '14.5px', color: '#CBD5E1', lineHeight: 1.75, margin: '0 0 14px 0' }}>
            Anda dapat mengubah atau mencabut persetujuan cookie kapan saja melalui pengaturan peramban Anda (Chrome, Safari, Firefox, Edge) dengan menghapus data situs untuk domain TEMBOX, sehingga panel preferensi cookie akan muncul kembali saat Anda memuat ulang halaman.
          </p>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
            <Link
              href="/market"
              style={{
                display: 'inline-block',
                backgroundColor: '#0284C7',
                color: '#FFFFFF',
                padding: '10px 20px',
                borderRadius: '8px',
                fontWeight: 700,
                fontSize: '13.5px',
                textDecoration: 'none',
              }}
            >
              Kembali ke Katalog Produk
            </Link>
            <Link
              href="/contact"
              style={{
                display: 'inline-block',
                backgroundColor: 'rgba(255, 255, 255, 0.06)',
                border: '1px solid rgba(255, 255, 255, 0.14)',
                color: '#E2E8F0',
                padding: '10px 20px',
                borderRadius: '8px',
                fontWeight: 600,
                fontSize: '13.5px',
                textDecoration: 'none',
              }}
            >
              Hubungi Tim Privasi
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
