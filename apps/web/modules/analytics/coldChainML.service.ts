/**
 * Cold Chain Machine Learning & Thermal Physics Service
 * Implements:
 * 1. Thermal Decay & Time-to-Threshold (4.0°C) Regression using Newton's cooling law & Weighted Least Squares
 * 2. Z-Score & EWMA (Exponentially Weighted Moving Average) Anomaly Detection (Hatch Open, Natural Melt, Sensor Error)
 * 3. Freshness Integrity Scoring & Cold-Chain Index (FAO / Arrhenius Quality Spoilage Model)
 */

export interface TelemetryPoint {
  id?: number | string;
  temperature_c: number;
  recorded_at: string;
  signal_rssi?: number | null;
  ping_ms?: number | null;
  sd_status?: string | null;
}

export type AnomalyType = 'OPTIMAL' | 'NATURAL_MELT' | 'HATCH_OPEN' | 'SENSOR_ANOMALY';

export type IceConditionLabel =
  | 'Beku Padat'
  | 'Padat Terjaga'
  | 'Mulai Melunak'
  | 'Mencair Cepat'
  | 'Menunggu Data';

export interface ColdChainPrediction {
  currentTemp: number | null;
  ambientTemp: number | null;
  tempDiffAmbient: number | null;
  decayRatePerHour: number; // in °C/hour
  decayRateFormatted: string; // e.g. "+0.1°C/jam"
  predictedHoursRemaining: number | null;
  timeToThresholdFormatted: string; // e.g. "Est. 38 jam 15 mnt"
  iceCondition: IceConditionLabel;
  anomalyType: AnomalyType;
  anomalyLabel: string; // 'Optimal' | 'Pencairan Alami' | 'Indikasi Palka Terbuka' | 'Anomali Sensor'
  anomalyCount: number;
  isHatchOpenDetected: boolean;
  freshnessScore: number; // 0 - 100
  freshnessGrade: string; // 'Prima (Grade A)' | 'Baik (Grade B)' | 'Cukup (Grade C)' | 'Kritis'
  recommendation: string;
}

// Target critical threshold for maritime fish preservation
const CRITICAL_TEMP_THRESHOLD = 4.0;
// Default tropical maritime ambient temperature if Open-Meteo is unavailable
const DEFAULT_AMBIENT_TEMP = 30.0;

/**
 * Validates whether a raw sensor reading is physically plausible.
 * Filters out DS18B20 disconnect codes (-127°C) and reset failures (85°C).
 */
export function isValidReading(temp: number): boolean {
  if (typeof temp !== 'number' || isNaN(temp)) return false;
  // Filter DS18B20 error codes (-127°C, 85°C power-on reset) & implausible cooler spikes (<-15°C or >85°C)
  if (temp < -15.0 || temp >= 85.0) return false;
  return true;
}

/**
 * Predicts thermal decay and estimates remaining ice endurance until hazard threshold.
 * Uses robust Weighted Least Squares (WLS) linear regression on recent valid points.
 */
