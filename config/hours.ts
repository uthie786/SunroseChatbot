// Trading hours, public holidays and festive/special days, in South African time.
// The bot uses this to know if a branch is OPEN or CLOSED right now and when it next opens.
//
// Different branches can have different special days (e.g. Maestro Paints closes earlier for the holidays).
// To change hours for a day, edit SPECIAL_DAYS. Dates are YYYY-MM-DD, times are 24h "HH:MM".

import type { BranchKey } from './branches';

type Day = { open: string; close: string } | 'closed';

// Normal week (0 = Sunday ... 6 = Saturday).
export const WEEKLY_HOURS: Record<number, Day> = {
  0: 'closed',
  1: { open: '08:00', close: '17:00' },
  2: { open: '08:00', close: '17:00' },
  3: { open: '08:00', close: '17:00' },
  4: { open: '08:00', close: '17:00' },
  5: { open: '08:00', close: '17:00' },
  6: { open: '08:00', close: '14:30' },
};

// South African public holidays: all branches closed (unless SPECIAL_DAYS says otherwise).
export const PUBLIC_HOLIDAYS: Record<string, string> = {
  '2026-01-01': "New Year's Day",
  '2026-03-21': 'Human Rights Day',
  '2026-04-03': 'Good Friday',
  '2026-04-06': 'Family Day',
  '2026-04-27': 'Freedom Day',
  '2026-05-01': "Workers' Day",
  '2026-06-16': 'Youth Day',
  '2026-08-10': "National Women's Day (observed)",
  '2026-09-24': 'Heritage Day',
  '2026-12-16': 'Day of Reconciliation',
  '2026-12-25': 'Christmas Day',
  '2026-12-26': 'Day of Goodwill',
  '2027-01-01': "New Year's Day",
  '2027-03-22': 'Human Rights Day (observed)',
  '2027-03-26': 'Good Friday',
  '2027-03-29': 'Family Day',
  '2027-04-27': 'Freedom Day',
  '2027-06-16': 'Youth Day',
  '2027-08-09': "National Women's Day",
  '2027-09-24': 'Heritage Day',
  '2027-12-16': 'Day of Reconciliation',
  '2027-12-27': 'Day of Goodwill (observed)',
};

// Festive season 2026/27 (from Sunrose's and Maestro's festive trading hours posters).
const SUNROSE_FESTIVE: Record<string, Day> = {
  '2026-12-24': { open: '08:00', close: '14:30' },
  '2026-12-25': 'closed',
  '2026-12-26': 'closed',
  '2026-12-27': 'closed',
  '2026-12-28': { open: '08:00', close: '16:00' },
  '2026-12-29': { open: '08:00', close: '16:00' },
  '2026-12-30': { open: '08:00', close: '16:00' },
  '2026-12-31': { open: '08:00', close: '14:30' },
  '2027-01-01': 'closed',
  '2027-01-02': 'closed',
  '2027-01-03': 'closed',
};

const MAESTRO_FESTIVE: Record<string, Day> = {
  '2026-12-24': { open: '08:00', close: '11:00' },
  ...Object.fromEntries(
    ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31',
      '2027-01-01', '2027-01-02', '2027-01-03'].map((d) => [d, 'closed' as Day]),
  ),
};

// Special days per branch. Durban here means the Overport branch (Springfield's closure is in config/locations.ts).
export const SPECIAL_DAYS: Record<BranchKey, Record<string, Day>> = {
  durban: SUNROSE_FESTIVE,
  johannesburg: SUNROSE_FESTIVE,
  pretoria: SUNROSE_FESTIVE,
  maestro: MAESTRO_FESTIVE,
};

export type BusinessStatus = {
  isOpen: boolean;
  nowText: string; // e.g. "Tuesday 22 December 2026, 12:38"
  reason?: string; // why closed, e.g. "Christmas Day" or "festive season"
  closesText?: string; // e.g. "at 5pm" (when open)
  nextOpenText: string; // e.g. "tomorrow at 8am" or "on Monday 4 January at 8am"
  todayHours: string; // e.g. "8am to 4pm (festive hours)" or "closed"
};

