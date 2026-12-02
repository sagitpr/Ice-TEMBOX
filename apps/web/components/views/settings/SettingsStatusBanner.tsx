import React from 'react';

interface SettingsStatusBannerProps {
  deviceCount: number;
}

export const SettingsStatusBanner: React.FC<SettingsStatusBannerProps> = ({ deviceCount }) => {
  return (
    <div
      style={{
        padding: '12px 0',
        borderBottom: '1px solid #E2E8F0',
        marginBottom: '24px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '10px',
        fontSize: '13px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <span style={{ fontSize: '13px', fontWeight: 600, color: '#0F172A' }}>
          Manajemen Perangkat & Sistem
        </span>
      </div>
      <span
        style={{
          fontSize: '13px',
          fontWeight: 600,
          color: deviceCount > 0 ? '#0F172A' : '#64748B',
        }}
      >
        {deviceCount} Perangkat Terdaftar
      </span>
    </div>
  );
};

export default SettingsStatusBanner;
