const UNKNOWN_DATE = "Unknown date";
const UNKNOWN_DURATION = "Unknown duration";
const UNKNOWN_SIZE = "Unknown size";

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

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

function isNonNegativeFinite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

function isPositiveFinite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0;
}
