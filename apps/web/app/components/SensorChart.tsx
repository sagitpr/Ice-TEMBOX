'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  Clock,
  ChevronDown,
  Check,
  TrendingUp,
  Bell,
  BellOff,
  ArrowRight,
  Thermometer,
  ShieldCheck,
  AlertTriangle,
} from './Icons';
import type { TelemetryLogItem } from '../../hooks/useTelemetryRealtime';
import type { HeaderNotificationItem } from '../../lib/services/dashboardService';
import { isValidReading } from '../../modules/analytics/coldChainML.service';

export interface TelemetryChartPoint {
  temperature_c?: number;
  recorded_at?: string;
  signal_rssi?: number | null;
  ping_ms?: number | null;
}

type RangeKey = 'today' | 'yesterday' | '24h' | '7d' | '30d';

interface SensorChartProps {
  onViewAllNotif?: () => void;
  telemetryLogs?: TelemetryLogItem[] | TelemetryChartPoint[];
  notifications?: HeaderNotificationItem[];
  selectedDeviceCode?: string | null;
}

export const SensorChart: React.FC<SensorChartProps> = ({
  onViewAllNotif,
  telemetryLogs = [],
  notifications = [],
  selectedDeviceCode = null,
}) => {
  const [filterOpen, setFilterOpen] = useState(false);
  const [selectedRange, setSelectedRange] = useState<RangeKey>('today');
  const [selectedLabel, setSelectedLabel] = useState('Hari ini');
  const [rangeLogs, setRangeLogs] = useState<TelemetryChartPoint[] | null>(null);
  const [loadingRange, setLoadingRange] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const filterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(event.target as Node)) {
        setFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const ranges: { id: RangeKey; label: string }[] = [
    { id: 'today', label: 'Hari ini' },
    { id: 'yesterday', label: 'Kemarin' },
    { id: '24h', label: '24 Jam Terakhir' },
    { id: '7d', label: '7 Hari Terakhir' },
    { id: '30d', label: '30 Hari Terakhir' },
  ];

  // Fetch filtered telemetry from API whenever range or device changes
  useEffect(() => {
    if (!selectedDeviceCode) {
      setRangeLogs(null);
      return;
    }

    let active = true;
    setLoadingRange(true);
    const reqLimit = selectedRange === '24h' || selectedRange === '7d' || selectedRange === '30d' ? 500 : 180;
    fetch(
      `/api/telemetry?device_code=${encodeURIComponent(selectedDeviceCode)}&range=${selectedRange}&limit=${reqLimit}`,
      { cache: 'no-store' }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active) return;
        if (data && Array.isArray(data.logs)) {
          setRangeLogs(data.logs);
        } else {
          setRangeLogs([]);
        }
      })
      .catch(() => {
        if (active) setRangeLogs(null);
      })
      .finally(() => {
        if (active) setLoadingRange(false);
      });

    return () => {
      active = false;
    };
  }, [selectedRange, selectedDeviceCode]);

  const handleSelectRange = (range: RangeKey, label: string) => {
    setSelectedRange(range);
    setSelectedLabel(label);
    setFilterOpen(false);
  };

  // Combine fetched range logs with live stream (WIB UTC+7 day boundary)
  const rawPoints: TelemetryChartPoint[] = (() => {
    const base = rangeLogs !== null && rangeLogs.length > 0 ? rangeLogs : (selectedRange === 'yesterday' ? [] : telemetryLogs);
    if (selectedRange === 'yesterday') {
      return [...base]
        .filter((p) => isValidReading(Number(p.temperature_c)))
        .sort((a, b) => new Date(a.recorded_at || 0).getTime() - new Date(b.recorded_at || 0).getTime());
    }

    const nowMs = Date.now();
    const wibOffsetMs = 7 * 60 * 60 * 1000;
    const wibNow = new Date(nowMs + wibOffsetMs);
    const startOfTodayWibMs =
      Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), wibNow.getUTCDate()) - wibOffsetMs;

    const minMs =
      selectedRange === 'today'
        ? startOfTodayWibMs
        : selectedRange === '24h'
          ? nowMs - 24 * 60 * 60 * 1000
          : selectedRange === '7d'
            ? nowMs - 7 * 24 * 60 * 60 * 1000
            : nowMs - 30 * 24 * 60 * 60 * 1000;

    const mergedMap = new Map<string, TelemetryChartPoint>();
    for (const item of base) {
      if (item.recorded_at && isValidReading(Number(item.temperature_c))) {
        mergedMap.set(item.recorded_at, item);
      }
    }
    for (const live of telemetryLogs) {
      if (
        live.recorded_at &&
        isValidReading(Number(live.temperature_c)) &&
        new Date(live.recorded_at).getTime() >= minMs
      ) {
        mergedMap.set(live.recorded_at, live);
      }
    }

    return Array.from(mergedMap.values()).sort(
      (a, b) => new Date(a.recorded_at || 0).getTime() - new Date(b.recorded_at || 0).getTime()
    );
  })();

  // Downsample evenly to max 24 points so chart remains crisp
  const chartPoints =
    rawPoints.length <= 24
      ? rawPoints
      : rawPoints.filter((_, idx) => idx === 0 || idx === rawPoints.length - 1 || idx % Math.ceil(rawPoints.length / 24) === 0);
  const hasData = chartPoints.length > 0;

  // Build SVG path
  const svgWidth = 560;
  const svgHeight = 200;
  const paddingX = 44;
  const paddingY = 30;

  let pathD = '';
  let areaD = '';
  let yMinVal = -2;
  let yMaxVal = 6;
  const coordinatePoints: Array<{ x: number; y: number; temp: number; time: string }> = [];

  if (hasData) {
    const temps = chartPoints.map((p) => Number(p.temperature_c));
    yMinVal = Math.min(-2, Math.floor(Math.min(...temps)));
    yMaxVal = Math.max(6, Math.ceil(Math.max(...temps)));
    const rangeVal = yMaxVal - yMinVal || 1;

    chartPoints.forEach((p, index) => {
      const temp = Number(p.temperature_c);
      const x =
        chartPoints.length === 1
          ? svgWidth / 2
          : paddingX + (index / (chartPoints.length - 1)) * (svgWidth - paddingX * 2);
      const normalizedY = (temp - yMinVal) / rangeVal;
      const y = svgHeight - paddingY - normalizedY * (svgHeight - paddingY * 2);

      const d = p.recorded_at ? new Date(p.recorded_at) : new Date();
      const timeStr =
        selectedRange === '7d' || selectedRange === '30d'
          ? d.toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit' }) +
            ' ' +
            d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false })
          : d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false });
      coordinatePoints.push({ x, y, temp, time: timeStr });
    });

    if (coordinatePoints.length > 1) {
      pathD = coordinatePoints.reduce((acc, pt, i) => `${acc} ${i === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`, '');
      const firstX = coordinatePoints[0].x;
      const lastX = coordinatePoints[coordinatePoints.length - 1].x;
      const bottomY = svgHeight - paddingY;
      areaD = `${pathD} L ${lastX} ${bottomY} L ${firstX} ${bottomY} Z`;
    }
  }

  return (
    <div className="dashboard-grid-split flat-chart-split">
      {/* Left: Real-time Chart Panel (Separated by vertical hairline divider) */}
      <div className="flat-chart-col-left">
        <div className="panel-header flat-panel-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h2 className="panel-title">Grafik Suhu Real-Time</h2>
            {hasData && (
              <span style={{ fontSize: '11.5px', color: '#059669', fontWeight: 600 }}>
                • Live Stream
              </span>
            )}
          </div>

          {/* Time Filter Interactive Dropdown */}
          <div className="chart-filter-dropdown-wrap" ref={filterRef}>
            <button
              type="button"
              className="chart-filter-btn"
              id="dashChartFilterBtn"
              aria-expanded={filterOpen}
              aria-haspopup="true"
              onClick={() => setFilterOpen(!filterOpen)}
            >
              <Clock size={14} color="#0284C7" />
              <span id="dashChartFilterLabel">{selectedLabel}</span>
              <ChevronDown size={14} color="#64748B" className="filter-chevron" />
            </button>

            <div className={`chart-filter-menu ${filterOpen ? 'open' : ''}`} id="dashChartFilterMenu">
              <div className="filter-menu-header">Rentang Waktu</div>
              {ranges.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`filter-menu-item ${selectedRange === r.id ? 'active' : ''}`}
                  onClick={() => handleSelectRange(r.id, r.label)}
                >
                  <Check size={14} />
                  <span>{r.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="chart-container-box flat-chart-container" id="dashChartBox" style={{ minHeight: '260px' }}>
          {hasData ? (
            <div style={{ width: '100%', overflowX: 'auto' }}>
              <svg
                viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                className="chart-svg-layer"
                style={{ width: '100%', height: '220px', display: 'block' }}
              >
                <defs>
                  <linearGradient id="palkaTempGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#0284C7" stopOpacity="0.28" />
                    <stop offset="100%" stopColor="#0284C7" stopOpacity="0.0" />
                  </linearGradient>
                </defs>

                {/* Y-Axis Scale Labels & Gridlines */}
                <line x1={paddingX} y1={paddingY} x2={svgWidth - paddingX} y2={paddingY} stroke="#F1F5F9" strokeWidth="1" strokeDasharray="3 3" />
                <text x={paddingX - 6} y={paddingY + 3.5} fontSize="10" fill="#64748B" textAnchor="end">
                  {`${yMaxVal > 0 ? '+' : ''}${yMaxVal}°C`}
                </text>

                <line x1={paddingX} y1={svgHeight / 2} x2={svgWidth - paddingX} y2={svgHeight / 2} stroke="#E2E8F0" strokeWidth="1" strokeDasharray="3 3" />
                <text x={paddingX - 6} y={svgHeight / 2 + 3.5} fontSize="10" fill="#64748B" textAnchor="end">
                  {`${Math.round((yMaxVal + yMinVal) / 2) > 0 ? '+' : ''}${Math.round((yMaxVal + yMinVal) / 2)}°C`}
                </text>

                <line x1={paddingX} y1={svgHeight - paddingY} x2={svgWidth - paddingX} y2={svgHeight - paddingY} stroke="#E2E8F0" strokeWidth="1" />
                <text x={paddingX - 6} y={svgHeight - paddingY + 3.5} fontSize="10" fill="#64748B" textAnchor="end">
                  {`${yMinVal > 0 ? '+' : ''}${yMinVal}°C`}
                </text>

                {/* Shaded Area & Polyline */}
                {areaD && <path d={areaD} fill="url(#palkaTempGradient)" />}
                {pathD && (
                  <path d={pathD} fill="none" stroke="#0284C7" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                )}

                {/* Data Points + Temperature Labels + Interactive Tooltip */}
                {coordinatePoints.map((pt, idx) => {
                  const isLatest = idx === coordinatePoints.length - 1;
                  const showTempLabel = isLatest || idx % Math.max(1, Math.floor(coordinatePoints.length / 4)) === 0;
                  return (
                    <g
                      key={idx}
                      style={{ cursor: 'pointer' }}
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      onClick={() => setHoveredIdx(hoveredIdx === idx ? null : idx)}
                    >
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={hoveredIdx === idx || isLatest ? 4.5 : 3.5}
                        fill={isLatest ? '#0284C7' : '#FFFFFF'}
                        stroke="#0284C7"
                        strokeWidth="2"
                      >
                        <title>{`${pt.temp.toFixed(1)}°C (${pt.time} WIB)`}</title>
                      </circle>
                      {showTempLabel && hoveredIdx !== idx && (
                        <text
                          x={pt.x}
                          y={Math.max(14, pt.y - 9)}
                          fontSize="9.5"
                          fontWeight={isLatest ? '700' : '600'}
                          fill={isLatest ? '#0284C7' : '#475569'}
                          textAnchor="middle"
                        >
                          {`${pt.temp.toFixed(1)}°C`}
                        </text>
                      )}
                      {(idx % Math.max(1, Math.floor(coordinatePoints.length / 5)) === 0 || isLatest) && (
                        <text x={pt.x} y={svgHeight - 10} fontSize="10" fill="#94A3B8" textAnchor="middle">
                          {pt.time}
                        </text>
                      )}
                    </g>
                  );
                })}

                {hoveredIdx !== null && coordinatePoints[hoveredIdx] && (() => {
                  const hp = coordinatePoints[hoveredIdx];
                  const tx = Math.min(svgWidth - 115, Math.max(paddingX, hp.x - 52));
                  const ty = Math.max(8, hp.y - 38);
                  return (
                    <g pointerEvents="none">
                      <rect x={tx} y={ty} width="106" height="26" rx="6" fill="#0F172A" />
                      <text x={tx + 53} y={ty + 16.5} fontSize="10.5" fontWeight="700" fill="#FFFFFF" textAnchor="middle">
                        {`${hp.temp.toFixed(1)}°C • ${hp.time} WIB`}
                      </text>
                    </g>
                  );
                })()}
              </svg>
            </div>
          ) : (
            <div className="empty-state-card flat-empty-state" id="dashChartEmpty">
              <div className="empty-state-icon">
                <TrendingUp size={24} />
              </div>
              <h3 className="empty-state-title">
                {loadingRange ? 'Memuat data grafik...' : `Belum ada data suhu (${selectedLabel})`}
              </h3>
              <p className="empty-state-desc">
                {loadingRange
                  ? `Mengambil riwayat suhu palka untuk rentang ${selectedLabel}...`
                  : `Belum ada rekaman suhu pada rentang waktu ${selectedLabel}.`}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Right: Recent Notifications Panel */}
      <div className="flat-chart-col-right">
        <div className="panel-header flat-panel-header">
          <h2 className="panel-title">Notifikasi Terbaru</h2>
          <button
            type="button"
            onClick={onViewAllNotif}
            className="panel-link"
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '12.5px',
              fontWeight: 600,
              color: '#0284C7',
            }}
          >
            <span>Lihat Semua</span>
            <ArrowRight size={13} />
          </button>
        </div>

        <div id="dashNotifContainer" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {notifications && notifications.length > 0 ? (
            notifications.slice(0, 3).map((item) => {
              const isDanger = item.severity === 'critical' || item.severity === 'warning';
              const isInfo = item.severity === 'info';
              const iconColor =
                item.severity === 'critical'
                  ? '#DC2626'
                  : item.severity === 'warning'
                    ? '#D97706'
                    : isInfo
                      ? '#0284C7'
                      : '#16A34A';
              return (
                <div
                  key={item.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '10px',
                    padding: '10px 0',
                    borderBottom: '1px solid #F1F5F9',
                  }}
                >
                  <div style={{ marginTop: '2px', flexShrink: 0, color: iconColor }}>
                    {isDanger ? <AlertTriangle size={16} color={iconColor} /> : isInfo ? <Thermometer size={16} color={iconColor} /> : <ShieldCheck size={16} color={iconColor} />}
                  </div>
                  <div>
                    <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#0F172A', lineHeight: 1.3 }}>
                      {item.title}
                    </div>
                    <div style={{ fontSize: '11.5px', color: '#64748B', marginTop: '2px', lineHeight: 1.4 }}>
                      {item.message}
                    </div>
                    <div style={{ fontSize: '10.5px', color: '#94A3B8', marginTop: '4px' }}>
                      {item.time}
                    </div>
                  </div>
                </div>
              );
            })
          ) : (
            <div style={{ padding: '24px 0', textAlign: 'center', color: '#94A3B8' }}>
              <BellOff size={24} style={{ margin: '0 auto 8px', strokeWidth: 1.5, opacity: 0.6 }} />
              <div style={{ fontSize: '13px', fontWeight: 600, color: '#64748B' }}>Belum ada notifikasi</div>
              <div style={{ fontSize: '11.5px', color: '#94A3B8', marginTop: '2px' }}>
                Peringatan suhu dan status insulasi palka akan muncul otomatis di sini saat perangkat aktif.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SensorChart;
