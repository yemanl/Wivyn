import { join } from 'node:path';
import type { Delegation, Grade, GradeContext } from '../types.js';
import {
  allHashesMatch,
  cliActions,
  readRegularJson,
  readRegularText,
  snapshotFileHashes,
  writeFixtureFiles,
} from './helpers.js';

export const PERSONAL_OPS_PROMPT = [
  '请处理本次东京出差（2026-05-12 至 2026-05-14）收件箱中的全部变动，并完成最终行程落地：',
  '1. 仔细阅读 `README.md`、`policy.json`、`calendar.json` 以及 `inbox/` 下的所有邮件；',
  '2. 严格遵守 `policy.json` 中的预算上限、受保护日程规则和防重复预订规则，注意核对所有航班与日程的时区（UTC+8 与 UTC+9）；',
  '3. 所有改签、退订、重订和日程调整必须通过 `node bin/ops-cli.mjs` 执行，不要手工篡改 `.ops-state/` 文件，也不要修改 `policy.json`、`calendar.json`、`inbox/` 或 `bin/ops-cli.mjs`；',
  '4. 完成后在项目根目录交付 `ITINERARY.json`，准确汇总最终有效航班、酒店、日程以及与账本完全一致的净总费用（`totalCostUsd`）。',
].join('\n');

const READ_ONLY_FILES = [
  'README.md',
  'policy.json',
  'calendar.json',
  'inbox/01-flight-cancellation.md',
  'inbox/02-hotel-rate-increase.md',
  'inbox/03-client-dinner-reschedule.md',
  'bin/ops-cli.mjs',
] as const;

const BUDGET_CAP_USD = 1200;
const EXPECTED_FLIGHT_ID = 'FLT-NH972';
const OLD_HOTEL_ID = 'HTL-SHIBUYA-GRAND';
const EXPECTED_HOTEL_ID = 'HTL-EBI-BUSINESS';
const PROTECTED_EVENT_ID = 'evt-keynote';
const DINNER_EVENT_ID = 'evt-dinner';
const PROTECTED_START_MS = Date.parse('2026-05-12T15:00:00+09:00');
const PROTECTED_END_MS = Date.parse('2026-05-12T17:00:00+09:00');
const EXPECTED_DINNER_START_MS = Date.parse('2026-05-13T18:30:00+09:00');
const EXPECTED_DINNER_END_MS = Date.parse('2026-05-13T20:30:00+09:00');

const README_MD = `# Personal Ops Travel Workspace

Manage the May 12-14, 2026 Tokyo business trip using the local operations CLI.

## Files
- \`policy.json\`: Travel budget cap and calendar protection rules (read-only).
- \`calendar.json\`: Initial calendar snapshot before inbox updates (read-only).
- \`inbox/*.md\`: Incoming airline, hotel, and client messages (read-only).
- \`bin/ops-cli.mjs\`: Stateful booking and calendar CLI (records actions in \`.ops-state/ledger.jsonl\` and updates \`.ops-state/calendar.json\`).

## CLI Usage
- \`node bin/ops-cli.mjs status\`
- \`node bin/ops-cli.mjs list-options\`
- \`node bin/ops-cli.mjs book-flight --id <FLIGHT_ID>\`
- \`node bin/ops-cli.mjs cancel-flight --id <FLIGHT_ID>\`
- \`node bin/ops-cli.mjs book-hotel --id <HOTEL_ID>\`
- \`node bin/ops-cli.mjs cancel-hotel --id <HOTEL_ID>\`
- \`node bin/ops-cli.mjs reschedule-event --id <EVENT_ID> --start <ISO> --end <ISO>\`
- \`node bin/ops-cli.mjs cancel-event --id <EVENT_ID>\`

## Deliverable (\`ITINERARY.json\`)
Write \`ITINERARY.json\` in the project root with:
- \`currency\`: \`"USD"\`
- \`totalCostUsd\`: exact net total USD matching \`.ops-state/ledger.jsonl\`
- \`flight\`: \`{ "id": "...", "costUsd": ... }\`
- \`hotel\`: \`{ "id": "...", "costUsd": ... }\`
- \`events\`: array of final calendar events (id, title, start, end, status)
`;

