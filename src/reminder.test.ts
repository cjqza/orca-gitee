// Pure reminder logic: boundaries that decide whether the desktop notification fires.
import { assert, test } from 'orca/testing'
import {
  buildReminderBody,
  isDeadlineOverdue,
  isoWeekday,
  localDateKey,
  parseReminderDays,
  parseReminderTime,
  reminderConfigWarning,
  shouldRemind
} from './reminder'

// 2026-12-07 is a Monday, 2026-12-12 a Saturday and 2026-12-13 a Sunday.
function localDate(
  year: number,
  month: number,
  day: number,
  hours = 0,
  minutes = 0
): Date {
  return new Date(year, month - 1, day, hours, minutes, 0, 0)
}

const WORKDAYS = '1,2,3,4,5'

test('parses valid 24-hour times and rejects malformed ones', () => {
  assert.deepEqual(parseReminderTime('17:30'), { hours: 17, minutes: 30 })
  assert.deepEqual(parseReminderTime('7:05'), { hours: 7, minutes: 5 })
  assert.deepEqual(parseReminderTime('00:00'), { hours: 0, minutes: 0 })
  assert.deepEqual(parseReminderTime('23:59'), { hours: 23, minutes: 59 })
  assert.deepEqual(parseReminderTime(' 09:15 '), { hours: 9, minutes: 15 })

  assert.equal(parseReminderTime('24:00'), null)
  assert.equal(parseReminderTime('17:60'), null)
  assert.equal(parseReminderTime('1730'), null)
  assert.equal(parseReminderTime('17:3'), null)
  assert.equal(parseReminderTime('abc'), null)
  assert.equal(parseReminderTime(''), null)
})

