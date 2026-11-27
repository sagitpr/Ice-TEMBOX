import React from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicHeader } from '../../components/ui/PublicHeader';
import {
  PRIMARY_TOPICS,
  COMMODITIES,
  REGIONS,
  FOCUS_TOPICS,
} from '../lib/seo-data';

export const metadata: Metadata = {
  title: 'Direktori Kategori Rantai Dingin, Box & Palka Ikan Indonesia | TEMBOX',
  description:
    'Indeks lengkap 10.000+ kategori pemantauan suhu palka ikan, box pendingin coolbox, komoditas tangkapan laut, dan pelabuhan perikanan Indonesia.',
  keywords: [
    'kategori palka ikan',
    'box pendingin ikan',
    'coolbox ikan nelayan',
    'monitoring suhu ikan',
    'pelabuhan perikanan indonesia',
  ],
  alternates: {
    canonical: 'https://ice-tembox.vercel.app/kategori',
  },
};

export default function KategoriDirectoryPage() {
  return (
    <div style={{ backgroundColor: '#071A27', color: '#E2E8F0', minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <PublicHeader />

      <section style={{ padding: '56px 20px 36px', borderBottom: '1px solid rgba(255, 255, 255, 0.08)' }}>
        <div style={{ maxWidth: '1140px', margin: '0 auto' }}>
          <span style={{ fontSize: '11px', fontWeight: 800, letterSpacing: '0.14em', textTransform: 'uppercase', color: '#7DDCE8', display: 'block', marginBottom: '10px' }}>
            DIREKTORI KATEGORI &amp; WILAYAH
          </span>
          <h1 style={{ fontSize: 'clamp(1.8rem, 3.4vw, 2.8rem)', fontWeight: 800, color: '#FFFFFF', marginBottom: '12px' }}>
            Kategori Pemantauan Suhu Palka &amp; Box Ikan
          </h1>
          <p style={{ fontSize: '15px', color: '#94A3B8', maxWidth: '720px', lineHeight: 1.6, margin: 0 }}>
            Telusuri solusi teknologi IoT TEMBOX berdasarkan topik rantai dingin, jenis komoditas ikan segar, serta pelabuhan perikanan di seluruh Indonesia.
          </p>
        </div>
      </section>

      <main style={{ maxWidth: '1140px', margin: '0 auto', padding: '40px 20px 80px', width: '100%', display: 'flex', flexDirection: 'column', gap: '40px' }}>
        {/* Primary Topics */}
        <section>
          <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#FFFFFF', marginBottom: '16px' }}>
            Topik Utama Rantai Dingin
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '16px' }}>
            {[
              { slug: 'ikan', title: 'Solusi Monitoring Palka Ikan' },
              { slug: 'box', title: 'Box Pendingin & Coolbox Cerdas' },
              { slug: 'box-ikan', title: 'Box Penyimpanan Ikan Segar' },
              { slug: 'palka-ikan', title: 'Sistem Suhu Palka Ikan Kapal' },
              ...PRIMARY_TOPICS.map((t) => ({ slug: t.slug, title: t.title })),
            ].map((item) => (
              <Link
                key={item.slug}
                href={`/pencarian/${item.slug}`}
                style={{
                  display: 'block',
                  padding: '16px 20px',
                  borderRadius: '12px',
                  backgroundColor: '#0B2D42',
                  border: '1px solid rgba(125, 220, 232, 0.18)',
                  color: '#E2E8F0',
                  textDecoration: 'none',
                  fontWeight: 600,
                  fontSize: '14px',
                }}
              >
                {item.title} &rarr;
              </Link>
            ))}
          </div>
        </section>

        {/* Commodities */}
        <section>
          <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#FFFFFF', marginBottom: '16px' }}>
            Kategori Komoditas Ikan &amp; Hasil Laut ({COMMODITIES.length} Komoditas)
          </h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
            {COMMODITIES.map((c) => (
              <Link
                key={c.slug}
                href={`/pencarian/${FOCUS_TOPICS[0].slug}-${c.slug}`}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  backgroundColor: 'rgba(11, 45, 66, 0.7)',
                  border: '1px solid rgba(255, 255, 255, 0.1)',
                  color: '#7DDCE8',
                  textDecoration: 'none',
                  fontSize: '13px',
                  fontWeight: 600,
                }}
              >
                {c.name} ({c.temp})
              </Link>
            ))}
          </div>
        </section>

        {/* Regions */}
        <section>
          <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#FFFFFF', marginBottom: '16px' }}>
            Sentra &amp; Pelabuhan Perikanan ({REGIONS.length} Wilayah)
          </h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
            {REGIONS.map((r) => (
              <Link
                key={r.slug}
                href={`/pencarian/monitoring-suhu-palka-${r.slug}`}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  backgroundColor: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid rgba(255, 255, 255, 0.1)',
                  color: '#CBD5E1',
                  textDecoration: 'none',
                  fontSize: '13px',
                }}
              >
                {r.name}
              </Link>
            ))}
          </div>
        </section>

        {/* Cross-matrix links for Googlebot discovery */}
        <section>
          <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#FFFFFF', marginBottom: '16px' }}>
            Kombinasi Kategori Populer
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '10px' }}>
            {FOCUS_TOPICS.slice(0, 4).flatMap((f) =>
              COMMODITIES.slice(0, 6).map((c) => (
                <Link
                  key={`${f.slug}-${c.slug}`}
                  href={`/pencarian/${f.slug}-${c.slug}-${REGIONS[0].slug}`}
                  style={{
                    color: '#94A3B8',
                    fontSize: '13px',
                    textDecoration: 'none',
                    padding: '6px 0',
                    borderBottom: '1px solid rgba(255,255,255,0.05)',
                  }}
                >
                  {f.title} {c.name}
                </Link>
              ))
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
