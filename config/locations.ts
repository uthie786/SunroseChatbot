// Branch addresses, phone numbers and map links.
// The bot adds these to the end of every handover message, so customers can visit or call.
// To change a number or address, edit it here (and in knowledge/shared.md so the AI quotes the same).

import type { BranchKey } from './branches';
import type { Category } from '@/lib/types';

export const LOCATION_KEYS = ['overport', 'springfield', 'maestro', 'johannesburg', 'pretoria', 'online'] as const;
export type LocationKey = (typeof LOCATION_KEYS)[number];

type Location = { title: string; lines: string[] };

const HOURS = 'Mon to Fri 8am to 5pm, Sat 8am to 2:30pm';

export const LOCATIONS: Record<LocationKey, Location> = {
  overport: {
    title: 'Sunrose Durban, Overport (commercial equipment)',
    lines: [
      '280 Felix Dlamini Rd, Overport, Durban',
      'Call 072 558 4250 or 061 719 1000',
      'Map: https://www.google.com/maps/search/?api=1&query=Sunrose+Online%2C+280+Felix+Dlamini+Rd%2C+Durban+4067',
    ],
  },
  springfield: {
    title: 'Sunrose Wholesalers, Springfield, Durban (hardware, building and decor)',
    lines: [
      '9 Maplefield Place, Springfield, Durban',
      'Call 073 451 6568 or 072 916 1786',
      'Map: https://www.google.com/maps/search/?api=1&query=Sunrose+Wholesalers%2C+9+Maplefield+Pl%2C+Durban+4051',
    ],
  },
  maestro: {
    title: 'Maestro Paints',
    lines: [
      '9 Maplefield Place, Umgeni Business Park, Durban',
      'Call or WhatsApp 084 909 1786',
      'info@sunrosewholesale.co.za',
      'Products: https://maestropaint.co.za/collections/all',
      'Map: https://www.google.com/maps/search/?api=1&query=9+Maplefield+Pl%2C+Umgeni+Business+Park%2C+Durban',
    ],
  },
  johannesburg: {
    title: 'Sunrose Johannesburg',
    lines: [
      '19 Modulus Road, Unit 7 Modulus, Ormonde, Johannesburg South',
      'Call 081 891 1862 or 064 387 2944',
      'Map: https://www.google.com/maps/search/?api=1&query=Sunrose+Online+Johannesburg%2C+19+Modulus+Road%2C+Johannesburg+2091',
    ],
  },
  pretoria: {
    title: 'Sunrose Pretoria',
    lines: [
      '96 Fascia Rd, Silvertondale, Pretoria',
      'Call 060 144 6390 or 075 191 4299',
      'Map: https://www.google.com/maps/search/?api=1&query=Sunrose+Online+PTA%2C+96+Fascia+Rd%2C+Tshwane+0184',
    ],
  },
  online: {
    title: 'Sunrose Online orders (we deliver nationwide)',
    lines: ['Call or WhatsApp 067 090 4774', 'Order online: sunrose.co.za'],
  },
};

// If the AI didn't choose, show the branch this chat belongs to.
// ---- Temporary closures (holidays etc.) ----
// While a branch is closed, the "visit or call" block shows the redirect branch instead, with a short notice.
// South African dates (YYYY-MM-DD), or date and time (YYYY-MM-DDTHH:MM) to close part-way through a day.
// until: null = until further notice. Delete an entry once it's over.
type Closure = { key: LocationKey; from: string; until: string | null; redirectTo: LocationKey; notice: string };

export const TEMP_CLOSURES: Closure[] = [
  {
    key: 'springfield',
    from: '2026-12-24',
    until: '2027-01-04', // first day open again (Monday 4 January 2027)
    redirectTo: 'overport',
    notice:
      'Please note: our Springfield branch (Sunrose Wholesalers) is closed for the holidays and reopens on Monday 4 January, so please order through our Overport branch until then. Online orders are still being processed.',
  },
  {
    key: 'maestro',
    from: '2026-12-24T11:00', // Maestro closes at 11am on 24 December
    until: '2027-01-04', // same premises as Springfield (9 Maplefield Place)
    redirectTo: 'overport',
    notice:
      'Please note: Maestro Paints (9 Maplefield Place) is closed for the holidays from 24 December at 11am and reopens on Monday 4 January, so please order through our Overport branch until then.',
  },
];

// Now in South Africa as "YYYY-MM-DDTHH:MM", so it compares with dates and date-times as text.
function nowSA(): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Johannesburg',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export function activeClosures(): Closure[] {
  const now = nowSA();
  return TEMP_CLOSURES.filter((c) => now >= c.from && (!c.until || now < c.until));
}

export function defaultLocations(branch: BranchKey, category?: Category): LocationKey[] {
  if (branch === 'johannesburg') return ['johannesburg'];
  if (branch === 'pretoria') return ['pretoria'];
  if (branch === 'maestro') return ['maestro']; // Maestro Paints line
  if (category === 'maestro') return ['maestro'];
  if (category === 'hardware') return ['springfield'];
  return ['overport'];
}

export function visitText(keys: LocationKey[], isOpen: boolean): string {
  // Swap any branch that's temporarily closed for its redirect branch.
  const closures = activeClosures();
  const notices: string[] = [];
  const swapped = keys.map((k) => {
    const c = closures.find((x) => x.key === k);
    if (!c) return k;
    notices.push(c.notice);
    return c.redirectTo;
  });
  const unique = [...new Set(swapped)].slice(0, 2);
  const showHours = !isOpen && !unique.every((k) => k === 'online');
  const blocks = unique.map((k) => [`*${LOCATIONS[k].title}*`, ...LOCATIONS[k].lines].join('\n'));
  return [
    ...[...new Set(notices)],
    'Prefer to visit or call?',
    ...blocks,
    showHours ? `Trading hours: ${HOURS}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