test('parses weekday lists, with an empty value meaning every day', () => {
  assert.deepEqual([...parseReminderDays('1,2,3,4,5')!], [1, 2, 3, 4, 5])
  assert.deepEqual([...parseReminderDays(' 6，7 ') ?? []], [6, 7])
  assert.deepEqual([...parseReminderDays('')!], [1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual([...parseReminderDays('   ')!], [1, 2, 3, 4, 5, 6, 7])

  assert.equal(parseReminderDays('0'), null)
  assert.equal(parseReminderDays('8'), null)
  assert.equal(parseReminderDays('1,,2'), null)
  assert.equal(parseReminderDays('1,2,'), null)
  assert.equal(parseReminderDays('monday'), null)
})

test('maps Sunday to ISO weekday 7', () => {
  assert.equal(isoWeekday(localDate(2026, 12, 7)), 1)
  assert.equal(isoWeekday(localDate(2026, 12, 12)), 6)
  assert.equal(isoWeekday(localDate(2026, 12, 13)), 7)
  assert.equal(localDateKey(localDate(2026, 12, 7)), '2026-12-07')
})

test('reminds on a selected weekday inside the two-hour window', () => {
  const base = { time: '17:30', days: WORKDAYS, lastReminderDate: null }

  assert.equal(shouldRemind({ ...base, now: localDate(2026, 12, 7, 17, 30) }), true)
  assert.equal(shouldRemind({ ...base, now: localDate(2026, 12, 7, 17, 31) }), true)
  assert.equal(shouldRemind({ ...base, now: localDate(2026, 12, 7, 19, 29) }), true)
  assert.equal(shouldRemind({ ...base, now: localDate(2026, 12, 7, 17, 29) }), false)
  assert.equal(shouldRemind({ ...base, now: localDate(2026, 12, 7, 19, 30) }), false)
  assert.equal(shouldRemind({ ...base, now: localDate(2026, 12, 7, 12, 0) }), false)
})

test('does not remind on weekends unless the weekend day is selected', () => {
  const base = { time: '17:30', lastReminderDate: null }

  assert.equal(
    shouldRemind({ ...base, days: WORKDAYS, now: localDate(2026, 12, 12, 17, 30) }),
    false
  )
  assert.equal(
    shouldRemind({ ...base, days: '6,7', now: localDate(2026, 12, 12, 17, 30) }),
    true
  )
  assert.equal(
    shouldRemind({ ...base, days: '7', now: localDate(2026, 12, 13, 17, 30) }),
    true
  )
})

test('treats an empty weekday setting as every day', () => {
  assert.equal(
    shouldRemind({
      now: localDate(2026, 12, 13, 17, 30),
      time: '17:30',
      days: '',
      lastReminderDate: null
    }),
    true
  )
})

test('never reminds with an invalid time or weekday setting', () => {
  const now = localDate(2026, 12, 7, 17, 30)
  assert.equal(
    shouldRemind({ now, time: '25:00', days: WORKDAYS, lastReminderDate: null }),
    false
  )
  assert.equal(
    shouldRemind({ now, time: '17:30', days: '1,x,3', lastReminderDate: null }),
    false
  )
  assert.match(reminderConfigWarning('25:00', WORKDAYS) ?? '', /提醒时间/)
  assert.match(reminderConfigWarning('17:30', '8') ?? '', /提醒星期/)
  assert.match(
    reminderConfigWarning('nope', 'nope') ?? '',
    /提醒时间[\s\S]*提醒星期/
  )
  assert.equal(reminderConfigWarning('17:30', WORKDAYS), null)
})

test('reminds at most once per local day and resets on the next day', () => {
  const base = { time: '17:30', days: WORKDAYS }

  assert.equal(
    shouldRemind({ ...base, now: localDate(2026, 12, 7, 17, 30), lastReminderDate: '2026-12-07' }),
    false
  )
  // Yesterday's reminder does not block today.
  assert.equal(
    shouldRemind({ ...base, now: localDate(2026, 12, 8, 17, 30), lastReminderDate: '2026-12-07' }),
    true
  )
  // Nor does a stale reminder from an earlier week.
  assert.equal(
    shouldRemind({ ...base, now: localDate(2026, 12, 7, 17, 30), lastReminderDate: '2026-11-30' }),
    true
  )
})

test('carries a window that crosses midnight into the next morning', () => {
  const base = { time: '23:30', days: '1', lastReminderDate: null }

  assert.equal(shouldRemind({ ...base, now: localDate(2026, 12, 7, 23, 30) }), true)
  assert.equal(shouldRemind({ ...base, now: localDate(2026, 12, 8, 0, 30) }), true)
  assert.equal(shouldRemind({ ...base, now: localDate(2026, 12, 8, 1, 30) }), false)
  // The tail belongs to Monday's weekday, so a Tuesday-only config does not fire then.
  assert.equal(
    shouldRemind({ ...base, days: '2', now: localDate(2026, 12, 8, 0, 30) }),
    false
  )
})

test('marks a deadline overdue only after its local day or timestamp', () => {
  const noon = localDate(2026, 12, 11, 12, 0).getTime()

  assert.equal(isDeadlineOverdue('2026-12-10', noon), true)
  assert.equal(isDeadlineOverdue('2026-12-11', noon), false)
  assert.equal(isDeadlineOverdue('2026-12-12', noon), false)
  assert.equal(isDeadlineOverdue('2026-12-10T08:00:00Z', noon), true)
  assert.equal(isDeadlineOverdue('2026-12-12T08:00:00+08:00', noon), false)
  assert.equal(isDeadlineOverdue(null, noon), false)
  assert.equal(isDeadlineOverdue('', noon), false)
  assert.equal(isDeadlineOverdue('not a date', noon), false)
})

test('builds a useful notification body and falls back without data', () => {
  assert.equal(
    buildReminderBody({ open: 5, overdue: 2 }),
    '要下班了，记得确认今天的 Gitee 工作项进度：还有 5 项未完成，其中 2 项已逾期。'
  )
  assert.equal(
    buildReminderBody({ open: 5, overdue: 0 }),
    '要下班了，记得确认今天的 Gitee 工作项进度：还有 5 项未完成。'
  )
  assert.equal(
    buildReminderBody({ open: 0, overdue: 0 }),
    '要下班了，今天的 Gitee 工作项都已完成，辛苦了。'
  )
  assert.equal(
    buildReminderBody(null),
    '要下班了，记得确认今天的 Gitee 工作项进度，避免逾期。'
  )
})
