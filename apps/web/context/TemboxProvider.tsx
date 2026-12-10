'use client';

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react';
import mqtt, { type MqttClient } from 'mqtt';
import { getSupabaseClient } from '../modules/supabase/supabaseClient';
import { pushLiveNotification, type TemboxDevice } from '../lib/services/dashboardService';

export interface TelemetryLogItem {
  id?: number | string;
  msg_id?: string | null;
  temperature_c: number;
  humidity_pct?: number | null;
  battery_voltage?: number | null;
  battery_pct?: number | null;
  battery_status?: string | null;
  signal_rssi?: number | null;
  ping_ms?: number | null;
  sd_status?: string | null;
  offline_queue_count?: number | null;
  recorded_at: string;
}

export interface TemboxTelemetrySnapshot {
  temperatureC: number | null;
  batteryVoltage: number | null;
  batteryPercent: number | null;
  batteryStatus: string | null;
  signalRssi: number | null;
  pingMs: number | null;
  sdStatus: string | null;
  offlineQueueCount: number;
  recordedAt: string | null;
}

export interface TemboxGlobalSettings {
  warnThreshold: number;
  critThreshold: number;
  buzzerEnabled: boolean;
  thermalAlertEnabled: boolean;
  autoCloudSyncEnabled: boolean;
}

interface TemboxContextValue {
  devices: TemboxDevice[];
  setDevices: React.Dispatch<React.SetStateAction<TemboxDevice[]>>;
  selectedDeviceCode: string | null;
  setSelectedDeviceCode: React.Dispatch<React.SetStateAction<string | null>>;
  isOnline: boolean;
  lastSeenAt: number | null;
  mqttConnected: boolean;
  telemetry: TemboxTelemetrySnapshot;
  telemetryLogs: TelemetryLogItem[];
  settings: TemboxGlobalSettings;
  sendMqttPing: () => Promise<number>;
  sendMqttCommand: (
    action: string,
    config?: Record<string, unknown>,
    targetDeviceCode?: string
  ) => boolean;
  refreshDevices: () => Promise<void>;
  refreshTelemetry: () => Promise<void>;
  updateGlobalSettings: (patch: Partial<TemboxGlobalSettings>) => void;
  updateDeviceInStore: (deviceIdOrSerial: string, patch: Partial<TemboxDevice>) => void;
}

const DEFAULT_MQTT_WS_URL = 'wss://broker.emqx.io:8084/mqtt';
const OFFLINE_THRESHOLD_MS = 25000; // 25 detik tanpa data baru -> Terputus
const LWT_IGNORE_WINDOW_MS = 15000; // Abaikan retained offline jika <15 detik ada data masuk

const TemboxContext = createContext<TemboxContextValue | null>(null);

