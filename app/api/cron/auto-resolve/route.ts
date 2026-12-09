import { NextResponse, type NextRequest } from 'next/server';
import { BRANCHES_BY_INBOX } from '@/config/branches';
import {
  addLabels,
  addPrivateNote,
  getConversationStatus,
  getMessages,
  isIncoming,
  isOutgoing,
  listPendingConversations,
  setStatus,
} from '@/lib/chatwoot';
import { botSentLink } from '@/lib/handler';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Auto-resolve job: closes chats that the bot still owns (Pending) where the bot sent the last message
// and the customer hasn't replied for QUIET_HOURS. Staff-owned (Open) chats are never touched.
// Runs on Vercel Cron (see vercel.json). Can also be run by hand: /api/cron/auto-resolve?secret=<WEBHOOK_SECRET>
const QUIET_HOURS = Number(process.env.AUTO_RESOLVE_HOURS ?? 24);
const MAX_PER_RUN = 150;
const MAX_PAGES = 5;

function allowed(req: NextRequest) {
  const auth = req.headers.get('authorization');
  if (process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`) return true;
  const secret = req.nextUrl.searchParams.get('secret');
  return !!process.env.WEBHOOK_SECRET && secret === process.env.WEBHOOK_SECRET;
}

export async function GET(req: NextRequest) {
  if (!allowed(req)) return NextResponse.json({ ok: false }, { status: 401 });

  const started = Date.now();
  const cutoff = Date.now() / 1000 - QUIET_HOURS * 3600;
  const dryRun = req.nextUrl.searchParams.get('dry') === '1';
  let checked = 0;
  let resolved = 0;

  for (const inboxId of Object.keys(BRANCHES_BY_INBOX).map(Number)) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const convs = await listPendingConversations(inboxId, page).catch((e) => {
        console.error(`[cron] list inbox ${inboxId} failed:`, e);
        return [];
      });
      if (!convs.length) break;

      for (const conv of convs) {
        if (resolved >= MAX_PER_RUN || Date.now() - started > 50_000) break;
        if (conv.last_activity_at && conv.last_activity_at > cutoff) continue; // still recent
        checked++;
        try {
          const history = await getMessages(conv.id);
          const lastPublic = [...history].reverse().find((m) => !m.private && (isIncoming(m) || isOutgoing(m)));
          // Only when the BOT spoke last and the customer went quiet.
          if (!lastPublic || !isOutgoing(lastPublic) || lastPublic.created_at > cutoff) continue;
          if ((await getConversationStatus(conv.id)) !== 'pending') continue;

          if (!dryRun) {
            const labels = ['no-reply', ...(botSentLink(history) ? ['link-sent'] : [])];
            await addLabels(conv.id, labels).catch(() => undefined);
            await addPrivateNote(
              conv.id,
              `Auto-resolved: no reply from the customer for ${QUIET_HOURS} hours after the bot's last message.`,
            ).catch(() => undefined);
            await setStatus(conv.id, 'resolved');
          }
          resolved++;
        } catch (e) {
          console.error(`[cron] conv ${conv.id} failed:`, e);
        }
      }
      if (convs.length < 25) break; // last page
    }
  }

  console.log(`[cron] auto-resolve${dryRun ? ' (dry run)' : ''}: checked ${checked}, resolved ${resolved}`);
  return NextResponse.json({ ok: true, dryRun, checked, resolved });
}
