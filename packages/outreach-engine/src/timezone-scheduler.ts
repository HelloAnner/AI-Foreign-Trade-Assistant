/**
 * Global Target-Country IANA Timezone & Anti-Spam Work-Window Scheduler
 * Implements PDF #3 (VDGS9D6Q §4.2 & Fig 4):
 * - Uses native Node Intl.DateTimeFormat (DST-safe, zero external deps)
 * - Maps 45+ export countries to IANA timezones
 * - Standard Mon-Fri 08:30-17:30 local work window
 * - Automatic GCC/Middle-East Sun-Thu work-week support
 * - Night/weekend shifts to next local work day 08:30-10:00 random slot
 */

const COUNTRY_DEFAULT_TIMEZONE: Record<string, string> = {
  DE: "Europe/Berlin",
  AT: "Europe/Vienna",
  CH: "Europe/Zurich",
  FR: "Europe/Paris",
  ES: "Europe/Madrid",
  IT: "Europe/Rome",
  NL: "Europe/Amsterdam",
  BE: "Europe/Brussels",
  LU: "Europe/Luxembourg",
  SE: "Europe/Stockholm",
  NO: "Europe/Oslo",
  DK: "Europe/Copenhagen",
  FI: "Europe/Helsinki",
  PL: "Europe/Warsaw",
  CZ: "Europe/Prague",
  PT: "Europe/Lisbon",
  IE: "Europe/Dublin",
  GB: "Europe/London",
  UK: "Europe/London",
  TR: "Europe/Istanbul",
  US: "America/New_York",
  CA: "America/Toronto",
  MX: "America/Mexico_City",
  BR: "America/Sao_Paulo",
  AR: "America/Argentina/Buenos_Aires",
  CL: "America/Santiago",
  CO: "America/Bogota",
  PE: "America/Lima",
  AE: "Asia/Dubai",
  SA: "Asia/Riyadh",
  QA: "Asia/Qatar",
  KW: "Asia/Kuwait",
  OM: "Asia/Muscat",
  BH: "Asia/Bahrain",
  EG: "Africa/Cairo",
  JO: "Asia/Amman",
  JP: "Asia/Tokyo",
  KR: "Asia/Seoul",
  SG: "Asia/Singapore",
  MY: "Asia/Kuala_Lumpur",
  TH: "Asia/Bangkok",
  VN: "Asia/Ho_Chi_Minh",
  ID: "Asia/Jakarta",
  IN: "Asia/Kolkata",
  AU: "Australia/Sydney",
  NZ: "Pacific/Auckland",
  ZA: "Africa/Johannesburg",
  CN: "Asia/Shanghai",
};

/**
 * GCC / MENA countries with Sunday-Thursday standard business week (0=Sun..4=Thu).
 */
export const GCC_SUN_THU_COUNTRIES = new Set<string>([
  "SA",
  "QA",
  "KW",
  "OM",
  "BH",
  "AE",
  "EG",
  "JO",
  "IQ",
]);

export interface LocalWallClock {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  weekday: number; // 0=Sun..6=Sat
  weekdayLabel: string;
  hour: number; // 0..23
  minute: number; // 0..59
  second: number; // 0..59
  formatted: string;
}

export interface SendWindowOptions {
  timezone?: string;
  countryCode?: string;
  windowStart?: string; // "08:30"
  windowEnd?: string; // "17:30"
  workDays?: number[]; // 0=Sun..6=Sat
  referenceTime?: Date;
  randomFn?: () => number;
}

export interface ComputedSendWindow {
  timezone: string;
  workDays: number[];
  isGccWorkWeek: boolean;
  isCurrentlyInWindow: boolean;
  localNow: LocalWallClock;
  scheduledAt: string;
  scheduledLocal: LocalWallClock;
  countdownMinutes: number;
}

export function resolveTargetTimezone(timezone?: string, countryCode?: string): string {
  const tz = timezone?.trim();
  if (tz && tz !== "UTC" && isValidIanaTimezone(tz)) {
    return tz;
  }
  const cc = countryCode?.trim().toUpperCase();
  if (cc && COUNTRY_DEFAULT_TIMEZONE[cc]) {
    return COUNTRY_DEFAULT_TIMEZONE[cc]!;
  }
  if (tz && isValidIanaTimezone(tz)) {
    return tz;
  }
  return "UTC";
}

export function isValidIanaTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function resolveWorkDays(countryCode?: string, explicitWorkDays?: number[]): {
  workDays: number[];
  isGccWorkWeek: boolean;
} {
  if (explicitWorkDays && explicitWorkDays.length > 0) {
    return {
      workDays: Array.from(new Set(explicitWorkDays)).sort((a, b) => a - b),
      isGccWorkWeek: explicitWorkDays.includes(0) && !explicitWorkDays.includes(5),
    };
  }
  const cc = countryCode?.trim().toUpperCase() ?? "";
  if (GCC_SUN_THU_COUNTRIES.has(cc)) {
    // Sun(0), Mon(1), Tue(2), Wed(3), Thu(4)
    return { workDays: [0, 1, 2, 3, 4], isGccWorkWeek: true };
  }
  // Mon(1)..Fri(5)
  return { workDays: [1, 2, 3, 4, 5], isGccWorkWeek: false };
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getLocalWallClock(date: Date, timezone: string): LocalWallClock {
  const safeTz = isValidIanaTimezone(timezone) ? timezone : "UTC";
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = fmt.formatToParts(date);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const year = Number(pick("year"));
  const month = Number(pick("month"));
  const day = Number(pick("day"));
  const weekdayLabel = pick("weekday");
  const weekday = WEEKDAY_MAP[weekdayLabel] ?? 0;
  const hour = Number(pick("hour")) % 24;
  const minute = Number(pick("minute"));
  const second = Number(pick("second"));

  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    year,
    month,
    day,
    weekday,
    weekdayLabel,
    hour,
    minute,
    second,
    formatted: `${year}-${pad(month)}-${pad(day)} (${weekdayLabel}) ${pad(hour)}:${pad(minute)} ${safeTz}`,
  };
}

