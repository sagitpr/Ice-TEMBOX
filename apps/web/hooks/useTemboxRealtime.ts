'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import mqtt, { type MqttClient } from 'mqtt';
import { getSupabaseClient } from '../modules/supabase/supabaseClient';

export interface TemboxRealtimePayload {
  id?: number | string;
  msg_id?: string | null;
  device_id?: string;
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
  is_offline_sync?: boolean;
}

export interface UseTemboxRealtimeOptions {
  onTelemetry?: (point: TemboxRealtimePayload) => void;
  onStatusChange?: (online: boolean, rssi?: number | null) => void;
  onLatencyUpdate?: (latencyMs: number) => void;
  onReconnect?: () => void;
}

export interface UseTemboxRealtimeResult {
  mqttConnected: boolean;
  isOnline: boolean;
  latencyMs: number | null;
  lastHeartbeatMs: number | null;
  batteryVoltage: number | null;
  batteryPercent: number | null;
  batteryStatus: string | null;
  sendMqttPing: () => boolean;
  reconnectAll: () => void;
}

const WATCHDOG_TIMEOUT_MS = 25000; // 25 detik tanpa heartbeat -> Terputus
const DEFAULT_MQTT_WS_URL = 'wss://broker.emqx.io:8084/mqtt';

export function useTemboxRealtime(
  deviceId: string | null,
  options: UseTemboxRealtimeOptions = {}
): UseTemboxRealtimeResult {
  const { onTelemetry, onStatusChange, onLatencyUpdate, onReconnect } = options;

  const [mqttConnected, setMqttConnected] = useState(false);
  const [isOnline, setIsOnline] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [lastHeartbeatMs, setLastHeartbeatMs] = useState<number | null>(null);
  const [batteryVoltage, setBatteryVoltage] = useState<number | null>(null);
  const [batteryPercent, setBatteryPercent] = useState<number | null>(null);
  const [batteryStatus, setBatteryStatus] = useState<string | null>(null);

  const clientRef = useRef<MqttClient | null>(null);
  const lastHeartbeatRef = useRef<number | null>(null);
  const pendingPingsRef = useRef<Map<string, number>>(new Map());
  const callbacksRef = useRef({ onTelemetry, onStatusChange, onLatencyUpdate, onReconnect });
  callbacksRef.current = { onTelemetry, onStatusChange, onLatencyUpdate, onReconnect };

  const markHeartbeat = useCallback((online: boolean, rssi?: number | null) => {
    const now = Date.now();
    if (online) {
      lastHeartbeatRef.current = now;
      setLastHeartbeatMs(now);
    }
    setIsOnline(online);
    callbacksRef.current.onStatusChange?.(online, rssi);
  }, []);

  const connectMqtt = useCallback(() => {
    if (typeof window === 'undefined' || !deviceId) return;

    const wsUrl = process.env.NEXT_PUBLIC_MQTT_WS_URL?.trim() || DEFAULT_MQTT_WS_URL;

    if (clientRef.current) {
      try {
        clientRef.current.end(true);
      } catch {}
      clientRef.current = null;
    }

    const client = mqtt.connect(wsUrl, {
      clean: true,
      reconnectPeriod: 3000,
      connectTimeout: 10000,
      username: process.env.NEXT_PUBLIC_MQTT_USERNAME || undefined,
      password: process.env.NEXT_PUBLIC_MQTT_PASSWORD || undefined,
      clientId: `tembox_web_${deviceId}_${Math.random().toString(16).slice(2, 8)}`,
    });

    clientRef.current = client;

    const prefix = `icetempbox/v1/${deviceId}`;
    const telemetryTopic = `${prefix}/telemetry`;
    const syncTopic = `${prefix}/sync`;
    const statusTopic = `${prefix}/status`;
    const pongTopic = `${prefix}/pong`;

    client.on('connect', () => {
      setMqttConnected(true);
      client.subscribe([telemetryTopic, syncTopic, statusTopic, pongTopic], { qos: 0 });
    });

    client.on('close', () => {
      setMqttConnected(false);
    });

    client.on('offline', () => {
      setMqttConnected(false);
    });

    client.on('message', (topic, messageBuffer) => {
      try {
        const raw = messageBuffer.toString('utf8');
        const payload = JSON.parse(raw) as Record<string, unknown>;

        if (topic === statusTopic) {
          const online = Boolean(payload.online);
          const rssi = typeof payload.rssi === 'number' ? payload.rssi : null;
          markHeartbeat(online, rssi);
          return;
        }

        if (topic === pongTopic) {
          const reqId = typeof payload.req_id === 'string' ? payload.req_id : '';
          const sentAt = pendingPingsRef.current.get(reqId);
          if (sentAt !== undefined) {
            pendingPingsRef.current.delete(reqId);
            const rtt = Math.max(1, Math.round(performance.now() - sentAt));
            setLatencyMs(rtt);
            callbacksRef.current.onLatencyUpdate?.(rtt);
          }
          markHeartbeat(true);
          return;
        }

        if (topic === telemetryTopic || topic === syncTopic) {
          const temp = Number(payload.temperature_c ?? payload.temperature);
          if (isNaN(temp)) return;

          const batV =
            payload.battery_voltage !== undefined && payload.battery_voltage !== null
              ? Number(payload.battery_voltage)
              : null;
          const batP =
            payload.battery_pct !== undefined && payload.battery_pct !== null
              ? Number(payload.battery_pct)
              : null;
          const batSt = typeof payload.battery_status === 'string' ? payload.battery_status : null;

          if (batV !== null && !isNaN(batV)) setBatteryVoltage(batV);
          if (batP !== null && !isNaN(batP)) setBatteryPercent(batP);
          if (batSt) setBatteryStatus(batSt);

          const recordedAt =
            typeof payload.recorded_at === 'string'
              ? payload.recorded_at
              : typeof payload.timestamp === 'string'
                ? payload.timestamp
                : new Date().toISOString();

          const point: TemboxRealtimePayload = {
            msg_id: typeof payload.msg_id === 'string' ? payload.msg_id : null,
            device_id: deviceId,
            temperature_c: temp,
            battery_voltage: batV,
            battery_pct: batP,
            battery_status: batSt,
            signal_rssi: typeof payload.signal_rssi === 'number' ? payload.signal_rssi : null,
            ping_ms: typeof payload.ping_ms === 'number' ? payload.ping_ms : null,
            sd_status: typeof payload.sd_status === 'string' ? payload.sd_status : 'OK',
            offline_queue_count:
              typeof payload.offline_queue_count === 'number' ? payload.offline_queue_count : null,
            recorded_at: recordedAt,
            device_timestamp: typeof payload.device_timestamp === 'string' ? payload.device_timestamp : recordedAt,
            is_offline_sync: Boolean(payload.is_offline_sync) || topic === syncTopic,
          };

          markHeartbeat(true, point.signal_rssi);
          callbacksRef.current.onTelemetry?.(point);
        }
      } catch {
        // Ignore malformed MQTT JSON payload
      }
    });
  }, [deviceId, markHeartbeat]);

  const sendMqttPing = useCallback((): boolean => {
    const client = clientRef.current;
    if (!client || !client.connected || !deviceId) return false;
    const reqId = `ping_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    pendingPingsRef.current.set(reqId, performance.now());
    client.publish(`icetempbox/v1/${deviceId}/ping`, JSON.stringify({ req_id: reqId }), { qos: 0 });
    return true;
  }, [deviceId]);

  const reconnectAll = useCallback(() => {
    if (clientRef.current) {
      if (!clientRef.current.connected) {
        try {
          clientRef.current.reconnect();
        } catch {
          connectMqtt();
        }
      }
    } else {
      connectMqtt();
    }
    callbacksRef.current.onReconnect?.();
  }, [connectMqtt]);

  // Connect MQTT over WebSocket & Supabase Realtime
  useEffect(() => {
    if (!deviceId) {
      setMqttConnected(false);
      setIsOnline(false);
      return;
    }

    connectMqtt();

    let supabaseChannel: ReturnType<ReturnType<typeof getSupabaseClient>['channel']> | null = null;
    try {
      const supabase = getSupabaseClient();
      supabaseChannel = supabase
        .channel(`tembox_rt_${deviceId}`)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'telemetry_logs' },
          (payload) => {
            const row = payload.new as Record<string, unknown>;
            if (!row || typeof row.temperature_c !== 'number') return;
            markHeartbeat(true, typeof row.signal_rssi === 'number' ? row.signal_rssi : null);
            callbacksRef.current.onTelemetry?.({
              id: row.id as number | string | undefined,
              msg_id: typeof row.msg_id === 'string' ? row.msg_id : null,
              temperature_c: Number(row.temperature_c),
              battery_pct: typeof row.battery_pct === 'number' ? row.battery_pct : null,
              signal_rssi: typeof row.signal_rssi === 'number' ? row.signal_rssi : null,
              ping_ms: typeof row.ping_ms === 'number' ? row.ping_ms : null,
              sd_status: typeof row.sd_status === 'string' ? row.sd_status : 'OK',
              recorded_at: typeof row.recorded_at === 'string' ? row.recorded_at : new Date().toISOString(),
              device_timestamp: typeof row.device_timestamp === 'string' ? row.device_timestamp : undefined,
              created_at: typeof row.created_at === 'string' ? row.created_at : undefined,
            });
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'devices' },
          (payload) => {
            const dev = payload.new as Record<string, unknown>;
            if (!dev) return;
            if (dev.device_code && dev.device_code !== deviceId && dev.serial_number !== deviceId) return;
            if (dev.status === 'offline') {
              markHeartbeat(false);
            } else if (dev.status === 'online') {
              markHeartbeat(true);
            }
          }
        )
        .subscribe();
    } catch {
      // Supabase client not configured
    }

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
  }, [deviceId, connectMqtt, markHeartbeat]);

  // 20-second frontend watchdog timer
  useEffect(() => {
    const timer = setInterval(() => {
      if (!deviceId || !lastHeartbeatRef.current) return;
      if (Date.now() - lastHeartbeatRef.current > WATCHDOG_TIMEOUT_MS) {
        setIsOnline(false);
        callbacksRef.current.onStatusChange?.(false);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [deviceId]);

  // Auto-reconnect on mobile tab wake-up & browser network online
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        reconnectAll();
      }
    };
    const handleOnline = () => {
      reconnectAll();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, [reconnectAll]);

  return {
    mqttConnected,
    isOnline,
    latencyMs,
    lastHeartbeatMs,
    batteryVoltage,
    batteryPercent,
    batteryStatus,
    sendMqttPing,
    reconnectAll,
  };
}

export default useTemboxRealtime;
