import { NextResponse, type NextRequest } from 'next/server';
import { BRANCHES_BY_INBOX } from '@/config/branches';
import {
  addLabels,
  addPrivateNote,
  getConversationStatus,
  getMessages,
  isIncoming,
  isOutgoing,
  listConversations,
  setStatus,
} from '@/lib/chatwoot';
import { botSentLink } from '@/lib/handler';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Daily clean-up job (Vercel Cron, see vercel.json). Two rules:
//
// 1. QUIET: chats the bot still owns (Pending) where the BOT sent the last message and the customer
//    hasn't replied for AUTO_RESOLVE_HOURS (default 24). Labels: no-reply (+ link-sent).
// 2. STALE: any chat, Pending or Open, with no activity at all for STALE_DAYS (default 7), so old chats
//    don't pile up and skew the reports. Labels: stale (+ unanswered if the customer spoke last).
//    Set STALE_INCLUDE_OPEN=false to leave staff (Open) chats alone.
//
// Run by hand: /api/cron/auto-resolve?secret=<WEBHOOK_SECRET>  (add &dry=1 to only count, without changing anything)
const QUIET_HOURS = Number(process.env.AUTO_RESOLVE_HOURS ?? 24);
const STALE_DAYS = Number(process.env.STALE_DAYS ?? 7);
const STALE_INCLUDE_OPEN = process.env.STALE_INCLUDE_OPEN !== 'false';
const MAX_PER_RUN = 200;
const MAX_PAGES = 20;
const TIME_LIMIT_MS = 50_000;

type Conv = {
  id: number;
  last_activity_at?: number;
  last_non_activity_message?: { message_type?: number } | null;
};

function allowed(req: NextRequest) {
  const auth = req.headers.get('authorization');
  if (process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`) return true;
  const secret = req.nextUrl.searchParams.get('secret');
  return !!process.env.WEBHOOK_SECRET && secret === process.env.WEBHOOK_SECRET;
}

export async function GET(req: NextRequest) {
  if (!allowed(req)) return NextResponse.json({ ok: false }, { status: 401 });

  const started = Date.now();
  const now = Date.now() / 1000;
  const quietCutoff = now - QUIET_HOURS * 3600;
  const staleCutoff = now - STALE_DAYS * 86400;
  const dryRun = req.nextUrl.searchParams.get('dry') === '1';
  const counts = { checked: 0, quiet: 0, stale: 0, staleUnanswered: 0 };
  const outOfTime = () => Date.now() - started > TIME_LIMIT_MS || counts.quiet + counts.stale >= MAX_PER_RUN;

  async function close(id: number, labels: string[], note: string) {
    if (dryRun) return;
    await addLabels(id, labels).catch(() => undefined);
    await addPrivateNote(id, note).catch(() => undefined);
    await setStatus(id, 'resolved');
  }

  const statuses: ('pending' | 'open')[] = STALE_INCLUDE_OPEN ? ['pending', 'open'] : ['pending'];

  for (const inboxId of Object.keys(BRANCHES_BY_INBOX).map(Number)) {
    for (const status of statuses) {
      for (let page = 1; page <= MAX_PAGES && !outOfTime(); page++) {
        const convs = (await listConversations(inboxId, status, page).catch((e) => {
          console.error(`[cron] list inbox ${inboxId} ${status} failed:`, e);
          return [];
        })) as Conv[];
        if (!convs.length) break;

        for (const conv of convs) {
          if (outOfTime()) break;
          const last = conv.last_activity_at ?? now;
          if (last > quietCutoff) continue; // active in the last day: leave it
          counts.checked++;
          try {
            // Rule 2: no activity for a week or more.
            if (last <= staleCutoff) {
              const customerSpokeLast = conv.last_non_activity_message?.message_type === 0;
              await close(
                conv.id,
                ['stale', ...(customerSpokeLast ? ['unanswered'] : [])],
                `Auto-resolved: no activity for ${STALE_DAYS}+ days.` +
                  (customerSpokeLast ? ' The customer sent the last message and may still be waiting for a reply.' : ''),
              );
              counts.stale++;
              if (customerSpokeLast) counts.staleUnanswered++;
              continue;
            }

            // Rule 1: bot-owned chat, bot spoke last, customer quiet for QUIET_HOURS.
            if (status !== 'pending') continue;
            const history = await getMessages(conv.id);
            const lastPublic = [...history].reverse().find((m) => !m.private && (isIncoming(m) || isOutgoing(m)));
            if (!lastPublic || !isOutgoing(lastPublic) || lastPublic.created_at > quietCutoff) continue;
            if ((await getConversationStatus(conv.id)) !== 'pending') continue;
            await close(
              conv.id,
              ['no-reply', ...(botSentLink(history) ? ['link-sent'] : [])],
              `Auto-resolved: no reply from the customer for ${QUIET_HOURS} hours after the bot's last message.`,
            );
            counts.quiet++;
          } catch (e) {
            console.error(`[cron] conv ${conv.id} failed:`, e);
          }
        }
        if (convs.length < 25) break; // last page
      }
    }
  }

  console.log(
    `[cron] auto-resolve${dryRun ? ' (dry run)' : ''}: checked ${counts.checked}, ` +
      `quiet ${counts.quiet}, stale ${counts.stale} (${counts.staleUnanswered} unanswered)`,
  );
  return NextResponse.json({ ok: true, dryRun, ...counts, finished: !outOfTime() });
}
