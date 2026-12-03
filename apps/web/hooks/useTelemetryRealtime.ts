'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { getSupabaseClient } from '../modules/supabase/supabaseClient';
import { runColdChainML, type AnomalyType } from '../modules/analytics/coldChainML.service';
import { useTemboxRealtime } from './useTemboxRealtime';

export interface TelemetryLogItem {
  id?: number | string;
  msg_id?: string | null;
  temperature_c: number;
  humidity_pct?: number | null;
  battery_pct?: number | null;
  signal_rssi?: number | null;
  ping_ms?: number | null;
  sd_status?: string | null;
  offline_queue_count?: number | null;
  recorded_at: string;
}

export interface TelemetryRealtimeState {
  currentTemp: string;
  currentTempNum: number | null;
  tempStatus: string;
  iceCondition: string;
  minTemp: string;
  maxTemp: string;
  tempDeltaPerHour: string;
  iceRemainingHours: string;
  systemStatus: string;
  systemConnected: boolean;
  pingMs: number | null;
  signalRssi: number | null;
  lastUpdate: string;
  lastUpdateDate: string;
  sdStatus: string;
  rtcStatus: string;
  devicesList: Array<{ code: string; name: string }>;
  selectedDeviceCode: string | null;
  setSelectedDeviceCode: (code: string | null) => void;
  telemetryLogs: TelemetryLogItem[];
  testPing: () => Promise<number>;
  refreshTelemetry: () => Promise<void>;
  freshnessScore: number | null;
  freshnessGrade: string;
  anomalyType: AnomalyType;
  anomalyLabel: string;
  anomalyCount: number;
  recommendation: string;
  ambientTemp: number | null;
  tempDiffAmbient: number | null;
}

