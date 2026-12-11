// Pure helpers behind the workday end-of-day reminder. The worker calls these on a timer; keeping
// the decision logic free of Orca APIs makes every boundary easy to test.

/** A reminder fires for two hours from its configured time, never deep into the night. */
export const REMINDER_WINDOW_MINUTES = 120

export const DEFAULT_REMINDER_TIME = '17:30'
export const DEFAULT_REMINDER_DAYS = '1,2,3,4,5'

const ALL_WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5, 6, 7]
const MINUTES_PER_DAY = 24 * 60
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/

export type ReminderInput = {
  /** The local clock to test, normally `new Date()`. */
  now: Date
  /** 24-hour `HH:MM`, read from the reminderTime setting. */
  time: string
  /** Comma-separated ISO weekdays (1 = Monday … 7 = Sunday); empty means every day. */
  days: string
  /** The local date (YYYY-MM-DD) a reminder was last shown, if any. */
  lastReminderDate?: string | null
}

export type ReminderStats = {
  open: number
  overdue: number
}

/** `HH:MM` in 24-hour local time; null when the text is not a valid time. */
export function parseReminderTime(value: string): { hours: number; minutes: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return null
  return { hours, minutes }
}

/**
 * The ISO weekdays the reminder runs on. Null when any token is not 1–7; an empty string means
 * every day.
 */
export function parseReminderDays(value: string): Set<number> | null {
  if (!value.trim()) return new Set(ALL_WEEKDAYS)
  const days = new Set<number>()
  for (const part of value.split(/[,，]/)) {
    const token = part.trim()
    if (!/^[1-7]$/.test(token)) return null
    days.add(Number(token))
  }
  return days.size > 0 ? days : null
}

/** ISO weekday: Monday is 1 and Sunday is 7 (Date.prototype.getDay uses 0 for Sunday). */
export function isoWeekday(date: Date): number {
  const day = date.getDay()
  return day === 0 ? 7 : day
}

/** The local calendar date as YYYY-MM-DD, used to remember the last reminder. */
export function localDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * True when the reminder should fire now: today's weekday is selected, the local time is in
 * [time, time + 2 hours), and it has not already fired today. Invalid settings never throw; they
 * simply do not remind. A window that crosses midnight keeps counting into the next morning under
 * the previous day's weekday.
 */
export function shouldRemind(input: ReminderInput): boolean {
  const parsedTime = parseReminderTime(input.time)
  const parsedDays = parseReminderDays(input.days)
  if (!parsedTime || !parsedDays) return false

  const todayKey = localDateKey(input.now)
  if (input.lastReminderDate === todayKey) return false

  const nowMinutes = input.now.getHours() * 60 + input.now.getMinutes()
  const start = parsedTime.hours * 60 + parsedTime.minutes
  const end = start + REMINDER_WINDOW_MINUTES

  if (end <= MINUTES_PER_DAY) {
    return parsedDays.has(isoWeekday(input.now)) && nowMinutes >= start && nowMinutes < end
  }

  // The window runs past midnight.
  if (parsedDays.has(isoWeekday(input.now)) && nowMinutes >= start) return true
  const yesterday = new Date(input.now.getTime() - MINUTES_PER_DAY * 60_000)
  return parsedDays.has(isoWeekday(yesterday)) && nowMinutes < end - MINUTES_PER_DAY
}

/**
 * A human-readable explanation of an unusable time or weekday setting, or null when both parse.
 * The worker logs it and skips the day instead of crashing.
 */
export function reminderConfigWarning(time: string, days: string): string | null {
  const problems: string[] = []
  if (!parseReminderTime(time)) {
    problems.push(`提醒时间「${time}」不是合法的 24 小时制 HH:MM，已跳过今天的提醒。`)
  }
  if (!parseReminderDays(days)) {
    problems.push(`提醒星期「${days}」不是合法的 1-7 逗号分隔列表，已跳过今天的提醒。`)
  }
  return problems.length > 0 ? problems.join(' ') : null
}

/**
 * A work item is overdue once its plan deadline has passed. A date-only deadline means the end of
 * that local day, so an item due today is not reported overdue at 09:00.
 */
export function isDeadlineOverdue(deadline: string | null | undefined, now: number): boolean {
  const text = typeof deadline === 'string' ? deadline.trim() : ''
  if (!text) return false

  const dateOnly = DATE_ONLY.exec(text)
  if (dateOnly) {
    const endOfDay = new Date(
      Number(dateOnly[1]),
      Number(dateOnly[2]) - 1,
      Number(dateOnly[3]),
      23,
      59,
      59,
      999
    ).getTime()
    return Number.isFinite(endOfDay) && now > endOfDay
  }

  const parsed = Date.parse(text)
  return Number.isFinite(parsed) && now > parsed
}

/** The notification body; falls back to a neutral prompt when the counts could not be read. */
export function buildReminderBody(stats: ReminderStats | null): string {
  if (!stats) {
    return '要下班了，记得确认今天的 Gitee 工作项进度，避免逾期。'
  }
  if (stats.open === 0) {
    return '要下班了，今天的 Gitee 工作项都已完成，辛苦了。'
  }
  if (stats.overdue > 0) {
    return `要下班了，记得确认今天的 Gitee 工作项进度：还有 ${stats.open} 项未完成，其中 ${stats.overdue} 项已逾期。`
  }
  return `要下班了，记得确认今天的 Gitee 工作项进度：还有 ${stats.open} 项未完成。`
}