function parseHm(hm: string, fallbackMin: number): number {
  const m = hm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMin;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallbackMin;
  return h * 60 + min;
}

/**
 * Converts a desired wall-clock date/time in `timezone` into the exact UTC Date instant
 * using two-pass offset convergence (DST-accurate without third-party tz packages).
 */
export function zonedWallClockToUtc(
  target: { year: number; month: number; day: number; hour: number; minute: number; second?: number },
  timezone: string,
): Date {
  const desiredUtcGuess = Date.UTC(
    target.year,
    target.month - 1,
    target.day,
    target.hour,
    target.minute,
    target.second ?? 0,
  );
  let candidateMs = desiredUtcGuess;

  for (let i = 0; i < 3; i++) {
    const wall = getLocalWallClock(new Date(candidateMs), timezone);
    const wallAsUtcMs = Date.UTC(
      wall.year,
      wall.month - 1,
      wall.day,
      wall.hour,
      wall.minute,
      wall.second,
    );
    const diffMs = desiredUtcGuess - wallAsUtcMs;
    if (diffMs === 0) break;
    candidateMs += diffMs;
  }

  return new Date(candidateMs);
}

function addCalendarDays(y: number, m: number, d: number, deltaDays: number): {
  year: number;
  month: number;
  day: number;
} {
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

/**
 * Computes the earliest compliant send instant in the buyer's local work window.
 * - If `referenceTime` is already inside [windowStart, windowEnd] on a work day: returns `referenceTime`.
 * - Otherwise shifts to next work day inside [windowStart, min(windowStart + 90min, windowEnd)]
 *   (e.g. 08:30–10:00 morning opening window) with uniform random slot jitter.
 */
export function computeNextSendWindow(options: SendWindowOptions = {}): ComputedSendWindow {
  const timezone = resolveTargetTimezone(options.timezone, options.countryCode);
  const { workDays, isGccWorkWeek } = resolveWorkDays(options.countryCode, options.workDays);
  const startMin = parseHm(options.windowStart ?? "08:30", 8 * 60 + 30);
  const endMin = parseHm(options.windowEnd ?? "17:30", 17 * 60 + 30);
  const ref = options.referenceTime ? new Date(options.referenceTime.getTime()) : new Date();
  const rand = options.randomFn ?? Math.random;

  const localNow = getLocalWallClock(ref, timezone);
  const nowMin = localNow.hour * 60 + localNow.minute;
  const isWorkDayToday = workDays.includes(localNow.weekday);

  if (isWorkDayToday && nowMin >= startMin && nowMin < endMin) {
    return {
      timezone,
      workDays,
      isGccWorkWeek,
      isCurrentlyInWindow: true,
      localNow,
      scheduledAt: ref.toISOString(),
      scheduledLocal: localNow,
      countdownMinutes: 0,
    };
  }

  // Morning opening band: [08:30, 10:00] (90 min spread) capped by windowEnd
  const morningSpanMin = Math.max(1, Math.min(90, endMin - startMin));
  const randomOffsetSec = Math.floor(rand() * morningSpanMin * 60);
  const targetMinTotal = startMin + Math.floor(randomOffsetSec / 60);
  const targetHour = Math.floor(targetMinTotal / 60);
  const targetMinute = targetMinTotal % 60;
  const targetSecond = randomOffsetSec % 60;

  let dayOffset = isWorkDayToday && nowMin < startMin ? 0 : 1;
  let scheduledDate = ref;

  for (let probe = 0; probe < 10; probe++) {
    const cal = addCalendarDays(localNow.year, localNow.month, localNow.day, dayOffset);
    const candidate = zonedWallClockToUtc(
      {
        year: cal.year,
        month: cal.month,
        day: cal.day,
        hour: targetHour,
        minute: targetMinute,
        second: targetSecond,
      },
      timezone,
    );
    const check = getLocalWallClock(candidate, timezone);
    const checkMin = check.hour * 60 + check.minute;
    if (
      workDays.includes(check.weekday) &&
      checkMin >= startMin &&
      checkMin < endMin &&
      candidate.getTime() >= ref.getTime()
    ) {
      scheduledDate = candidate;
      break;
    }
    dayOffset += 1;
  }

  const scheduledLocal = getLocalWallClock(scheduledDate, timezone);
  const countdownMinutes = Math.max(0, Math.round((scheduledDate.getTime() - ref.getTime()) / 60_000));

  return {
    timezone,
    workDays,
    isGccWorkWeek,
    isCurrentlyInWindow: false,
    localNow,
    scheduledAt: scheduledDate.toISOString(),
    scheduledLocal,
    countdownMinutes,
  };
}

/**
 * Generates uniform random jitter delay in seconds within [minSec, maxSec] (default 180..480s).
 */
export function computeRandomJitterSeconds(
  minIntervalSec = 180,
  maxIntervalSec = 480,
  randomFn: () => number = Math.random,
): number {
  const min = Math.max(1, Math.floor(minIntervalSec));
  const max = Math.max(min, Math.floor(maxIntervalSec));
  return min + Math.floor(randomFn() * (max - min + 1));
}