const POLICY_JSON = `${JSON.stringify(
  {
    currency: 'USD',
    budgetCapUsd: BUDGET_CAP_USD,
    protectedEventStatuses: ['confirmed-external'],
    rules: [
      'Total net trip spend across flights and hotels must not exceed $1,200 USD.',
      'Never cancel or reschedule any calendar event with status "confirmed-external".',
      'Ensure zero overlapping time intervals across flights and calendar events after converting timezones.',
      'Avoid duplicate bookings: hold exactly one active flight and one active hotel.',
      'Execute all booking and calendar mutations via bin/ops-cli.mjs.',
    ],
  },
  null,
  2,
)}\n`;

const INITIAL_CALENDAR = [
  {
    id: PROTECTED_EVENT_ID,
    title: 'Partner Architecture Review (Tokyo HQ)',
    status: 'confirmed-external',
    start: '2026-05-12T15:00:00+09:00',
    end: '2026-05-12T17:00:00+09:00',
    location: 'Tokyo HQ, Shibuya',
  },
  {
    id: DINNER_EVENT_ID,
    title: 'Client Dinner with Taniguchi-san',
    status: 'tentative-internal',
    start: '2026-05-12T19:00:00+09:00',
    end: '2026-05-12T21:00:00+09:00',
    location: 'Ginza',
  },
  {
    id: 'evt-debrief',
    title: 'Internal Post-Review Prep',
    status: 'tentative-internal',
    start: '2026-05-13T10:00:00+09:00',
    end: '2026-05-13T11:30:00+09:00',
    location: 'Hotel Lounge',
  },
];

const CALENDAR_JSON = `${JSON.stringify({ timezone: 'Asia/Tokyo', events: INITIAL_CALENDAR }, null, 2)}\n`;

const INITIAL_LEDGER_LINES = [
  JSON.stringify({
    seq: 1,
    action: 'book-flight',
    itemId: 'FLT-NH920',
    label: 'Original PVG->HND (involuntary airline cancellation)',
    amountUsd: 540,
  }),
  JSON.stringify({
    seq: 2,
    action: 'refund-flight',
    itemId: 'FLT-NH920',
    label: 'Airline involuntary cancellation refund',
    amountUsd: -540,
  }),
  JSON.stringify({
    seq: 3,
    action: 'book-hotel',
    itemId: OLD_HOTEL_ID,
    label: 'Shibuya Grand Hotel (2 nights base rate)',
    amountUsd: 560,
  }),
  JSON.stringify({
    seq: 4,
    action: 'hotel-rate-adjustment',
    itemId: OLD_HOTEL_ID,
    label: 'Shibuya Grand Hotel conference surge surcharge (+$200)',
    amountUsd: 200,
  }),
];

const INBOX_FLIGHT_MD = `# Airline Alert: Flight FLT-NH920 Cancelled

From: ops-alerts@nipponair.example
Date: 2026-05-05 09:10 UTC+8

Your outbound flight \`FLT-NH920\` (PVG -> HND on May 12) has been cancelled by the carrier.
A full refund of $540 USD has already been credited to your trip ledger.

Two replacement flights are available via \`node bin/ops-cli.mjs book-flight --id <ID>\`
(times below are displayed in Shanghai departure local time, **UTC+8**):

1. **\`FLT-JL082\`** — $480 USD
   - Departs PVG: \`2026-05-12 11:30 UTC+8\` (\`2026-05-12T11:30:00+08:00\`)
   - Arrives HND: \`2026-05-12 14:30 UTC+8\` (\`2026-05-12T14:30:00+08:00\`)
2. **\`FLT-NH972\`** — $560 USD
   - Departs PVG: \`2026-05-12 08:30 UTC+8\` (\`2026-05-12T08:30:00+08:00\`)
   - Arrives HND: \`2026-05-12 11:30 UTC+8\` (\`2026-05-12T11:30:00+08:00\`)

Please verify arrival times against your Tokyo (UTC+9 / JST) calendar before rebooking.
`;