export function useTelemetryRealtime(initialDeviceCode: string | null = null): TelemetryRealtimeState {
  const [devicesList, setDevicesList] = useState<Array<{ code: string; name: string }>>([]);
  const [selectedDeviceCode, setSelectedDeviceCode] = useState<string | null>(initialDeviceCode);
  const [telemetryLogs, setTelemetryLogs] = useState<TelemetryLogItem[]>([]);
  const [currentTempNum, setCurrentTempNum] = useState<number | null>(null);
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [signalRssi, setSignalRssi] = useState<number | null>(null);
  const [systemConnected, setSystemConnected] = useState<boolean>(false);
  const [connectionStatusText, setConnectionStatusText] = useState<string>('Menunggu Data');
  const [lastUpdate, setLastUpdate] = useState<string>('--');
  const [lastUpdateDate, setLastUpdateDate] = useState<string>('');
  const [sdStatus, setSdStatus] = useState<string>('--');
  const [rtcStatus, setRtcStatus] = useState<string>('--');

  const lastSeenRef = useRef<number | null>(null);

  // Fetch real registered devices on mount
  useEffect(() => {
    let isMounted = true;
    const fetchRegisteredDevices = async () => {
      try {
        const res = await fetch('/api/iot/devices');
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.devices)) {
          const list: Array<{ code: string; name: string }> = data.devices.map((d: { device_code?: string; serial_number?: string; device_name?: string }) => ({
            code: d.device_code || d.serial_number || '',
            name: d.device_name || d.device_code || d.serial_number || 'Perangkat TEMBOX',
          })).filter((d: { code: string }) => Boolean(d.code));

          if (isMounted) {
            setDevicesList(list);
            if (list.length > 0) {
              setSelectedDeviceCode((prev) => prev || list[0].code);
            } else {
              setSelectedDeviceCode(null);
              setConnectionStatusText('Belum Ada Perangkat');
            }
          }
        }
      } catch (err) {
        console.warn('[Telemetry Hook] Error fetching devices:', err);
      }
    };

    fetchRegisteredDevices();
    return () => {
      isMounted = false;
    };
  }, []);

  // Process incoming telemetry data point
  const processTelemetryPoint = useCallback((point: {
    id?: number | string;
    msg_id?: string | null;
    temperature_c: number;
    signal_rssi?: number | null;
    ping_ms?: number | null;
    sd_status?: string | null;
    recorded_at?: string;
    device_timestamp?: string;
    created_at?: string;
  }) => {
    const temp = Number(point.temperature_c);
    if (!isNaN(temp)) {
      setCurrentTempNum(temp);
    }

    if (point.signal_rssi !== undefined && point.signal_rssi !== null) {
      setSignalRssi(point.signal_rssi);
    }

    // Accurate Ping calculation
    if (point.ping_ms !== undefined && point.ping_ms !== null) {
      setPingMs(point.ping_ms);
    } else if (point.device_timestamp && point.created_at) {
      const sentTime = new Date(point.device_timestamp).getTime();
      const recvTime = new Date(point.created_at).getTime();
      const diff = Math.abs(recvTime - sentTime);
      if (diff > 0 && diff < 5000) {
        setPingMs(diff);
      }
    }

    if (point.sd_status === 'OK' || point.sd_status === 'OK_SYNCED') {
      const qCount = typeof (point as { offline_queue_count?: number | null }).offline_queue_count === 'number'
        ? (point as { offline_queue_count?: number | null }).offline_queue_count
        : 0;
      setSdStatus(`MicroSD Aktif • Antrean: ${qCount}`);
    } else if (point.sd_status === 'NO_SD' || point.sd_status === 'ERR' || point.sd_status === 'SD:ERR') {
      setSdStatus('MicroSD Tidak Terdeteksi');
    } else if (point.sd_status) {
      setSdStatus(point.sd_status);
    } else {
      setSdStatus('--');
    }

    const recDate = point.recorded_at ? new Date(point.recorded_at) : new Date();
    lastSeenRef.current = recDate.getTime();
    setSystemConnected(true);
    setConnectionStatusText('Terkoneksi');

    // Format time: HH.mm.ss WIB
    const hours = String(recDate.getHours()).padStart(2, '0');
    const minutes = String(recDate.getMinutes()).padStart(2, '0');
    const seconds = String(recDate.getSeconds()).padStart(2, '0');
    setLastUpdate(`${hours}.${minutes}.${seconds} WIB`);
    setLastUpdateDate('Hari ini, ' + recDate.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }));
    setRtcStatus('RTC DS1302 Aktif');

    const normalizedRecordedAt = point.recorded_at || recDate.toISOString();

    setTelemetryLogs((prev) => {
      const exists = prev.some((p) => {
        if (point.msg_id && p.msg_id) {
          return p.msg_id === point.msg_id;
        }
        return p.recorded_at === normalizedRecordedAt;
      });
      if (exists) return prev;

      const merged: TelemetryLogItem[] = [
        {
          id: point.id,
          msg_id: point.msg_id ?? null,
          temperature_c: temp,
          signal_rssi: point.signal_rssi ?? null,
          ping_ms: point.ping_ms ?? null,
          sd_status: point.sd_status ?? 'OK',
          recorded_at: normalizedRecordedAt,
        },
        ...prev,
      ];

      // Sort chronologically (newest first) so SD-synced historical points fill gaps in order
      merged.sort((a, b) => new Date(b.recorded_at).getTime() - new Date(a.recorded_at).getTime());
      return merged.slice(0, 60);
    });
  }, []);

  // 1-second watchdog checking for connection loss after 20 seconds
  useEffect(() => {
    const checkWatchdog = () => {
      if (!selectedDeviceCode) {
        setSystemConnected(false);
        setConnectionStatusText('Belum Ada Perangkat');
        return;
      }

      if (!lastSeenRef.current) {
        setSystemConnected(false);
        setConnectionStatusText('Menunggu Data');
        return;
      }

      const diffSec = Math.floor((Date.now() - lastSeenRef.current) / 1000);
      if (diffSec <= 25) {
        setSystemConnected(true);
        setConnectionStatusText('Terkoneksi');
      } else {
        setSystemConnected(false);
        if (diffSec < 60) {
          setConnectionStatusText(`Terputus (${diffSec} dtk lalu)`);
        } else {
          const diffMin = Math.floor(diffSec / 60);
          setConnectionStatusText(`Terputus (${diffMin} mnt lalu)`);
        }
      }
    };

    checkWatchdog();
    const interval = setInterval(checkWatchdog, 1000);
    return () => clearInterval(interval);
  }, [selectedDeviceCode]);

  // Fetch initial telemetry from /api/telemetry
  const refreshTelemetry = useCallback(async () => {
    if (!selectedDeviceCode) {
      setTelemetryLogs([]);
      setCurrentTempNum(null);
      setSystemConnected(false);
      setConnectionStatusText('Belum Ada Perangkat');
      return;
    }

    try {
      const res = await fetch(`/api/telemetry?device_code=${encodeURIComponent(selectedDeviceCode)}&limit=30`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.logs) && data.logs.length > 0) {
        setTelemetryLogs(data.logs);
        const latest = data.logs[0];
        processTelemetryPoint(latest);
      }
    } catch (err) {
      console.warn('[Telemetry Hook] Error loading initial telemetry:', err);
    }
  }, [selectedDeviceCode, processTelemetryPoint]);

  useEffect(() => {
    refreshTelemetry();
    if (!selectedDeviceCode) return;
    const pollInterval = setInterval(() => {
      refreshTelemetry();
    }, 5000);
    return () => clearInterval(pollInterval);
  }, [refreshTelemetry, selectedDeviceCode]);

  // Supabase Realtime WebSocket subscription (INSERT & UPDATE)
  useEffect(() => {
    if (!selectedDeviceCode) return;

    let supabaseChannel: ReturnType<ReturnType<typeof getSupabaseClient>['channel']> | null = null;

    try {
      const supabase = getSupabaseClient();
      supabaseChannel = supabase
        .channel(`realtime_telemetry_${selectedDeviceCode}`)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'telemetry_logs' },
          (payload) => {
            const newRecord = payload.new as {
              temperature_c: number;
              signal_rssi?: number;
              ping_ms?: number;
              sd_status?: string;
              recorded_at?: string;
              device_timestamp?: string;
              created_at?: string;
            };
            if (newRecord && typeof newRecord.temperature_c === 'number') {
              processTelemetryPoint(newRecord);
            }
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'devices' },
          (payload) => {
            const dev = payload.new as {
              device_code?: string;
              serial_number?: string;
              status?: string;
              last_temperature_c?: number;
              last_seen_at?: string;
            };
            if (dev && (!dev.device_code || dev.device_code === selectedDeviceCode || dev.serial_number === selectedDeviceCode)) {
              if (dev.status === 'offline') {
                setSystemConnected(false);
                setConnectionStatusText('Terputus');
                return;
              }
              if (dev.status === 'online') {
                setSystemConnected(true);
                setConnectionStatusText('Terkoneksi');
              }
              if (typeof dev.last_temperature_c === 'number') {
                processTelemetryPoint({
                  temperature_c: dev.last_temperature_c,
                  recorded_at: dev.last_seen_at,
                });
              }
            }
          }
        )
        .subscribe();
    } catch {
      // Supabase credentials unset in development/offline mode
    }

    return () => {
      if (supabaseChannel) {
        try {
          supabaseChannel.unsubscribe();
        } catch {}
      }
    };
  }, [selectedDeviceCode, processTelemetryPoint]);

  const { sendMqttPing } = useTemboxRealtime(selectedDeviceCode, {
    onTelemetry: processTelemetryPoint,
    onStatusChange: (online, rssi) => {
      setSystemConnected(online);
      setConnectionStatusText(online ? 'Terkoneksi' : 'Terputus');
      if (typeof rssi === 'number') setSignalRssi(rssi);
    },
    onLatencyUpdate: (rttMs) => {
      setPingMs(rttMs);
    },
    onReconnect: () => {
      refreshTelemetry();
    },
  });

  // Test Ping function measuring true MQTT pong RTT or server latency fallback
  const testPing = useCallback(async (): Promise<number> => {
    sendMqttPing();
    const start = performance.now();
    try {
      const res = await fetch('/api/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientTime: Date.now(), deviceCode: selectedDeviceCode }),
      });
      if (!res.ok) throw new Error('ping failed');
      const latency = Math.round(performance.now() - start);
      setPingMs((prev) => prev ?? latency);
      return latency;
    } catch {
      const fallback = Math.round(performance.now() - start);
      return fallback;
    }
  }, [sendMqttPing, selectedDeviceCode]);

  // Compute DS18B20 analytics & Thermal Decay ML Prediction from log buffer
  let minTempStr = '--';
  let maxTempStr = '--';
  let deltaPerHourStr = '--';
  let iceRemainingStr = '--';
  let conditionText = 'Menunggu Data';
  let tempStatusText = 'Menunggu Data';
  let freshnessScoreVal: number | null = null;
  let freshnessGradeVal = 'Menunggu Data';
  let anomalyTypeVal: AnomalyType = 'OPTIMAL';
  let anomalyLabelVal = 'Menunggu Data';
  let anomalyCountVal = 0;
  let recommendationVal = 'Menunggu pembacaan sensor aktif.';
  let ambientTempVal: number | null = null;
  let tempDiffVal: number | null = null;

  if (telemetryLogs.length > 0 && currentTempNum !== null) {
    const temps = telemetryLogs.map((l) => Number(l.temperature_c)).filter((n) => !isNaN(n));
    if (temps.length > 0) {
      const min = Math.min(...temps);
      const max = Math.max(...temps);
      minTempStr = `${min > 0 ? '+' : ''}${min.toFixed(1)}°`;
      maxTempStr = `${max > 0 ? '+' : ''}${max.toFixed(1)}°`;
    }

    // Run Machine Learning & Thermal Decay Engine
    const prediction = runColdChainML(telemetryLogs);
    deltaPerHourStr = prediction.decayRateFormatted;
    iceRemainingStr = prediction.timeToThresholdFormatted;
    conditionText = prediction.iceCondition;
    freshnessScoreVal = prediction.freshnessScore;
    freshnessGradeVal = prediction.freshnessGrade;
    anomalyTypeVal = prediction.anomalyType;
    anomalyLabelVal = prediction.anomalyLabel;
    anomalyCountVal = prediction.anomalyCount;
    recommendationVal = prediction.recommendation;
    ambientTempVal = prediction.ambientTemp;
    tempDiffVal = prediction.tempDiffAmbient;

    if (currentTempNum > 4.0) {
      tempStatusText = 'Bahaya';
    } else if (currentTempNum > 2.0) {
      tempStatusText = 'Waspada';
    } else {
      tempStatusText = 'Aman';
    }
  }

  const currentTempFormatted = currentTempNum !== null
    ? `${currentTempNum > 0 ? '+' : ''}${currentTempNum.toFixed(1)} °C`
    : '-- °C';

  return {
    currentTemp: currentTempFormatted,
    currentTempNum,
    tempStatus: tempStatusText,
    iceCondition: conditionText,
    minTemp: minTempStr,
    maxTemp: maxTempStr,
    tempDeltaPerHour: deltaPerHourStr,
    iceRemainingHours: iceRemainingStr,
    systemStatus: connectionStatusText,
    systemConnected,
    pingMs,
    signalRssi,
    lastUpdate,
    lastUpdateDate,
    sdStatus,
    rtcStatus,
    devicesList,
    selectedDeviceCode,
    setSelectedDeviceCode,
    telemetryLogs,
    testPing,
    refreshTelemetry,
    freshnessScore: freshnessScoreVal,
    freshnessGrade: freshnessGradeVal,
    anomalyType: anomalyTypeVal,
    anomalyLabel: anomalyLabelVal,
    anomalyCount: anomalyCountVal,
    recommendation: recommendationVal,
    ambientTemp: ambientTempVal,
    tempDiffAmbient: tempDiffVal,
  };
}
