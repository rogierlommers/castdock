const UNKNOWN_DATE = "Unknown date";
const UNKNOWN_DURATION = "Unknown duration";
const UNKNOWN_SIZE = "Unknown size";
const UNKNOWN_TIME = "Unknown time";

export function formatDate(
  value: string | Date | undefined,
  locale?: string,
  timeZone?: string,
): string {
  if (value === undefined || value === "") {
    return UNKNOWN_DATE;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return UNKNOWN_DATE;
  }
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone,
  }).format(date);
}

export function formatDuration(seconds: number | undefined): string {
  if (!isNonNegativeFinite(seconds)) {
    return UNKNOWN_DURATION;
  }
  const wholeSeconds = Math.round(seconds);
  const hours = Math.floor(wholeSeconds / 3_600);
  const minutes = Math.floor((wholeSeconds % 3_600) / 60);
  const remainingSeconds = wholeSeconds % 60;
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(remainingSeconds)}`;
  }
  return `${minutes}:${pad(remainingSeconds)}`;
}

export function formatBytes(bytes: number | undefined, locale?: string): string {
  if (!isNonNegativeFinite(bytes)) {
    return UNKNOWN_SIZE;
  }
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1_024 && unitIndex < units.length - 1) {
    value /= 1_024;
    unitIndex += 1;
  }
  const maximumFractionDigits = unitIndex === 0 || value >= 10 ? 0 : 1;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value)} ${units[unitIndex]}`;
}

/** A long duration in words: "42 min", "5 h 12 min", "3 d 4 h". */
export function formatSpan(seconds: number, locale?: string): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 min";
  const numberFormat = new Intl.NumberFormat(locale);
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${numberFormat.format(days)} d` : `${numberFormat.format(days)} d ${hours % 24} h`;
}

export function formatPlayTimeLeft(
  durationSeconds: number | undefined,
  positionSeconds: number,
  playbackRate: number,
): string | null {
  if (
    !isPositiveFinite(durationSeconds) ||
    !isNonNegativeFinite(positionSeconds) ||
    !isPositiveFinite(playbackRate)
  ) {
    return null;
  }
  const remainingSeconds = Math.ceil(
    Math.max(0, durationSeconds - Math.min(positionSeconds, durationSeconds)) / playbackRate,
  );
  return formatDuration(remainingSeconds);
}

export function formatRelativeTime(
  value: string | Date | undefined,
  now: Date = new Date(),
  locale?: string,
): string {
  if (value === undefined || value === "") return UNKNOWN_TIME;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime()) || Number.isNaN(now.getTime())) return UNKNOWN_TIME;

  const seconds = (date.getTime() - now.getTime()) / 1_000;
  const units: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
    ["second", 1],
  ];
  const [unit, unitSeconds] = units.find(([, threshold]) => Math.abs(seconds) >= threshold) ?? units.at(-1)!;
  return new Intl.RelativeTimeFormat(locale, { numeric: "always" }).format(Math.round(seconds / unitSeconds), unit);
}

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

function isNonNegativeFinite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

function isPositiveFinite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0;
}