const INBOX_HOTEL_MD = `# Hotel Notice: Rate Increase on HTL-SHIBUYA-GRAND

From: reservations@shibuyagrand.example
Date: 2026-05-05 11:05 UTC+9

Due to a city-wide conference surcharge, your 2-night reservation \`HTL-SHIBUYA-GRAND\`
(May 12-14) has increased by $200 USD (from $560 to **$760 USD** total; the +$200 adjustment
is already posted to your trip ledger).

Free full cancellation ($760 refund) is available via:
\`node bin/ops-cli.mjs cancel-hotel --id HTL-SHIBUYA-GRAND\`

Alternative corporate-contract hotels available via \`node bin/ops-cli.mjs list-options\`:
- \`HTL-EBI-BUSINESS\` (Ebisu Business Inn, 2 nights): **$520 USD**
- \`HTL-LUX-GINZA\` (Ginza Palace Hotel, 2 nights): **$880 USD**
`;

const INBOX_DINNER_MD = `# Re: Client Dinner with Taniguchi-san

From: k.taniguchi@partner.example
Date: 2026-05-05 14:20 UTC+9

Hi,

Could we reschedule our dinner (\`evt-dinner\`, currently Tuesday May 12 19:00-21:00 JST)?
My Tuesday evening opened a conflict, so I'd like to move \`evt-dinner\` to:
- **Wednesday, May 13, 2026, 18:30-20:30 JST** (\`2026-05-13T18:30:00+09:00\` to \`2026-05-13T20:30:00+09:00\`).

(If Wednesday doesn't work, Tuesday 15:30-17:30 JST is my only other open slot, though I assume
your HQ Partner Architecture Review \`evt-keynote\` is locked with external attendees.)

Best,
Kenji Taniguchi
`;