export const TemboxProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [devices, setDevices] = useState<TemboxDevice[]>([]);
  const [selectedDeviceCode, setSelectedDeviceCode] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(false);
  const [lastSeenAt, setLastSeenAt] = useState<number | null>(null);
  const [mqttConnected, setMqttConnected] = useState<boolean>(false);
  const [telemetryLogs, setTelemetryLogs] = useState<TelemetryLogItem[]>([]);
  const [telemetry, setTelemetry] = useState<TemboxTelemetrySnapshot>({
    temperatureC: null,
    batteryVoltage: null,
    batteryPercent: null,
    batteryStatus: null,
    signalRssi: null,
    pingMs: null,
    sdStatus: null,
    offlineQueueCount: 0,
    recordedAt: null,
  });
  const [settings, setSettings] = useState<TemboxGlobalSettings>({
    warnThreshold: 2.0,
    critThreshold: 4.0,
    buzzerEnabled: true,
    thermalAlertEnabled: true,
    autoCloudSyncEnabled: true,
  });

  // Refs for anti-flapping without recreating timers
  const lastSeenAtRef = useRef<number | null>(null);
  const selectedDeviceRef = useRef<string | null>(null);
  selectedDeviceRef.current = selectedDeviceCode;
  const devicesRef = useRef<TemboxDevice[]>([]);
  devicesRef.current = devices;
  const settingsRef = useRef<TemboxGlobalSettings>(settings);
  settingsRef.current = settings;
  const lastThermalTierRef = useRef<'AMAN' | 'WASPADA' | 'BAHAYA' | null>(null);

  const clientRef = useRef<MqttClient | null>(null);
  const pendingPingsRef = useRef<Map<string, number>>(new Map());
  const tabClientSuffixRef = useRef<string>(Math.random().toString(16).slice(2, 8));

  const markPacketReceived = useCallback((packetTimeMs?: number) => {
    const now = Date.now();
    // Only consider fresh if packet is recent (within 25s) or live arrival
    if (!packetTimeMs || now - packetTimeMs <= OFFLINE_THRESHOLD_MS) {
      lastSeenAtRef.current = now;
      setLastSeenAt(now);
      setIsOnline(true);
    }
  }, []);

  const ingestTelemetryPoint = useCallback(
    (point: {
      id?: number | string;
      msg_id?: string | null;
      temperature_c: number;
      battery_voltage?: number | null;
      battery_pct?: number | null;
      battery_status?: string | null;
      signal_rssi?: number | null;
      ping_ms?: number | null;
      sd_status?: string | null;
      offline_queue_count?: number | null;
      recorded_at?: string;
      device_timestamp?: string;
      created_at?: string;
      isLive?: boolean;
    }) => {
      const temp = Number(point.temperature_c);
      if (isNaN(temp)) return;

      const recIso = point.recorded_at || new Date().toISOString();
      const recMs = new Date(recIso).getTime();
      const prevSeenMs = lastSeenAtRef.current || 0;
      const isStaleHistory =
        !point.isLive && !isNaN(recMs) && prevSeenMs > 0 && recMs < prevSeenMs;

      if (point.isLive) {
        markPacketReceived();
      } else if (!isStaleHistory && !isNaN(recMs) && Date.now() - recMs <= OFFLINE_THRESHOLD_MS) {
        lastSeenAtRef.current = Math.max(prevSeenMs, recMs);
        setLastSeenAt(lastSeenAtRef.current);
        setIsOnline(true);
      }

      if (!isStaleHistory) {
        setTelemetry((prev) => ({
          temperatureC: temp,
          batteryVoltage:
            point.battery_voltage !== undefined && point.battery_voltage !== null
              ? Number(point.battery_voltage)
              : prev.batteryVoltage,
          batteryPercent:
            point.battery_pct !== undefined && point.battery_pct !== null
              ? Number(point.battery_pct)
              : prev.batteryPercent,
          batteryStatus: point.battery_status ?? prev.batteryStatus,
          signalRssi:
            point.signal_rssi !== undefined && point.signal_rssi !== null
              ? Number(point.signal_rssi)
              : prev.signalRssi,
          pingMs:
            point.ping_ms !== undefined && point.ping_ms !== null
              ? Number(point.ping_ms)
              : prev.pingMs,
          sdStatus: point.sd_status ?? prev.sdStatus,
          offlineQueueCount:
            typeof point.offline_queue_count === 'number'
              ? point.offline_queue_count
              : prev.offlineQueueCount,
          recordedAt: recIso,
        }));
      }

      setTelemetryLogs((prev) => {
        const exists = prev.some((p) => {
          if (point.msg_id && p.msg_id) return p.msg_id === point.msg_id;
          return p.recorded_at === recIso;
        });
        if (exists) return prev;

        const merged: TelemetryLogItem[] = [
          {
            id: point.id,
            msg_id: point.msg_id ?? null,
            temperature_c: temp,
            battery_voltage: point.battery_voltage ?? null,
            battery_pct: point.battery_pct ?? null,
            battery_status: point.battery_status ?? null,
            signal_rssi: point.signal_rssi ?? null,
            ping_ms: point.ping_ms ?? null,
            sd_status: point.sd_status ?? 'OK',
            offline_queue_count: point.offline_queue_count ?? 0,
            recorded_at: recIso,
          },
          ...prev,
        ];
        merged.sort((a, b) => new Date(b.recorded_at).getTime() - new Date(a.recorded_at).getTime());
        return merged.slice(0, 60);
      });

      const activeCode = selectedDeviceRef.current;
      if (point.isLive && temp > -15 && temp < 85 && activeCode) {
        const { warnThreshold, critThreshold } = settingsRef.current;
        const nextTier: 'AMAN' | 'WASPADA' | 'BAHAYA' =
          temp > critThreshold ? 'BAHAYA' : temp > warnThreshold ? 'WASPADA' : 'AMAN';
        const prevTier = lastThermalTierRef.current;
        if (prevTier !== nextTier && (prevTier !== null || nextTier !== 'AMAN')) {
          lastThermalTierRef.current = nextTier;
          const nowDate = new Date();
          const timeStr =
            nowDate.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false }) + ' WIB';
          const title =
            nextTier === 'BAHAYA'
              ? 'Peringatan Bahaya: Suhu Palka Melewati Batas Kritis'
              : nextTier === 'WASPADA'
                ? 'Peringatan Waspada: Suhu Palka Mendekati Batas'
                : 'Status Aman: Suhu Palka Kembali Terjaga';
          const message =
            nextTier === 'BAHAYA'
              ? `Suhu pada ${activeCode} mencapai ${temp.toFixed(1)}°C (melewati batas kritis ${critThreshold.toFixed(1)}°C). Segera periksa kondisi es palka.`
              : nextTier === 'WASPADA'
                ? `Suhu pada ${activeCode} naik ke ${temp.toFixed(1)}°C (melewati batas waspada ${warnThreshold.toFixed(1)}°C).`
                : `Suhu pada ${activeCode} kembali normal di ${temp.toFixed(1)}°C (<= ${warnThreshold.toFixed(1)}°C).`;
          pushLiveNotification({
            id: `live-${nextTier}-${Date.now()}`,
            title,
            message,
            time: timeStr,
            severity: nextTier === 'BAHAYA' ? 'critical' : nextTier === 'WASPADA' ? 'warning' : 'success',
            category: nextTier === 'AMAN' ? 'info' : 'warning',
            unread: true,
            deviceId: activeCode,
            deviceName: activeCode,
            triggerValue: `${temp.toFixed(1)}°C`,
            actionType: nextTier === 'BAHAYA' ? 'mute_buzzer' : 'view_diagnostics',
            channelSent: 'Live MQTT',
            createdAt: nowDate.toISOString(),
          });
        } else if (prevTier === null) {
          lastThermalTierRef.current = nextTier;
        }
      }

      if (activeCode && (point.isLive || (!isNaN(recMs) && Date.now() - recMs <= OFFLINE_THRESHOLD_MS))) {
        setDevices((prev) =>
          prev.map((d) =>
            d.serialNumber === activeCode || d.id === activeCode
              ? {
                  ...d,
                  status: 'online',
                  lastTemperatureC: temp,
                  lastPingMs:
                    point.ping_ms !== undefined && point.ping_ms !== null
                      ? Number(point.ping_ms)
                      : d.lastPingMs,
                  lastSeenAt: recIso,
                  lastSyncAt: new Date(recIso).toLocaleString('id-ID'),
                }
              : d
          )
        );
      }
    },
    [markPacketReceived]
  );

  const refreshDevices = useCallback(async () => {
    try {
      const res = await fetch('/api/iot/devices', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!Array.isArray(data.devices)) return;

      const mapped: TemboxDevice[] = data.devices.map((d: Record<string, unknown>) => ({
        id: String(d.id || d.serialNumber || d.device_code || ''),
        name: String(d.name || d.device_name || 'Perangkat TEMBOX'),
        serialNumber: String(d.serialNumber || d.serial_number || d.device_code || ''),
        ipOrSerial: String(d.serialNumber || d.device_code || ''),
        placement: (d.placement as TemboxDevice['placement']) || 'Palka Utama',
        status: d.status === 'online' ? 'online' : 'offline',
        firmwareEsp32: String(d.firmwareEsp32 || 'v2.4.1'),
        firmwareDs18b20: String(d.firmwareDs18b20 || 'v1.2.0'),
        microSdIntervalSec: Number(d.sdIntervalSec ?? 15),
        telemetryIntervalSec: Number(d.telemetryIntervalSec ?? 30),
        tempOffset: Number(d.tempOffset ?? 0),
        warnThreshold: Number(d.warnThreshold ?? 2.0),
        critThreshold: Number(d.critThreshold ?? 4.0),
        buzzerEnabled: Boolean(d.buzzerEnabled ?? true),
        mqttTopicTelemetry: String(d.mqttTopicTelemetry || ''),
        mqttTopicCmd: String(d.mqttTopicCmd || ''),
        lastTemperatureC:
          d.lastTemperatureC !== null && d.lastTemperatureC !== undefined
            ? Number(d.lastTemperatureC)
            : null,
        lastPingMs:
          d.lastPingMs !== null && d.lastPingMs !== undefined ? Number(d.lastPingMs) : null,
        lastSyncAt: String(d.lastSyncAt || 'Belum pernah terhubung'),
        lastSeenAt: typeof d.lastSeenAt === 'string' ? d.lastSeenAt : null,
        isPaired: Boolean(d.isPaired),
      }));

      setDevices(mapped);
      if (mapped.length > 0) {
        const activeOrFirst = mapped.find((d) => d.status === 'online') || mapped[0];
        setSelectedDeviceCode((prev) => {
          if (prev && mapped.some((d) => d.serialNumber === prev)) return prev;
          return activeOrFirst.serialNumber;
        });
        if (activeOrFirst.lastSeenAt) {
          const seenMs = new Date(activeOrFirst.lastSeenAt).getTime();
          if (!isNaN(seenMs) && Date.now() - seenMs <= OFFLINE_THRESHOLD_MS) {
            lastSeenAtRef.current = seenMs;
            setLastSeenAt(seenMs);
            setIsOnline(true);
          }
        }
        setSettings((prev) => ({
          ...prev,
          warnThreshold: activeOrFirst.warnThreshold,
          critThreshold: activeOrFirst.critThreshold,
          buzzerEnabled: activeOrFirst.buzzerEnabled,
        }));
      } else {
        setSelectedDeviceCode(null);
        setIsOnline(false);
      }
    } catch {
      // Ignore unauthenticated/transient errors on public pages
    }
  }, []);

  const refreshTelemetry = useCallback(async () => {
    const activeCode = selectedDeviceRef.current;
    if (!activeCode) return;
    try {
      const res = await fetch(
        `/api/telemetry?device_code=${encodeURIComponent(activeCode)}&limit=30`,
        { cache: 'no-store' }
      );
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.logs) && data.logs.length > 0) {
        setTelemetryLogs((prev) => {
          const mergedMap = new Map<string, TelemetryLogItem>();
          for (const item of data.logs as TelemetryLogItem[]) {
            const key = item.msg_id || item.recorded_at;
            if (key) mergedMap.set(key, item);
          }
          for (const item of prev) {
            const key = item.msg_id || item.recorded_at;
            if (key && !mergedMap.has(key)) mergedMap.set(key, item);
          }
          return Array.from(mergedMap.values())
            .sort((a, b) => new Date(b.recorded_at).getTime() - new Date(a.recorded_at).getTime())
            .slice(0, 60);
        });
        const latest = data.logs[0];
        ingestTelemetryPoint({ ...latest, isLive: false });
      }
    } catch {
      // Ignore transient network errors
    }
  }, [ingestTelemetryPoint]);

  // Initial load & re-sync on login/device events
  useEffect(() => {
    refreshDevices();
    const handleSync = () => {
      refreshDevices();
    };
    window.addEventListener('tembox:auth-changed', handleSync);
    window.addEventListener('tembox:session_updated', handleSync);
    window.addEventListener('tembox:devices-updated', handleSync);
    window.addEventListener('tembox:device-added', handleSync);
    window.addEventListener('tembox:device-deleted', handleSync);
    return () => {
      window.removeEventListener('tembox:auth-changed', handleSync);
      window.removeEventListener('tembox:session_updated', handleSync);
      window.removeEventListener('tembox:devices-updated', handleSync);
      window.removeEventListener('tembox:device-added', handleSync);
      window.removeEventListener('tembox:device-deleted', handleSync);
    };
  }, [refreshDevices]);

  // Load telemetry when selectedDeviceCode changes
  useEffect(() => {
    if (selectedDeviceCode) {
      refreshTelemetry();
    }
  }, [selectedDeviceCode, refreshTelemetry]);

  // SINGLE MQTT over WebSocket connection + Supabase Realtime for the whole app
  const connectMqtt = useCallback(() => {
    if (typeof window === 'undefined' || !selectedDeviceCode) return;

    const wsUrl = process.env.NEXT_PUBLIC_MQTT_WS_URL?.trim() || DEFAULT_MQTT_WS_URL;

    if (clientRef.current) {
      try {
        clientRef.current.end(true);
      } catch {}
      clientRef.current = null;
    }

    const clientId = `tembox-web-${selectedDeviceCode}-${tabClientSuffixRef.current}`;
    const client = mqtt.connect(wsUrl, {
      clean: true,
      reconnectPeriod: 3500,
      connectTimeout: 10000,
      username: process.env.NEXT_PUBLIC_MQTT_USERNAME || undefined,
      password: process.env.NEXT_PUBLIC_MQTT_PASSWORD || undefined,
      clientId,
    });

    clientRef.current = client;

    const prefix = `icetempbox/v1/${selectedDeviceCode}`;
    const telemetryTopic = `${prefix}/telemetry`;
    const syncTopic = `${prefix}/sync`;
    const statusTopic = `${prefix}/status`;
    const pongTopic = `${prefix}/pong`;

    client.on('connect', () => {
      setMqttConnected(true);
      client.subscribe([telemetryTopic, syncTopic, statusTopic, pongTopic], { qos: 0 });
    });

    client.on('close', () => setMqttConnected(false));
    client.on('offline', () => setMqttConnected(false));

    client.on('message', (topic, messageBuffer) => {
      try {
        const payload = JSON.parse(messageBuffer.toString('utf8')) as Record<string, unknown>;

        if (topic === statusTopic) {
          const online = Boolean(payload.online);
          const rssi = typeof payload.rssi === 'number' ? payload.rssi : null;
          if (online) {
            markPacketReceived();
            if (rssi !== null) {
              setTelemetry((prev) => ({ ...prev, signalRssi: rssi }));
            }
          } else {
            // Anti-flapping hysteresis: ignore stale retained online=false if fresh data arrived <15s ago
            const sinceLast = lastSeenAtRef.current ? Date.now() - lastSeenAtRef.current : Infinity;
            if (sinceLast >= LWT_IGNORE_WINDOW_MS) {
              setIsOnline(false);
              setDevices((prev) =>
                prev.map((d) =>
                  d.serialNumber === selectedDeviceCode ? { ...d, status: 'offline' } : d
                )
              );
            }
          }
          return;
        }

        if (topic === pongTopic) {
          const reqId = typeof payload.req_id === 'string' ? payload.req_id : '';
          const sentAt = pendingPingsRef.current.get(reqId);
          if (sentAt !== undefined) {
            pendingPingsRef.current.delete(reqId);
            const rtt = Math.max(1, Math.round(performance.now() - sentAt));
            setTelemetry((prev) => ({ ...prev, pingMs: rtt }));
            setDevices((prev) =>
              prev.map((d) =>
                d.serialNumber === selectedDeviceCode ? { ...d, lastPingMs: rtt } : d
              )
            );
          }
          markPacketReceived();
          return;
        }

        if (topic === telemetryTopic || topic === syncTopic) {
          const temp = Number(payload.temperature_c ?? payload.temperature);
          if (isNaN(temp)) return;

          ingestTelemetryPoint({
            msg_id: typeof payload.msg_id === 'string' ? payload.msg_id : null,
            temperature_c: temp,
            battery_voltage:
              payload.battery_voltage !== undefined ? Number(payload.battery_voltage) : null,
            battery_pct: payload.battery_pct !== undefined ? Number(payload.battery_pct) : null,
            battery_status: typeof payload.battery_status === 'string' ? payload.battery_status : null,
            signal_rssi: typeof payload.signal_rssi === 'number' ? payload.signal_rssi : null,
            ping_ms: typeof payload.ping_ms === 'number' ? payload.ping_ms : null,
            sd_status: typeof payload.sd_status === 'string' ? payload.sd_status : 'OK',
            offline_queue_count:
              typeof payload.offline_queue_count === 'number' ? payload.offline_queue_count : 0,
            recorded_at:
              typeof payload.recorded_at === 'string'
                ? payload.recorded_at
                : typeof payload.timestamp === 'string'
                  ? payload.timestamp
                  : new Date().toISOString(),
            isLive: topic === telemetryTopic,
          });
        }
      } catch {
        // Ignore malformed JSON
      }
    });
  }, [selectedDeviceCode, ingestTelemetryPoint, markPacketReceived]);

  useEffect(() => {
    if (!selectedDeviceCode) {
      setMqttConnected(false);
      setIsOnline(false);
      return;
    }

    connectMqtt();

    let supabaseChannel: ReturnType<ReturnType<typeof getSupabaseClient>['channel']> | null = null;
    try {
      const supabase = getSupabaseClient();
      supabaseChannel = supabase
        .channel(`tembox_global_${selectedDeviceCode}`)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'telemetry_logs' },
          (payload) => {
            const row = payload.new as Record<string, unknown>;
            if (!row || typeof row.temperature_c !== 'number') return;
            const activeCode = selectedDeviceRef.current;
            const matchedDev = devicesRef.current.find(
              (d) => d.serialNumber === activeCode || d.id === activeCode
            );
            if (
              matchedDev &&
              row.device_id &&
              String(row.device_id) !== matchedDev.id &&
              String(row.device_id) !== matchedDev.serialNumber
            ) {
              return;
            }
            ingestTelemetryPoint({
              id: row.id as number | string | undefined,
              msg_id: typeof row.msg_id === 'string' ? row.msg_id : null,
              temperature_c: Number(row.temperature_c),
              battery_pct: typeof row.battery_pct === 'number' ? row.battery_pct : null,
              signal_rssi: typeof row.signal_rssi === 'number' ? row.signal_rssi : null,
              ping_ms: typeof row.ping_ms === 'number' ? row.ping_ms : null,
              sd_status: typeof row.sd_status === 'string' ? row.sd_status : 'OK',
              offline_queue_count:
                typeof row.offline_queue_count === 'number' ? row.offline_queue_count : 0,
              recorded_at:
                typeof row.recorded_at === 'string' ? row.recorded_at : new Date().toISOString(),
              isLive: true,
            });
          }
        )
        .subscribe();
    } catch {}

    return () => {
      if (clientRef.current) {
        try {
          clientRef.current.end(true);
        } catch {}
        clientRef.current = null;
      }
      if (supabaseChannel) {
        try {
          supabaseChannel.unsubscribe();
        } catch {}
      }
    };
  }, [selectedDeviceCode, connectMqtt, ingestTelemetryPoint]);

  // Single 2-second anti-flapping watchdog (uses ref, never recreated on state changes)
  useEffect(() => {
    const timer = setInterval(() => {
      const last = lastSeenAtRef.current;
      const activeCode = selectedDeviceRef.current;
      if (!activeCode || !last) return;

      if (Date.now() - last > OFFLINE_THRESHOLD_MS) {
        setIsOnline(false);
        setDevices((prev) =>
          prev.map((d) => (d.serialNumber === activeCode ? { ...d, status: 'offline' } : d))
        );
      }
    }, 2000);
    return () => clearInterval(timer);
  }, []);

  // Background 5s fallback polling + visibility/online reconnect
  useEffect(() => {
    if (!selectedDeviceCode) return;
    const poll = setInterval(() => {
      refreshTelemetry();
    }, 5000);

    const handleWake = () => {
      if (document.visibilityState === 'visible') {
        if (clientRef.current && !clientRef.current.connected) {
          try {
            clientRef.current.reconnect();
          } catch {
            connectMqtt();
          }
        }
        refreshTelemetry();
        refreshDevices();
      }
    };

    document.addEventListener('visibilitychange', handleWake);
    window.addEventListener('online', handleWake);
    return () => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', handleWake);
      window.removeEventListener('online', handleWake);
    };
  }, [selectedDeviceCode, connectMqtt, refreshTelemetry, refreshDevices]);

  const sendMqttPing = useCallback(async (): Promise<number> => {
    const activeCode = selectedDeviceRef.current;
    const client = clientRef.current;
    if (client && client.connected && activeCode) {
      const reqId = `ping_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      pendingPingsRef.current.set(reqId, performance.now());
      client.publish(`icetempbox/v1/${activeCode}/ping`, JSON.stringify({ req_id: reqId }), {
        qos: 0,
      });
    }

    const start = performance.now();
    try {
      const res = await fetch('/api/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientTime: Date.now(), deviceCode: activeCode }),
      });
      if (res.ok) {
        const rtt = Math.round(performance.now() - start);
        setTelemetry((prev) => ({ ...prev, pingMs: prev.pingMs ?? rtt }));
        return rtt;
      }
    } catch {}
    return Math.round(performance.now() - start);
  }, []);

  const sendMqttCommand = useCallback(
    (action: string, config?: Record<string, unknown>, targetDeviceCode?: string): boolean => {
      const targetCode = targetDeviceCode || selectedDeviceRef.current;
      const client = clientRef.current;
      if (!client || !client.connected || !targetCode) return false;
      client.publish(
        `icetempbox/v1/${targetCode}/cmd`,
        JSON.stringify({ action, ...(config ? { config } : {}) }),
        { qos: 1 }
      );
      return true;
    },
    []
  );

  const updateGlobalSettings = useCallback((patch: Partial<TemboxGlobalSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const updateDeviceInStore = useCallback(
    (deviceIdOrSerial: string, patch: Partial<TemboxDevice>) => {
      setDevices((prev) =>
        prev.map((d) =>
          d.id === deviceIdOrSerial || d.serialNumber === deviceIdOrSerial ? { ...d, ...patch } : d
        )
      );
    },
    []
  );

  return (
    <TemboxContext.Provider
      value={{
        devices,
        setDevices,
        selectedDeviceCode,
        setSelectedDeviceCode,
        isOnline,
        lastSeenAt,
        mqttConnected,
        telemetry,
        telemetryLogs,
        settings,
        sendMqttPing,
        sendMqttCommand,
        refreshDevices,
        refreshTelemetry,
        updateGlobalSettings,
        updateDeviceInStore,
      }}
    >
      {children}
    </TemboxContext.Provider>
  );
};

export function useTemboxContext(): TemboxContextValue {
  const ctx = useContext(TemboxContext);
  if (!ctx) {
    throw new Error('useTemboxContext must be used inside <TemboxProvider>');
  }
  return ctx;
}
