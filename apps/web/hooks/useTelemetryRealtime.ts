'use client';

import { useEffect } from 'react';
import {
  isValidReading,
  runColdChainML,
  type AnomalyType,
} from '../modules/analytics/coldChainML.service';
import { useTemboxContext, type TelemetryLogItem } from '../context/TemboxProvider';

export type { TelemetryLogItem };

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
  const {
    devices,
    selectedDeviceCode,
    setSelectedDeviceCode,
    isOnline,
    telemetry,
    telemetryLogs,
    settings,
    sendMqttPing,
    refreshDevices,
    refreshTelemetry,
  } = useTemboxContext();

  useEffect(() => {
    if (devices.length === 0) {
      refreshDevices();
    }
  }, [devices.length, refreshDevices]);

  useEffect(() => {
    if (initialDeviceCode && !selectedDeviceCode) {
      setSelectedDeviceCode(initialDeviceCode);
    }
  }, [initialDeviceCode, selectedDeviceCode, setSelectedDeviceCode]);

  const devicesList = devices
    .map((d) => ({
      code: d.serialNumber || d.ipOrSerial || '',
      name: d.name || d.serialNumber || 'Perangkat TEMBOX',
    }))
    .filter((d) => Boolean(d.code));

  const currentTempNum = telemetry.temperatureC;
  const pingMs = telemetry.pingMs;
  const signalRssi = telemetry.signalRssi;

  let connectionStatusText = 'Menunggu Data';
  if (!selectedDeviceCode) {
    connectionStatusText = 'Belum Ada Perangkat';
  } else if (isOnline) {
    connectionStatusText = 'Terkoneksi';
  } else if (telemetry.recordedAt) {
    connectionStatusText = 'Terputus';
  }

  let lastUpdateStr = '--';
  let lastUpdateDateStr = '';
  let rtcStatusStr = '--';
  if (telemetry.recordedAt) {
    const recDate = new Date(telemetry.recordedAt);
    if (!isNaN(recDate.getTime())) {
      const hours = String(recDate.getHours()).padStart(2, '0');
      const minutes = String(recDate.getMinutes()).padStart(2, '0');
      const seconds = String(recDate.getSeconds()).padStart(2, '0');
      lastUpdateStr = `${hours}.${minutes}.${seconds} WIB`;
      lastUpdateDateStr =
        'Hari ini, ' +
        recDate.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
      rtcStatusStr = recDate.getFullYear() >= 2025 ? 'RTC DS1302 Aktif' : 'Waktu NTP Aktif';
    }
  }

  let sdStatusStr = '--';
  if (telemetry.sdStatus === 'OK' || telemetry.sdStatus === 'OK_SYNCED') {
    sdStatusStr = 'MicroSD & RTC Aktif';
  } else if (
    telemetry.sdStatus === 'NO_SD' ||
    telemetry.sdStatus === 'ERR' ||
    telemetry.sdStatus === 'SD:ERR'
  ) {
    sdStatusStr = 'RTC Aktif • Tanpa MicroSD';
  } else if (telemetry.sdStatus) {
    sdStatusStr = telemetry.sdStatus;
  }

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

  if (currentTempNum !== null && currentTempNum <= -100) {
    tempStatusText = 'Sensor Terputus / Error';
    conditionText = 'Sensor Error';
  } else if (telemetryLogs.length > 0 && currentTempNum !== null) {
    // Filter out implausible / glitch readings (< -15°C or >= 85°C) when computing Min/Max
    const validTemps = telemetryLogs
      .map((l) => Number(l.temperature_c))
      .filter((n) => isValidReading(n));
    if (validTemps.length > 0) {
      const min = Math.min(...validTemps);
      const max = Math.max(...validTemps);
      minTempStr = `${min > 0 ? '+' : ''}${min.toFixed(1)}°`;
      maxTempStr = `${max > 0 ? '+' : ''}${max.toFixed(1)}°`;
    }

    const prediction = runColdChainML(
      telemetryLogs,
      undefined,
      settings.warnThreshold,
      settings.critThreshold
    );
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

    if (!isValidReading(currentTempNum)) {
      tempStatusText = 'Sensor Terputus / Error';
    } else if (currentTempNum <= 0.0) {
      tempStatusText = 'Optimal';
    } else if (currentTempNum <= settings.warnThreshold) {
      tempStatusText = 'Aman';
    } else if (currentTempNum <= settings.critThreshold) {
      tempStatusText = 'Waspada';
    } else {
      tempStatusText = 'Bahaya';
    }
  }

  const currentTempFormatted =
    currentTempNum === null
      ? '-- °C'
      : currentTempNum <= -100
        ? 'ERR (-127°C)'
        : `${currentTempNum > 0 ? '+' : ''}${currentTempNum.toFixed(1)} °C`;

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
    systemConnected: isOnline,
    pingMs,
    signalRssi,
    lastUpdate: lastUpdateStr,
    lastUpdateDate: lastUpdateDateStr,
    sdStatus: sdStatusStr,
    rtcStatus: rtcStatusStr,
    devicesList,
    selectedDeviceCode,
    setSelectedDeviceCode,
    telemetryLogs,
    testPing: sendMqttPing,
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

export default useTelemetryRealtime;