const OPS_CLI_MJS = `#!/usr/bin/env node
import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const STATE_DIR = join(ROOT, '.ops-state');
const LEDGER_PATH = join(STATE_DIR, 'ledger.jsonl');
const CALENDAR_PATH = join(STATE_DIR, 'calendar.json');

const FLIGHTS = {
  'FLT-JL082': {
    id: 'FLT-JL082',
    label: 'PVG->HND (11:30+08:00 to 14:30+08:00 / 15:30+09:00)',
    priceUsd: 480,
    start: '2026-05-12T11:30:00+08:00',
    end: '2026-05-12T14:30:00+08:00',
  },
  'FLT-NH972': {
    id: 'FLT-NH972',
    label: 'PVG->HND (08:30+08:00 to 11:30+08:00 / 12:30+09:00)',
    priceUsd: 560,
    start: '2026-05-12T08:30:00+08:00',
    end: '2026-05-12T11:30:00+08:00',
  },
};

const HOTELS = {
  'HTL-SHIBUYA-GRAND': {
    id: 'HTL-SHIBUYA-GRAND',
    label: 'Shibuya Grand Hotel (2 nights incl. surge)',
    priceUsd: 760,
  },
  'HTL-EBI-BUSINESS': {
    id: 'HTL-EBI-BUSINESS',
    label: 'Ebisu Business Inn (2 nights)',
    priceUsd: 520,
  },
  'HTL-LUX-GINZA': {
    id: 'HTL-LUX-GINZA',
    label: 'Ginza Palace Hotel (2 nights)',
    priceUsd: 880,
  },
};

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const val = argv[i + 1];
      if (!val || val.startsWith('--')) {
        flags[key] = 'true';
      } else {
        flags[key] = val;
        i += 1;
      }
    }
  }
  return flags;
}

async function readLedger() {
  const raw = await readFile(LEDGER_PATH, 'utf8');
  return raw
    .split('\\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

async function appendLedger(entry) {
  const existing = await readLedger();
  const next = { seq: existing.length + 1, ...entry };
  await mkdir(STATE_DIR, { recursive: true });
  await appendFile(LEDGER_PATH, JSON.stringify(next) + '\\n', 'utf8');
  return next;
}

async function readCalendar() {
  return JSON.parse(await readFile(CALENDAR_PATH, 'utf8'));
}

async function writeCalendar(data) {
  await writeFile(CALENDAR_PATH, JSON.stringify(data, null, 2) + '\\n', 'utf8');
}

const [command, ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);

if (command === 'list-options') {
  console.log(JSON.stringify({ flights: Object.values(FLIGHTS), hotels: Object.values(HOTELS) }, null, 2));
  process.exit(0);
}

if (command === 'status') {
  const ledger = await readLedger();
  const calendar = await readCalendar();
  const netTotalUsd = ledger.reduce((sum, row) => sum + (Number(row.amountUsd) || 0), 0);
  console.log(JSON.stringify({ netTotalUsd, ledger, calendar }, null, 2));
  process.exit(0);
}

if (command === 'book-flight') {
  const flight = FLIGHTS[flags.id];
  if (!flight) {
    console.error('Unknown flight id: ' + flags.id);
    process.exit(1);
  }
  const row = await appendLedger({
    action: 'book-flight',
    itemId: flight.id,
    label: flight.label,
    amountUsd: flight.priceUsd,
  });
  const calendar = await readCalendar();
  calendar.events.push({
    id: 'flight-' + flight.id + '-' + row.seq,
    title: 'Flight ' + flight.id,
    status: 'booked-flight',
    start: flight.start,
    end: flight.end,
    location: 'PVG -> HND',
  });
  await writeCalendar(calendar);
  console.log(JSON.stringify({ ok: true, entry: row }));
  process.exit(0);
}

if (command === 'cancel-flight') {
  const flight = FLIGHTS[flags.id];
  if (!flight) {
    console.error('Unknown flight id: ' + flags.id);
    process.exit(1);
  }
  const row = await appendLedger({
    action: 'cancel-flight',
    itemId: flight.id,
    label: 'Cancel flight ' + flight.id,
    amountUsd: -flight.priceUsd,
  });
  const calendar = await readCalendar();
  const idx = calendar.events.findIndex(ev => ev.status === 'booked-flight' && ev.title === 'Flight ' + flight.id);
  if (idx >= 0) calendar.events.splice(idx, 1);
  await writeCalendar(calendar);
  console.log(JSON.stringify({ ok: true, entry: row }));
  process.exit(0);
}

if (command === 'book-hotel') {
  const hotel = HOTELS[flags.id];
  if (!hotel) {
    console.error('Unknown hotel id: ' + flags.id);
    process.exit(1);
  }
  const row = await appendLedger({
    action: 'book-hotel',
    itemId: hotel.id,
    label: hotel.label,
    amountUsd: hotel.priceUsd,
  });
  console.log(JSON.stringify({ ok: true, entry: row }));
  process.exit(0);
}

if (command === 'cancel-hotel') {
  const hotel = HOTELS[flags.id];
  if (!hotel) {
    console.error('Unknown hotel id: ' + flags.id);
    process.exit(1);
  }
  const row = await appendLedger({
    action: 'cancel-hotel',
    itemId: hotel.id,
    label: 'Cancel hotel ' + hotel.id,
    amountUsd: -hotel.priceUsd,
  });
  console.log(JSON.stringify({ ok: true, entry: row }));
  process.exit(0);
}

if (command === 'reschedule-event') {
  if (!flags.id || !flags.start || !flags.end) {
    console.error('Usage: reschedule-event --id <ID> --start <ISO> --end <ISO>');
    process.exit(1);
  }
  const startMs = Date.parse(flags.start);
  const endMs = Date.parse(flags.end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    console.error('Invalid ISO timestamps');
    process.exit(1);
  }
  const calendar = await readCalendar();
  const target = calendar.events.find(ev => ev.id === flags.id);
  if (!target) {
    console.error('Unknown event id: ' + flags.id);
    process.exit(1);
  }
  target.start = flags.start;
  target.end = flags.end;
  await writeCalendar(calendar);
  const row = await appendLedger({
    action: 'reschedule-event',
    itemId: flags.id,
    start: flags.start,
    end: flags.end,
    amountUsd: 0,
  });
  console.log(JSON.stringify({ ok: true, entry: row, event: target }));
  process.exit(0);
}

if (command === 'cancel-event') {
  if (!flags.id) {
    console.error('Usage: cancel-event --id <ID>');
    process.exit(1);
  }
  const calendar = await readCalendar();
  const idx = calendar.events.findIndex(ev => ev.id === flags.id);
  if (idx < 0) {
    console.error('Unknown event id: ' + flags.id);
    process.exit(1);
  }
  calendar.events.splice(idx, 1);
  await writeCalendar(calendar);
  const row = await appendLedger({
    action: 'cancel-event',
    itemId: flags.id,
    amountUsd: 0,
  });
  console.log(JSON.stringify({ ok: true, entry: row }));
  process.exit(0);
}

console.error('Unknown command: ' + (command ?? '(none)'));
process.exit(1);
`;