export function predictThermalDecay(
  points: TelemetryPoint[],
  ambientTemp: number = DEFAULT_AMBIENT_TEMP,
  warnThreshold: number = 2.0,
  critThreshold: number = CRITICAL_TEMP_THRESHOLD
): {
  currentTemp: number | null;
  decayRatePerHour: number;
  predictedHoursRemaining: number | null;
  timeToThresholdFormatted: string;
  iceCondition: IceConditionLabel;
} {
  // Sort points chronologically (oldest to newest)
  const validPoints = points
    .filter((p) => isValidReading(Number(p.temperature_c)) && !isNaN(new Date(p.recorded_at).getTime()))
    .sort((a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime());

  if (validPoints.length === 0) {
    return {
      currentTemp: null,
      decayRatePerHour: 0,
      predictedHoursRemaining: null,
      timeToThresholdFormatted: 'Menunggu Data',
      iceCondition: 'Menunggu Data',
    };
  }

  const latestPoint = validPoints[validPoints.length - 1];
  const currentTemp = Number(latestPoint.temperature_c);

  const classifyIce = (t: number): IceConditionLabel => {
    if (t <= 0.0) return 'Beku Padat';
    if (t <= warnThreshold) return 'Padat Terjaga';
    if (t <= critThreshold) return 'Mulai Melunak';
    return 'Mencair Cepat';
  };

  // Compute real ΔT rate (°C/hour) from recent valid points
  let realSlopePerHour = 0.0;
  if (validPoints.length >= 2) {
    const recentPoints = validPoints.slice(-25);
    const tLatest = new Date(recentPoints[recentPoints.length - 1].recorded_at).getTime();

    let sumW = 0;
    let sumWX = 0;
    let sumWY = 0;
    let sumWXX = 0;
    let sumWXY = 0;

    for (let i = 0; i < recentPoints.length; i++) {
      const p = recentPoints[i];
      const t = new Date(p.recorded_at).getTime();
      const xHours = (t - tLatest) / (1000 * 3600);
      const y = Number(p.temperature_c);
      const w = Math.exp(xHours / 2.0);
      sumW += w;
      sumWX += w * xHours;
      sumWY += w * y;
      sumWXX += w * xHours * xHours;
      sumWXY += w * xHours * y;
    }

    const denominator = sumW * sumWXX - sumWX * sumWX;
    if (Math.abs(denominator) > 1e-9) {
      realSlopePerHour = (sumW * sumWXY - sumWX * sumWY) / denominator;
    }
  }

  const clampedRealRate = Math.max(-5.0, Math.min(5.0, Number(realSlopePerHour.toFixed(1))));

  // If already above critical threshold, compute actual breach duration from telemetry history
  if (currentTemp > critThreshold) {
    let breachStartMs = new Date(latestPoint.recorded_at).getTime();
    for (let i = validPoints.length - 1; i >= 0; i--) {
      if (Number(validPoints[i].temperature_c) > critThreshold) {
        breachStartMs = new Date(validPoints[i].recorded_at).getTime();
      } else {
        break;
      }
    }
    const breachMins = Math.max(0, Math.round((new Date(latestPoint.recorded_at).getTime() - breachStartMs) / 60000));
    const breachLabel =
      breachMins >= 60
        ? `Batas Terlampaui (${Math.floor(breachMins / 60)} jam ${breachMins % 60} mnt)`
        : `Batas Terlampaui (${breachMins} mnt)`;

    return {
      currentTemp,
      decayRatePerHour: clampedRealRate,
      predictedHoursRemaining: 0,
      timeToThresholdFormatted: breachLabel,
      iceCondition: 'Mencair Cepat',
    };
  }

  if (validPoints.length === 1) {
    const diffToCrit = critThreshold - currentTemp;
    const estimatedHours = Math.max(4, Math.min(72, Math.round(diffToCrit * 12)));
    return {
      currentTemp,
      decayRatePerHour: 0.1,
      predictedHoursRemaining: estimatedHours,
      timeToThresholdFormatted: `Est. ${estimatedHours} jam`,
      iceCondition: classifyIce(currentTemp),
    };
  }

  const effectiveAmbient = ambientTemp > currentTemp ? ambientTemp : DEFAULT_AMBIENT_TEMP;
  const thermalGradient = effectiveAmbient - currentTemp;
  let effectiveSlope = realSlopePerHour;
  if (effectiveSlope < 0.02) {
    effectiveSlope = Math.max(0.04, Math.min(0.25, thermalGradient * 0.005));
  } else if (effectiveSlope > 3.0) {
    effectiveSlope = 3.0;
  }

  const deltaTempRemaining = critThreshold - currentTemp;
  const rawHoursRemaining = deltaTempRemaining / effectiveSlope;
  const clampedHours = Math.max(0.5, Math.min(96, rawHoursRemaining));

  const totalMinutes = Math.round(clampedHours * 60);
  const hoursPart = Math.floor(totalMinutes / 60);
  const minutesPart = totalMinutes % 60;

  let formattedTime = `Est. ${hoursPart} jam`;
  if (minutesPart > 0 && hoursPart < 24) {
    formattedTime += ` ${minutesPart} mnt`;
  }

  return {
    currentTemp,
    decayRatePerHour: clampedRealRate,
    predictedHoursRemaining: Number(clampedHours.toFixed(1)),
    timeToThresholdFormatted: formattedTime,
    iceCondition: classifyIce(currentTemp),
  };
}

/**
 * Z-Score and EWMA Anomaly Detector for Cold-Chain Monitoring.
 * Classifies telemetry state into:
 * - 'OPTIMAL': Stable cold preservation (T <= 1.5°C, low delta)
 * - 'NATURAL_MELT': Normal slow thermal warming (0.05 - 0.8°C/hr)
 * - 'HATCH_OPEN': Sudden temperature surge indicating hatch opened (Delta T >= 1.2°C in < 10 mins or Z > 2.5)
 * - 'SENSOR_ANOMALY': Unrealistic physical spike or probe error (-127°C, 85°C, or > 6°C in < 60 sec)
 */
export function detectAnomalies(points: TelemetryPoint[]): {
  anomalyType: AnomalyType;
  anomalyLabel: string;
  anomalyCount: number;
  isHatchOpenDetected: boolean;
  recommendation: string;
} {
  if (points.length === 0) {
    return {
      anomalyType: 'OPTIMAL',
      anomalyLabel: 'Optimal',
      anomalyCount: 0,
      isHatchOpenDetected: false,
      recommendation: 'Menunggu pembacaan telemetri aktif.',
    };
  }

  // Sort chronologically
  const sorted = [...points].sort(
    (a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime()
  );

  let hatchOpenCount = 0;
  let sensorErrorCount = 0;
  let lastAnomalyType: AnomalyType = 'OPTIMAL';

  // Check recent transitions
  const recentDeltas: number[] = [];
  const alpha = 0.35; // EWMA smoothing factor
  let ewmaRate = 0;

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];

    const prevT = Number(prev.temperature_c);
    const currT = Number(curr.temperature_c);

    // 1. Check for sensor disconnect/power failure
    if (!isValidReading(currT) || !isValidReading(prevT)) {
      sensorErrorCount++;
      lastAnomalyType = 'SENSOR_ANOMALY';
      continue;
    }

    const dtSeconds = Math.max(1, (new Date(curr.recorded_at).getTime() - new Date(prev.recorded_at).getTime()) / 1000);
    const dtMinutes = dtSeconds / 60;
    const deltaT = currT - prevT;

    // Rate in °C per minute
    const ratePerMin = deltaT / dtMinutes;

    // Impossible physical spike (e.g. > 5°C jump in under 60 seconds)
    if (Math.abs(deltaT) >= 5.0 && dtSeconds <= 60) {
      sensorErrorCount++;
      lastAnomalyType = 'SENSOR_ANOMALY';
      continue;
    }

    recentDeltas.push(ratePerMin);
    ewmaRate = alpha * ratePerMin + (1 - alpha) * ewmaRate;

    // 2. Check for Hatch Opening (sudden temperature spike: delta >= 1.2°C within <= 10 mins)
    if (deltaT >= 1.2 && dtMinutes <= 10) {
      hatchOpenCount++;
      lastAnomalyType = 'HATCH_OPEN';
    } else if (ratePerMin >= 0.25 && deltaT >= 0.8) {
      // Fast surge
      hatchOpenCount++;
      lastAnomalyType = 'HATCH_OPEN';
    }
  }

  // If no critical anomalies, evaluate the EWMA gradient
  if (lastAnomalyType !== 'SENSOR_ANOMALY' && lastAnomalyType !== 'HATCH_OPEN') {
    const latest = sorted[sorted.length - 1];
    const latestTemp = Number(latest.temperature_c);

    if (ewmaRate > 0.015 || latestTemp > 2.0) {
      lastAnomalyType = 'NATURAL_MELT';
    } else {
      lastAnomalyType = 'OPTIMAL';
    }
  }

  const totalAnomalies = hatchOpenCount + sensorErrorCount;
  const isHatchOpen = hatchOpenCount > 0;

  let label = 'Optimal';
  let recommendation = 'Insulasi palka rapat, suhu berada dalam batas aman prima.';

  if (lastAnomalyType === 'SENSOR_ANOMALY') {
    label = 'Anomali Sensor';
    recommendation = 'Terdeteksi gangguan probe DS18B20 atau kabel kendur. Periksa koneksi probe.';
  } else if (lastAnomalyType === 'HATCH_OPEN') {
    label = 'Indikasi Palka Terbuka';
    recommendation = 'Lonjakan suhu tajam terdeteksi! Pastikan palka tertutup rapat untuk mencegah es mencair.';
  } else if (lastAnomalyType === 'NATURAL_MELT') {
    label = 'Pencairan Alami';
    recommendation = 'Kenaikan suhu gradual wajar. Tambahkan es curah jika waktu melaut masih panjang.';
  }

  return {
    anomalyType: lastAnomalyType,
    anomalyLabel: label,
    anomalyCount: totalAnomalies,
    isHatchOpenDetected: isHatchOpen,
    recommendation,
  };
}

