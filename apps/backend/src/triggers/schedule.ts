/**
 * When a schedule trigger is due next.
 *
 * A five-field cron expression (`minute hour day-of-month month day-of-week`) evaluated in an IANA time zone. There is no
 * dependency behind this: the standard library's `Intl.DateTimeFormat` already knows the zone, so the arithmetic is a
 * two-level scan — whole days while the date does not match, then the hours and minutes inside a day that does. A yearly
 * expression therefore costs at most 366 day steps instead of half a million minute steps, and a DST change is simply a
 * day on which some local minutes do not exist.
 */

/** One parsed cron expression. `days` is empty when the day field matched nothing at all, which is refused at parse. */
export interface CronFields {
  readonly minutes: ReadonlySet<number>
  readonly hours: ReadonlySet<number>
  readonly daysOfMonth: ReadonlySet<number>
  readonly months: ReadonlySet<number>
  readonly daysOfWeek: ReadonlySet<number>
  /** `*` in either day field: the classic cron rule only ORs the two when both are restricted. */
  readonly dayOfMonthRestricted: boolean
  readonly dayOfWeekRestricted: boolean
}

const RANGES = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day of week', min: 0, max: 6 },
] as const

/** The whole expression is one search window: a cron that would fire later than this is refused instead of looping. */
const SEARCH_WINDOW_DAYS = 366

const parseNumber = (text: string, name: string, min: number, max: number): number => {
  if (!/^\d+$/.test(text)) throw new Error(`the ${name} field holds "${text}", which is not a number`)
  const value = Number(text)
  if (value < min || value > max) throw new Error(`the ${name} field holds ${String(value)}, outside ${String(min)}-${String(max)}`)

  return value
}

/** One comma-separated step: a star, a star with a step, a number, a range, a range with a step, and day names. */
const expand = (field: string, range: (typeof RANGES)[number]): Set<number> => {
  const values = new Set<number>()
  const name = range.name
  for (const part of field.split(',')) {
    const [body = '', stepText] = part.split('/')
    const step = stepText === undefined ? 1 : parseNumber(stepText, `${name} step`, 1, range.max + 1)
    if (body === '*') {
      for (let value = range.min; value <= range.max; value += step) values.add(value)
      continue
    }
    const [startText = '', endText] = body.split('-')
    const start = dayName(startText, range) ?? parseNumber(startText, name, range.min, range.max)
    const end = endText === undefined
      ? (stepText === undefined ? start : range.max)
      : dayName(endText, range) ?? parseNumber(endText, name, range.min, range.max)
    if (end < start) throw new Error(`the ${name} field counts backwards: ${body}`)
    for (let value = start; value <= end; value += step) values.add(value)
  }
  if (values.size === 0) throw new Error(`the ${name} field matches nothing`)

  return values
}

const DAY_NAMES: Readonly<Record<string, number>> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
}

/** `sun` is 0, like the number it stands for; only the day-of-week field accepts a name. */
const dayName = (text: string, range: (typeof RANGES)[number]): number | undefined =>
  range.name === 'day of week' ? DAY_NAMES[text.toLowerCase()] : undefined

/** Parse, or throw with the phrase that says which field is wrong: the editor shows it, so it is written for a person. */
export const parseCron = (expression: string): CronFields => {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) throw new Error('a schedule needs five fields: minute hour day-of-month month day-of-week')
  const [minutes = '', hours = '', daysOfMonth = '', months = '', daysOfWeek = ''] = fields

  return {
    minutes: expand(minutes, RANGES[0]),
    hours: expand(hours, RANGES[1]),
    daysOfMonth: expand(daysOfMonth, RANGES[2]),
    months: expand(months, RANGES[3]),
    daysOfWeek: expand(daysOfWeek, RANGES[4]),
    dayOfMonthRestricted: !daysOfMonth.startsWith('*'),
    dayOfWeekRestricted: !daysOfWeek.startsWith('*'),
  }
}

/** The local wall clock of one instant, in the zone the schedule names. */
const localParts = (instant: Date, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number } => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(instant)
  const value = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? '0')

  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    // `h23` is hour 0-23, but a locale that answered 24 for midnight is normalised here rather than matched as 24.
    hour: value('hour') % 24,
    minute: value('minute'),
  }
}

const dayMatches = (fields: CronFields, local: { day: number; month: number; year: number }): boolean => {
  if (!fields.months.has(local.month)) return false
  const weekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay()
  const byDate = fields.daysOfMonth.has(local.day)
  const byWeekday = fields.daysOfWeek.has(weekday)
  // A restricted field that does not match vetoes; two restricted fields are ORed, which is what cron has always meant.
  if (fields.dayOfMonthRestricted || fields.dayOfWeekRestricted) {
    const dateOk = !fields.dayOfMonthRestricted || byDate
    const weekOk = !fields.dayOfWeekRestricted || byWeekday

    return dateOk && weekOk
  }

  return true
}

const sameDate = (a: { year: number; month: number; day: number }, b: { year: number; month: number; day: number }): boolean =>
  a.year === b.year && a.month === b.month && a.day === b.day

/**
 * The first minute strictly after `after` that the expression names in `timeZone`, or `undefined` when the next one is
 * further away than a year (which only `0 0 29 2 *`-style expressions can be).
 */
export const nextFire = (expression: string, timeZone: string, after: Date): Date | undefined => {
  const fields = parseCron(expression)
  // An invalid zone makes `Intl` throw, which is the honest answer: a schedule nobody can evaluate is not "due never".
  assertTimeZone(timeZone)
  const end = after.getTime() + SEARCH_WINDOW_DAYS * 24 * 60 * 60 * 1000
  // Whatever the seconds, the answer is a whole minute, so the scan starts at the next one.
  let instant = new Date(Math.floor(after.getTime() / 60_000) * 60_000 + 60_000)
  while (instant.getTime() <= end) {
    const local = localParts(instant, timeZone)
    if (!fields.months.has(local.month) || !dayMatches(fields, local)) {
      // Skip the rest of the day in one step, then walk the few minutes a DST change can leave over.
      instant = new Date(instant.getTime() + (1440 - (local.hour * 60 + local.minute)) * 60_000)
      while (sameDate(localParts(instant, timeZone), local)) {
        instant = new Date(instant.getTime() + 60 * 60_000)
      }
      continue
    }
    if (!fields.hours.has(local.hour)) {
      instant = new Date(instant.getTime() + (60 - local.minute) * 60_000)
      continue
    }
    if (!fields.minutes.has(local.minute)) {
      instant = new Date(instant.getTime() + 60_000)
      continue
    }

    return instant
  }

  return undefined
}

/** Whether `Intl` knows the zone. Exported because the editor validates a typed one before it saves the trigger. */
export const assertTimeZone = (timeZone: string): void => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0))
  } catch {
    throw new Error(`"${timeZone}" is not a time zone Cake knows`)
  }
}