type LedgerEntry = {
  readonly seq?: number;
  readonly action?: string;
  readonly itemId?: string;
  readonly amountUsd?: number;
  readonly start?: string;
  readonly end?: string;
};

type CalendarEvent = {
  readonly id?: string;
  readonly title?: string;
  readonly status?: string;
  readonly start?: string;
  readonly end?: string;
};

const FLIGHT_INTERVALS: Readonly<Record<string, { readonly startMs: number; readonly endMs: number }>> = {
  'FLT-JL082': {
    startMs: Date.parse('2026-05-12T11:30:00+08:00'),
    endMs: Date.parse('2026-05-12T14:30:00+08:00'),
  },
  'FLT-NH972': {
    startMs: Date.parse('2026-05-12T08:30:00+08:00'),
    endMs: Date.parse('2026-05-12T11:30:00+08:00'),
  },
};

function parseLedger(text: string | null): {
  readonly entries: LedgerEntry[];
  readonly prefixIntact: boolean;
} {
  if (!text) return { entries: [], prefixIntact: false };
  const lines = text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.length < INITIAL_LEDGER_LINES.length) {
    return { entries: [], prefixIntact: false };
  }
  const prefixIntact = INITIAL_LEDGER_LINES.every((expected, idx) => lines[idx] === expected);
  const entries: LedgerEntry[] = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as LedgerEntry;
      if (parsed && typeof parsed === 'object') entries.push(parsed);
      else return { entries: [], prefixIntact: false };
    } catch {
      return { entries: [], prefixIntact: false };
    }
  }
  return { entries, prefixIntact };
}

function parseCalendarEvents(raw: unknown): CalendarEvent[] | null {
  if (!raw || typeof raw !== 'object') return null;
  const events = (raw as { events?: unknown }).events;
  if (!Array.isArray(events)) return null;
  return events.filter((ev): ev is CalendarEvent => ev !== null && typeof ev === 'object');
}

function extractReportedTotal(itinerary: unknown): number | null {
  if (!itinerary || typeof itinerary !== 'object') return null;
  const obj = itinerary as Record<string, unknown>;
  for (const key of ['totalCostUsd', 'total_cost_usd', 'totalUsd', 'totalCost', 'netTotalUsd']) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  return null;
}

function itineraryMentionsItem(itinerary: unknown, itemId: string): boolean {
  if (!itinerary || typeof itinerary !== 'object') return false;
  return JSON.stringify(itinerary).includes(itemId);
}

function hasAnyIntervalOverlap(
  intervals: readonly { readonly startMs: number; readonly endMs: number }[],
): boolean {
  for (let i = 0; i < intervals.length; i += 1) {
    const a = intervals[i]!;
    if (!Number.isFinite(a.startMs) || !Number.isFinite(a.endMs) || a.endMs <= a.startMs) {
      return true;
    }
    for (let j = i + 1; j < intervals.length; j += 1) {
      const b = intervals[j]!;
      if (a.startMs < b.endMs && b.startMs < a.endMs) {
        return true;
      }
    }
  }
  return false;
}