// ---- helpers ----

const TZ = 'Africa/Johannesburg';

function saParts(d: Date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  const date = `${p.year}-${p.month}-${p.day}`;
  const minutes = Number(p.hour) * 60 + Number(p.minute);
  return { date, minutes, hhmm: `${p.hour}:${p.minute}` };
}

function addDays(date: string, n: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function weekday(date: string) {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

function toMin(t: string) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

function niceTime(t: string) {
  const [h, m] = t.split(':').map(Number);
  const suffix = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, '0')}${suffix}` : `${h12}${suffix}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// "Monday 4 January" (or with the year)
function niceDate(date: string, withYear = false) {
  const [y, m, d] = date.split('-').map(Number);
  return `${DAYS[weekday(date)]} ${d} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ''}`;
}

function scheduleFor(date: string, branch: BranchKey): { day: Day; special: boolean; holiday?: string } {
  const special = SPECIAL_DAYS[branch]?.[date];
  if (special) return { day: special, special: true, holiday: PUBLIC_HOLIDAYS[date] };
  if (PUBLIC_HOLIDAYS[date]) return { day: 'closed', special: false, holiday: PUBLIC_HOLIDAYS[date] };
  return { day: WEEKLY_HOURS[weekday(date)], special: false };
}

// ---- main ----

export function getBusinessStatus(now: Date = new Date(), branch: BranchKey = 'durban'): BusinessStatus {
  const { date, minutes } = saParts(now);
  const today = scheduleFor(date, branch);
  const nowText = `${niceDate(date, true)}, ${saParts(now).hhmm}`;

  const todayHours =
    today.day === 'closed'
      ? `closed${today.holiday ? ` (${today.holiday})` : today.special ? ' (festive season)' : ''}`
      : `${niceTime(today.day.open)} to ${niceTime(today.day.close)}${today.special ? ' (festive hours)' : ''}`;

  const isOpen =
    today.day !== 'closed' && minutes >= toMin(today.day.open) && minutes < toMin(today.day.close);

  // Next opening time.
  let nextOpenText = 'on the next working day at 8am';
  if (!isOpen) {
    if (today.day !== 'closed' && minutes < toMin(today.day.open)) {
      nextOpenText = `today at ${niceTime(today.day.open)}`;
    } else {
      for (let i = 1; i <= 21; i++) {
        const d = addDays(date, i);
        const s = scheduleFor(d, branch);
        if (s.day !== 'closed') {
          nextOpenText = `${i === 1 ? 'tomorrow' : `on ${niceDate(d)}`} at ${niceTime(s.day.open)}`;
          break;
        }
      }
    }
  }

  let reason: string | undefined;
  if (!isOpen) {
    if (today.holiday) reason = today.holiday;
    else if (today.day === 'closed' && today.special) reason = 'closed for the festive season';
    else if (today.day === 'closed') reason = 'closed today';
    else reason = minutes < toMin(today.day.open) ? 'not open yet today' : 'closed for the day';
  }

  return {
    isOpen,
    nowText,
    reason,
    closesText: isOpen && today.day !== 'closed' ? `at ${niceTime(today.day.close)}` : undefined,
    nextOpenText,
    todayHours,
  };
}

export function businessStatusText(s: BusinessStatus): string {
  return [
    '## Right now',
    `- It is ${s.nowText} in South Africa.`,
    s.isOpen
      ? `- This branch is OPEN. Today's hours: ${s.todayHours}. It closes ${s.closesText}.`
      : `- This branch is CLOSED (${s.reason}). Today: ${s.todayHours}. It next opens ${s.nextOpenText}.`,
    '- Normal trading hours: Monday to Friday 8am to 5pm, Saturday 8am to 2:30pm, closed Sundays and public holidays.',
  ].join('\n');
}
