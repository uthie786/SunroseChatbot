import { NextResponse, type NextRequest } from 'next/server';
import { BRANCHES_BY_INBOX } from '@/config/branches';
import { addLabels, bulkUpdate, listConversations, setStatus } from '@/lib/chatwoot';

export const runtime = 'nodejs';
export const maxDuration = 300; // Vercel Pro allows up to 5 minutes; the job stops itself well before that

// Daily clean-up job (Vercel Cron, see vercel.json). Two rules:
//
// 1. QUIET: chats the bot still owns (Pending) where the bot sent the last message and the customer
//    hasn't replied for AUTO_RESOLVE_HOURS (default 24). Labels: no-reply (+ link-sent).
// 2. STALE: any chat, Pending or Open, with no activity at all for STALE_DAYS (default 7), so old chats
//    don't pile up and skew the reports. Labels: stale (+ unanswered if the customer spoke last).
//    Set STALE_INCLUDE_OPEN=false to leave staff (Open) chats alone.
//
// It first scans all inboxes (read-only), then closes everything it found with Chatwoot's bulk action,
// 100 chats per call, so even a backlog of thousands clears in a run or two.
// Run by hand: /api/cron/auto-resolve?secret=<WEBHOOK_SECRET>  (add &dry=1 to only count, without changing anything)
const QUIET_HOURS = Number(process.env.AUTO_RESOLVE_HOURS ?? 24);
const STALE_DAYS = Number(process.env.STALE_DAYS ?? 7);
const STALE_INCLUDE_OPEN = process.env.STALE_INCLUDE_OPEN !== 'false';
const MAX_PAGES = 80; // 25 chats per page
const SCAN_TIME_MS = 150_000; // stop scanning after 2.5 minutes
const TOTAL_TIME_MS = 240_000; // stop closing after 4 minutes
const BATCH = 100;

type Msg = { message_type?: number; created_at?: number; private?: boolean; content?: string | null };
type Conv = { id: number; last_activity_at?: number; last_non_activity_message?: Msg | null; messages?: Msg[] };

function allowed(req: NextRequest) {
  const auth = req.headers.get('authorization');
  if (process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`) return true;
  const secret = req.nextUrl.searchParams.get('secret');
  return !!process.env.WEBHOOK_SECRET && secret === process.env.WEBHOOK_SECRET;
}

// The last real (non-activity) message, from the list data, so we don't need a call per chat.
function lastMessage(conv: Conv): Msg | undefined {
  if (conv.last_non_activity_message) return conv.last_non_activity_message;
  const msgs = (conv.messages ?? []).filter((m) => m.message_type !== 2);
  return msgs[msgs.length - 1];
}

const SITE_LINK = /sunrose(wholesale)?\.co\.za\//i;

export async function GET(req: NextRequest) {
  if (!allowed(req)) return NextResponse.json({ ok: false }, { status: 401 });

  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const now = Date.now() / 1000;
  const quietCutoff = now - QUIET_HOURS * 3600;
  const staleCutoff = now - STALE_DAYS * 86400;
  const dryRun = req.nextUrl.searchParams.get('dry') === '1';

  // Groups of chats to close, by the labels they get.
  const groups: Record<string, { labels: string[]; ids: number[] }> = {
    quiet: { labels: ['no-reply'], ids: [] },
    quietLink: { labels: ['no-reply', 'link-sent'], ids: [] },
    stale: { labels: ['stale'], ids: [] },
    staleUnanswered: { labels: ['stale', 'unanswered'], ids: [] },
  };
  let scanned = 0;
  let scanComplete = true;

  // 1. Scan (read-only).
  const statuses: ('pending' | 'open')[] = STALE_INCLUDE_OPEN ? ['pending', 'open'] : ['pending'];
  scan: for (const inboxId of Object.keys(BRANCHES_BY_INBOX).map(Number)) {
    for (const status of statuses) {
      for (let page = 1; page <= MAX_PAGES; page++) {
        if (elapsed() > SCAN_TIME_MS) {
          scanComplete = false;
          break scan;
        }
        if (page > 1) await new Promise((r) => setTimeout(r, 250)); // go easy on Chatwoot's rate limit
        const convs = (await listConversations(inboxId, status, page).catch((e) => {
          console.error(`[cron] list inbox ${inboxId} ${status} p${page} failed:`, e);
          return [];
        })) as unknown as Conv[];
        if (!convs.length) break;
        scanned += convs.length;

        for (const conv of convs) {
          const last = conv.last_activity_at;
          if (!last || last > quietCutoff) continue; // active in the last day
          const msg = lastMessage(conv);

          if (last <= staleCutoff) {
            (msg?.message_type === 0 ? groups.staleUnanswered : groups.stale).ids.push(conv.id);
            continue;
          }
          // Quiet rule: bot-owned, bot (outgoing or template, not a private note) spoke last, a day ago or more.
          if (status !== 'pending' || !msg || msg.private) continue;
          if ((msg.message_type === 1 || msg.message_type === 3) && (msg.created_at ?? now) <= quietCutoff) {
            (SITE_LINK.test(msg.content ?? '') ? groups.quietLink : groups.quiet).ids.push(conv.id);
          }
        }
        if (convs.length < 25) break; // last page
      }
    }
  }

  // 2. Close them in bulk.
  let closed = 0;
  let bulkFailed = false;
  if (!dryRun) {
    for (const group of Object.values(groups)) {
      for (let i = 0; i < group.ids.length && elapsed() < TOTAL_TIME_MS; i += BATCH) {
        const ids = group.ids.slice(i, i + BATCH);
        try {
          await bulkUpdate(ids, { addLabels: group.labels, status: 'resolved' });
          closed += ids.length;
        } catch (e) {
          // Bulk not allowed for some reason: fall back to one by one, as many as time allows.
          if (!bulkFailed) console.error('[cron] bulk action failed, closing one by one:', e);
          bulkFailed = true;
          for (const id of ids) {
            if (elapsed() > TOTAL_TIME_MS) break;
            await addLabels(id, group.labels).catch(() => undefined);
            await setStatus(id, 'resolved').then(() => closed++).catch(() => undefined);
          }
        }
      }
    }
  }

  const result = {
    ok: true,
    dryRun,
    scanned,
    scanComplete,
    quiet: groups.quiet.ids.length + groups.quietLink.ids.length,
    stale: groups.stale.ids.length + groups.staleUnanswered.ids.length,
    staleUnanswered: groups.staleUnanswered.ids.length,
    closed,
    bulkFailed,
  };
  console.log(`[cron] auto-resolve: ${JSON.stringify(result)}`);
  return NextResponse.json(result);
}
