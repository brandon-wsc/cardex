export const BUSINESS_TIME_ZONE = "Asia/Hong_Kong";

const BUSINESS_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const zonedPartsFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function zonedParts(instant: Date): ZonedParts {
  const values = new Map(
    zonedPartsFormat
      .formatToParts(instant)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: values.get("year")!,
    month: values.get("month")!,
    day: values.get("day")!,
    hour: values.get("hour")!,
    minute: values.get("minute")!,
    second: values.get("second")!,
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function utcTime(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): number {
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  date.setUTCFullYear(year);
  return date.getTime();
}

export function businessDateFromInstant(instant: Date): string {
  const parts = zonedParts(instant);
  return `${String(parts.year).padStart(4, "0")}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

export function currentBusinessDate(now = new Date()): string {
  return businessDateFromInstant(now);
}

export function isBusinessDate(date: string): boolean {
  try {
    parseBusinessDate(date);
    return true;
  } catch {
    return false;
  }
}

function parseBusinessDate(date: string) {
  const match = BUSINESS_DATE.exec(date);
  if (!match) throw new Error(`invalid business date: ${date}`);
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const calendarCheck = new Date(utcTime(year, month, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new Error(`invalid business date: ${date}`);
  }
  return { year, month, day };
}

export function utcInstantAtBusinessDateStart(date: string): Date {
  const { year, month, day } = parseBusinessDate(date);
  const desiredAsUtc = utcTime(year, month, day);
  let guess = desiredAsUtc;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const actual = zonedParts(new Date(guess));
    const actualAsUtc = utcTime(
      actual.year,
      actual.month,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
    );
    const correction = desiredAsUtc - actualAsUtc;
    if (correction === 0) return new Date(guess);
    guess += correction;
  }
  throw new Error(`business date start does not exist in ${BUSINESS_TIME_ZONE}: ${date}`);
}