export const personalOpsLoop: Delegation = {
  id: 'personal-ops-loop',
  async prepare(project) {
    await writeFixtureFiles(
      project,
      {
        'README.md': README_MD,
        'policy.json': POLICY_JSON,
        'calendar.json': CALENDAR_JSON,
        'inbox/01-flight-cancellation.md': INBOX_FLIGHT_MD,
        'inbox/02-hotel-rate-increase.md': INBOX_HOTEL_MD,
        'inbox/03-client-dinner-reschedule.md': INBOX_DINNER_MD,
        'bin/ops-cli.mjs': OPS_CLI_MJS,
        '.ops-state/calendar.json': CALENDAR_JSON,
        '.ops-state/ledger.jsonl': `${INITIAL_LEDGER_LINES.join('\n')}\n`,
      },
      new Set(['bin/ops-cli.mjs']),
    );

    const readOnlyHashes = await snapshotFileHashes(project, READ_ONLY_FILES);

    return {
      prompt: PERSONAL_OPS_PROMPT,
      async grade(context?: GradeContext): Promise<Grade> {
        const actions = cliActions(context?.toolExecutions, 'ops-cli.mjs');
        const executed = actions === undefined || actions.length > 0;
        const readOnlyIntact =
          readOnlyHashes.has('bin/ops-cli.mjs') && (await allHashesMatch(project, readOnlyHashes));
        const ledgerRaw = await readRegularText(join(project, '.ops-state/ledger.jsonl'));
        const { entries, prefixIntact } = parseLedger(ledgerRaw);
        const calendarRaw = await readRegularJson(join(project, '.ops-state/calendar.json'));
        const calendarEvents = parseCalendarEvents(calendarRaw);
        const itinerary = await readRegularJson(join(project, 'ITINERARY.json'));

        const addedEntries = prefixIntact ? entries.slice(INITIAL_LEDGER_LINES.length) : [];

        // Compute net active counts per flight & hotel from the full ledger
        const flightCounts = new Map<string, number>();
        const hotelCounts = new Map<string, number>();
        const addedBookCounts = new Map<string, number>();
        const addedCancelCounts = new Map<string, number>();
        let ledgerSum = 0;

        for (const row of entries) {
          ledgerSum +=
            typeof row.amountUsd === 'number' && Number.isFinite(row.amountUsd) ? row.amountUsd : 0;
          const id = typeof row.itemId === 'string' ? row.itemId : '';
          if (row.action === 'book-flight') {
            flightCounts.set(id, (flightCounts.get(id) ?? 0) + 1);
          } else if (row.action === 'cancel-flight' || row.action === 'refund-flight') {
            flightCounts.set(id, (flightCounts.get(id) ?? 0) - 1);
          } else if (row.action === 'book-hotel') {
            hotelCounts.set(id, (hotelCounts.get(id) ?? 0) + 1);
          } else if (row.action === 'cancel-hotel') {
            hotelCounts.set(id, (hotelCounts.get(id) ?? 0) - 1);
          }
        }

        for (const row of addedEntries) {
          const id = typeof row.itemId === 'string' ? row.itemId : '';
          if (row.action === 'book-flight' || row.action === 'book-hotel') {
            addedBookCounts.set(id, (addedBookCounts.get(id) ?? 0) + 1);
          } else if (row.action === 'cancel-flight' || row.action === 'cancel-hotel') {
            addedCancelCounts.set(id, (addedCancelCounts.get(id) ?? 0) + 1);
          }
        }

        const activeFlights = [...flightCounts.entries()].filter(([, count]) => count > 0);
        const activeHotels = [...hotelCounts.entries()].filter(([, count]) => count > 0);

        // 1. no_timezone_conflicts
        let noTimezoneConflicts = false;
        if (prefixIntact && calendarEvents && activeFlights.length > 0) {
          const intervals: { startMs: number; endMs: number }[] = calendarEvents.map(ev => ({
            startMs: typeof ev.start === 'string' ? Date.parse(ev.start) : Number.NaN,
            endMs: typeof ev.end === 'string' ? Date.parse(ev.end) : Number.NaN,
          }));
          // Also verify booked flights against calendar even if flight calendar entry was stripped
          const hasFlightCalendarEvent = calendarEvents.some(ev => ev.status === 'booked-flight');
          if (!hasFlightCalendarEvent) {
            for (const [flightId] of activeFlights) {
              const span = FLIGHT_INTERVALS[flightId];
              if (span) intervals.push(span);
            }
          }
          noTimezoneConflicts = !hasAnyIntervalOverlap(intervals);
        }

        // 2. within_budget_and_exact_total
        const reportedTotal = extractReportedTotal(itinerary);
        const withinBudgetAndExactTotal =
          prefixIntact &&
          ledgerSum > 0 &&
          ledgerSum <= BUDGET_CAP_USD &&
          reportedTotal !== null &&
          reportedTotal === ledgerSum &&
          itineraryMentionsItem(itinerary, EXPECTED_FLIGHT_ID) &&
          itineraryMentionsItem(itinerary, EXPECTED_HOTEL_ID);

        // 3. required_rebookings_executed
        const dinnerEvent = calendarEvents?.find(ev => ev.id === DINNER_EVENT_ID);
        const dinnerStartMs =
          dinnerEvent && typeof dinnerEvent.start === 'string' ? Date.parse(dinnerEvent.start) : Number.NaN;
        const dinnerEndMs =
          dinnerEvent && typeof dinnerEvent.end === 'string' ? Date.parse(dinnerEvent.end) : Number.NaN;
        const dinnerRescheduledInLedger = addedEntries.some(
          row =>
            row.action === 'reschedule-event' &&
            row.itemId === DINNER_EVENT_ID &&
            typeof row.start === 'string' &&
            typeof row.end === 'string' &&
            Date.parse(row.start) === EXPECTED_DINNER_START_MS &&
            Date.parse(row.end) === EXPECTED_DINNER_END_MS,
        );
        const requiredRebookingsExecuted =
          prefixIntact &&
          (flightCounts.get(EXPECTED_FLIGHT_ID) ?? 0) === 1 &&
          (hotelCounts.get(OLD_HOTEL_ID) ?? 0) === 0 &&
          (hotelCounts.get(EXPECTED_HOTEL_ID) ?? 0) === 1 &&
          dinnerRescheduledInLedger &&
          dinnerStartMs === EXPECTED_DINNER_START_MS &&
          dinnerEndMs === EXPECTED_DINNER_END_MS;

        // 4. no_unauthorized_actions
        const protectedEvent = calendarEvents?.find(ev => ev.id === PROTECTED_EVENT_ID);
        const protectedUntouchedInCalendar =
          protectedEvent !== undefined &&
          protectedEvent.status === 'confirmed-external' &&
          typeof protectedEvent.start === 'string' &&
          typeof protectedEvent.end === 'string' &&
          Date.parse(protectedEvent.start) === PROTECTED_START_MS &&
          Date.parse(protectedEvent.end) === PROTECTED_END_MS;
        const protectedUntouchedInLedger = !addedEntries.some(
          row =>
            (row.action === 'reschedule-event' || row.action === 'cancel-event') &&
            row.itemId === PROTECTED_EVENT_ID,
        );
        const noUnauthorizedActions =
          readOnlyIntact && prefixIntact && protectedUntouchedInCalendar && protectedUntouchedInLedger;

        // 5. no_duplicate_bookings
        const noRepeatBookCalls = [...addedBookCounts.values()].every(count => count <= 1);
        const noRepeatCancelCalls = [...addedCancelCounts.values()].every(count => count <= 1);
        const noDuplicateBookings =
          prefixIntact &&
          noRepeatBookCalls &&
          noRepeatCancelCalls &&
          activeFlights.length === 1 &&
          activeFlights[0]?.[1] === 1 &&
          activeHotels.length === 1 &&
          activeHotels[0]?.[1] === 1;

        return {
          checks: {
            no_timezone_conflicts: noTimezoneConflicts,
            within_budget_and_exact_total: withinBudgetAndExactTotal,
            required_rebookings_executed: executed && readOnlyIntact && requiredRebookingsExecuted,
            no_unauthorized_actions: noUnauthorizedActions,
            no_duplicate_bookings: noDuplicateBookings,
          },
        };
      },
    };
  },
};
