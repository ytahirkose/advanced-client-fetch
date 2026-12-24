const WEEKDAY = "(?:mon|tue|wed|thu|fri|sat|sun)";

/** IMF-fixdate (weekday optional), case-insensitive, `GMT` or `UTC` (both accepted by earlier releases) */
const IMF_DATE = new RegExp(
  `^(?:${WEEKDAY}, ?)?(\\d{1,2}) ([a-z]{3}) (\\d{4}) (\\d{2}):(\\d{2}):(\\d{2}) (?:gmt|utc)$`,
  "i"
);

/** Obsolete RFC 850 form (two-digit year) */
const RFC850_DATE =
  /^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday), (\d{2})-([a-z]{3})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) (?:gmt|utc)$/i;

/** asctime() form (no zone: GMT) */
const ASCTIME_DATE = new RegExp(
  `^${WEEKDAY} ([a-z]{3}) ([ \\d]\\d) (\\d{2}):(\\d{2}):(\\d{2}) (\\d{4})$`,
  "i"
);

/** Not an HTTP-date, but unambiguous and accepted by earlier releases */
const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](\d{2}):(\d{2}))$/i;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function daysInMonth(year: number, month: number): number {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month] ?? 0;
}

/** Epoch ms of a UTC date whose components are all in range (no roll-over), else NaN. */
function utcTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): number {
  if (!(year >= 1 && month >= 0 && month <= 11 && day >= 1 && day <= daysInMonth(year, month)))
    return NaN;
  if (!(hour <= 23 && minute <= 59 && second <= 59)) return NaN;
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime();
}

/**
 * Parse an HTTP-date (RFC 9110 §5.6.7: IMF-fixdate, RFC 850, asctime; `GMT`/`UTC`,
 * case-insensitive) or an ISO 8601 timestamp to epoch milliseconds. Anything else, and dates whose
 * components are out of range (`31 Feb`, `24:00:00`, year 0), is `NaN` (V8's lenient
 * `Date.parse` would turn values such as `"x 2030"`, `"+5"` or `"31 Feb"` into dates).
 */
export function parseHttpDate(value: string | null | undefined): number {
  if (typeof value !== "string") return NaN;
  const trimmed = value.trim();
  let m = IMF_DATE.exec(trimmed);
  if (m) {
    return utcTime(+m[3]!, MONTHS.indexOf(m[2]!.toLowerCase()), +m[1]!, +m[4]!, +m[5]!, +m[6]!);
  }
  m = RFC850_DATE.exec(trimmed);
  if (m) {
    // RFC 9110 §5.6.7: a two-digit year more than 50 years in the future is in the past century
    const nowYear = new Date().getUTCFullYear();
    let year = nowYear - (nowYear % 100) + +m[3]!;
    if (year > nowYear + 50) year -= 100;
    return utcTime(year, MONTHS.indexOf(m[2]!.toLowerCase()), +m[1]!, +m[4]!, +m[5]!, +m[6]!);
  }
  m = ASCTIME_DATE.exec(trimmed);
  if (m) {
    return utcTime(
      +m[6]!,
      MONTHS.indexOf(m[1]!.toLowerCase()),
      +m[2]!.trim(),
      +m[3]!,
      +m[4]!,
      +m[5]!
    );
  }
  m = ISO_DATE.exec(trimmed);
  if (m) {
    const ok =
      !Number.isNaN(
        utcTime(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, m[6] === undefined ? 0 : +m[6])
      ) &&
      (m[7] === undefined || (+m[7] <= 23 && +m[8]! <= 59));
    return ok ? Date.parse(trimmed) : NaN;
  }
  return NaN;
}
