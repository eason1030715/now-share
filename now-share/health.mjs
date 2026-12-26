// Health readings pushed by the owner's phone or watch. Nothing is made up: a tile exists only for a
// reading that was actually received, and it drops off the public page when it gets old.
// Weight and everything derived from it, reproductive records and medical records are not accepted.

const DAY = 24 * 60 * 60 * 1000;
export const MAX_AGE_MS = DAY;
const SLOW_MAX_AGE_MS = 365 * DAY; // values that are measured rarely
const SLOW = new Set(['heightCm', 'vo2max']);

// name: [min, max, decimals]
export const FIELDS = {
  heartRate: [30, 240, 0],
  restingHeartRate: [30, 150, 0],
  hrv: [1, 300, 0],
  spo2: [50, 100, 0],
  stress: [0, 100, 0],
  respiratoryRate: [4, 60, 1],
  bodyTemp: [30, 45, 1],
  skinTempDelta: [-10, 10, 1],
  systolic: [50, 260, 0],
  diastolic: [30, 200, 0],
  bloodGlucose: [1, 40, 1],
  vo2max: [10, 100, 1],
  steps: [0, 200000, 0],
  distanceKm: [0, 500, 2],
  calories: [0, 20000, 0],
  floors: [0, 1000, 0],
  elevationM: [0, 20000, 0],
  exerciseMinutes: [0, 1440, 0],
  speedKmh: [0, 100, 1],
  powerW: [0, 3000, 0],
  cadenceSpm: [0, 300, 0],
  wheelchairPushes: [0, 100000, 0],
  sleepMinutes: [0, 1440, 0],
  deepSleepMinutes: [0, 1440, 0],
  lightSleepMinutes: [0, 1440, 0],
  remSleepMinutes: [0, 1440, 0],
  awakeMinutes: [0, 1440, 0],
  hydrationMl: [0, 20000, 0],
  nutritionKcal: [0, 20000, 0],
  heightCm: [50, 250, 0],
  watchBattery: [0, 100, 0],
};

// Totals that restart every day: yesterday's figure must not be shown as today's.
const DAILY = new Set(['steps', 'distanceKm', 'calories', 'floors', 'elevationM', 'exerciseMinutes',
  'wheelchairPushes', 'hydrationMl', 'nutritionKcal']);

// An older measurement (e.g. synced late by the phone) never replaces a newer one.
export function mergeReadings(stored, readings) {
  const out = { ...stored };
  for (const [name, reading] of Object.entries(readings)) {
    if (!out[name] || reading.at >= out[name].at) out[name] = reading;
  }
  return out;
}

const maxAge = (name) => (SLOW.has(name) ? SLOW_MAX_AGE_MS : MAX_AGE_MS);

// Returns the accepted readings from an upload. A reading is a number (or numeric string, as iOS
// Shortcuts sends), or {value, at} when the sender knows when it was measured.
export function parseReadings(body, now = Date.now()) {
  const out = {};
  const rejected = [];
  for (const [name, sent] of Object.entries(body)) {
    if (!Object.hasOwn(FIELDS, name)) continue;
    const [min, max, decimals] = FIELDS[name];
    const stamped = sent !== null && typeof sent === 'object';
    const raw = stamped ? sent.value : sent;
    const at = stamped && Number.isFinite(sent.at) ? Math.min(sent.at, now) : now;
    const value = typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== '') ? Number(raw) : NaN;
    if (!Number.isFinite(value) || value < min || value > max || now - at >= maxAge(name)) {
      rejected.push(name);
      continue;
    }
    out[name] = { value: Number(value.toFixed(decimals)), at };
  }
  return { readings: out, rejected };
}

export function freshReadings(stored, now = Date.now(), hidden = []) {
  const out = {};
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  for (const name of Object.keys(FIELDS)) {
    const entry = stored?.[name];
    if (DAILY.has(name) && entry && entry.at < midnight) continue;
    if (!hidden.includes(name) && entry && Number.isFinite(entry.value) && now - entry.at < maxAge(name)) out[name] = entry;
  }
  return out;
}

// Readings worth a day chart: the latest value of each upload is kept for 24 hours.
export const CHARTED = ['heartRate', 'spo2'];
const HISTORY_LIMIT = 288;

export function addHistory(history, readings, now = Date.now()) {
  const out = {};
  for (const name of CHARTED) {
    let points = (history?.[name] ?? []).filter((p) => now - p.at < MAX_AGE_MS);
    const reading = readings[name];
    if (reading && !points.some((p) => p.at === reading.at)) points = [...points, { value: reading.value, at: reading.at }];
    out[name] = points.sort((a, b) => a.at - b.at).slice(-HISTORY_LIMIT);
  }
  return out;
}
