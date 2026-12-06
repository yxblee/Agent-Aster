export function ownerTimezone(): string {
  return process.env.OWNER_TIMEZONE || "UTC";
}

export function timezoneFromProfile(profile: any): string {
  if (typeof profile === "string") {
    try {
      profile = JSON.parse(profile);
    } catch {
      profile = {};
    }
  }
  return typeof profile?.timezone === "string" && profile.timezone ? profile.timezone : ownerTimezone();
}

export function dateKeyInZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function zonedNow(timeZone: string): string {
  return `${new Date().toISOString()} (${timeZone}; local ${new Intl.DateTimeFormat("en-US", {
    timeZone,
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date())})`;
}

function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") === 24 ? 0 : get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

function timezoneOffsetMinutes(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone);
  const localAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((localAsUtc - date.getTime()) / 60_000);
}

function validDateParts(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function wallTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, second: number, timeZone: string): Date {
  if (!validDateParts(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    throw new Error(`Invalid local date/time: ${year}-${month}-${day} ${hour}:${minute}`);
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new Error(`Invalid IANA timezone: ${timeZone}`);
  }
  const desiredAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  let utcMs = desiredAsUtc;
  for (let index = 0; index < 2; index += 1) {
    utcMs = desiredAsUtc - timezoneOffsetMinutes(new Date(utcMs), timeZone) * 60_000;
  }
  return new Date(utcMs);
}

export function toUtcIso(value: unknown, timeZone: string): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error("Invalid date value");
    return value.toISOString();
  }
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Expected a timestamp string, date-only YYYY-MM-DD, or local YYYY-MM-DDTHH:mm[:ss]");
  }
  const text = value.trim();
  if (/[zZ]$/.test(text) || /[+-]\d{2}:\d{2}$/.test(text)) {
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) throw new Error(`Could not parse timestamp with offset: ${text}`);
    return parsed.toISOString();
  }
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    return wallTimeToUtc(Number(year), Number(month), Number(day), 9, 0, 0, timeZone).toISOString();
  }
  const local = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (local) {
    const [, year, month, day, hour, minute, second] = local;
    return wallTimeToUtc(Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second ?? 0), timeZone).toISOString();
  }
  throw new Error(`Could not parse timestamp: ${text}. Use ISO with Z/offset, YYYY-MM-DD, or YYYY-MM-DDTHH:mm[:ss]`);
}

export function nextOccurrence(dateValue: unknown, timeZone: string): string | null {
  if (!dateValue) return null;
  let month: number;
  let day: number;
  if (dateValue instanceof Date) {
    month = dateValue.getUTCMonth() + 1;
    day = dateValue.getUTCDate();
  } else {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateValue));
    if (!match) return null;
    month = Number(match[2]);
    day = Number(match[3]);
  }
  const todayKey = dateKeyInZone(new Date(), timeZone);
  const [todayYear, todayMonth, todayDay] = todayKey.split("-").map(Number);
  let year = todayYear;
  if (month < todayMonth || (month === todayMonth && day < todayDay)) year += 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addRecurrence(date: Date, recurrence: string): Date {
  const next = new Date(date);
  if (recurrence === "daily") next.setUTCDate(next.getUTCDate() + 1);
  else if (recurrence === "weekly") next.setUTCDate(next.getUTCDate() + 7);
  else if (recurrence === "monthly" || recurrence === "yearly") {
    const originalDay = next.getUTCDate();
    next.setUTCDate(1);
    if (recurrence === "monthly") next.setUTCMonth(next.getUTCMonth() + 1);
    else next.setUTCFullYear(next.getUTCFullYear() + 1);
    const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
    next.setUTCDate(Math.min(originalDay, lastDay));
  }
  return next;
}