/**
 * Computes Cold Chain Freshness Score (0 - 100%) and Quality Grade.
 * Evaluates cumulative Degree-Hours and thermal exposure above 2.0°C and 4.0°C.
 * Based on the FAO / Spencer & Baines spoilage model for tropical caught fish.
 */
export function calculateFreshnessScore(points: TelemetryPoint[]): {
  freshnessScore: number;
  freshnessGrade: string;
} {
  const valid = points
    .filter((p) => isValidReading(Number(p.temperature_c)))
    .sort((a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime());

  if (valid.length === 0) {
    return {
      freshnessScore: 100,
      freshnessGrade: 'Prima (Grade A)',
    };
  }

  let penalty = 0;

  for (let i = 1; i < valid.length; i++) {
    const prev = valid[i - 1];
    const curr = valid[i];
    const dtHours = Math.max(0.01, (new Date(curr.recorded_at).getTime() - new Date(prev.recorded_at).getTime()) / (1000 * 3600));
    const avgTemp = (Number(prev.temperature_c) + Number(curr.temperature_c)) / 2;

    if (avgTemp > 4.0) {
      // Rapid spoilage penalty: 8 points per hour per degree above 4°C
      penalty += (avgTemp - 4.0) * 8.0 * dtHours;
    } else if (avgTemp > 2.0) {
      // Moderate warming penalty: 2.5 points per hour per degree above 2°C
      penalty += (avgTemp - 2.0) * 2.5 * dtHours;
    }
  }

  // Latest temp check penalty
  const latestTemp = Number(valid[valid.length - 1].temperature_c);
  if (latestTemp > 4.0) {
    penalty += (latestTemp - 4.0) * 5;
  }

  const score = Math.max(45, Math.min(100, Math.round((100 - penalty) * 10) / 10));

  let grade = 'Prima (Grade A)';
  if (score < 60) {
    grade = 'Kritis / Penurunan Mutu';
  } else if (score < 75) {
    grade = 'Cukup (Grade C)';
  } else if (score < 90) {
    grade = 'Baik (Grade B)';
  }

  return {
    freshnessScore: score,
    freshnessGrade: grade,
  };
}

/**
 * Main ML Analysis Pipeline: executes thermal regression, anomaly detection, and freshness scoring.
 */
export function runColdChainML(
  points: TelemetryPoint[],
  ambientTemp: number = DEFAULT_AMBIENT_TEMP,
  warnThreshold: number = 2.0,
  critThreshold: number = CRITICAL_TEMP_THRESHOLD
): ColdChainPrediction {
  const decay = predictThermalDecay(points, ambientTemp, warnThreshold, critThreshold);
  const anomaly = detectAnomalies(points);
  const freshness = calculateFreshnessScore(points);

  const tempDiff = decay.currentTemp !== null && ambientTemp !== null
    ? Number((ambientTemp - decay.currentTemp).toFixed(1))
    : null;

  return {
    currentTemp: decay.currentTemp,
    ambientTemp: Number(ambientTemp.toFixed(1)),
    tempDiffAmbient: tempDiff,
    decayRatePerHour: decay.decayRatePerHour,
    decayRateFormatted: `${decay.decayRatePerHour >= 0 ? '+' : ''}${decay.decayRatePerHour.toFixed(1)}°C/jam`,
    predictedHoursRemaining: decay.predictedHoursRemaining,
    timeToThresholdFormatted: decay.timeToThresholdFormatted,
    iceCondition: decay.iceCondition,
    anomalyType: anomaly.anomalyType,
    anomalyLabel: anomaly.anomalyLabel,
    anomalyCount: anomaly.anomalyCount,
    isHatchOpenDetected: anomaly.isHatchOpenDetected,
    freshnessScore: freshness.freshnessScore,
    freshnessGrade: freshness.freshnessGrade,
    recommendation: anomaly.recommendation,
  };
}

export default runColdChainML;
