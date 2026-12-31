import { BRANCHES_BY_INBOX, type Branch } from '@/config/branches';
import { adContextText, findAdInConversation } from './ad';
import { findOrderInMessage, orderText } from './order';
import { businessStatusText, getBusinessStatus } from '@/config/hours';
import { defaultLocations, visitText } from '@/config/locations';
import {
  addLabels,
  addPrivateNote,
  assignAgent,
  assignTeam,
  getAdminUserId,
  getConversationInfo,
  getMessages,
  isIncoming,
  isOutgoing,
  sendReply,
  setPriority,
  setStatus,
  type CwMessage,
} from './chatwoot';
import { decide } from './claude';
import { buildSystemPrompt } from './knowledge';
import { mockDecide } from './mock';
import type { Decision, Turn } from './types';

const DEBOUNCE_MS = Number(process.env.DEBOUNCE_MS ?? 4000);
const MAX_TURNS = 20;
// Chats older than this are "returning" customers: the bot stays out and staff take them.
const MAX_CHAT_AGE_HOURS = Number(process.env.BOT_MAX_CHAT_AGE_HOURS ?? 12);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The shape of the Chatwoot webhook we use. Chatwoot sends more fields than this.
type ChatwootEvent = {
  event?: string;
  id?: number;
  content?: string | null;
  message_type?: string | number;
  private?: boolean;
  conversation?: { id?: number; status?: string; inbox_id?: number; additional_attributes?: unknown };
  inbox?: { id?: number };
  content_attributes?: unknown;
  additional_attributes?: unknown;
};

export async function handleEvent(body: ChatwootEvent) {
  // 1. Only new incoming customer messages.
  if (body.event !== 'message_created') return;
  if (!(body.message_type === 'incoming' || body.message_type === 0) || body.private) return;

  const conversationId = body.conversation?.id;
  const inboxId = body.inbox?.id ?? body.conversation?.inbox_id;
  if (!conversationId || !inboxId) return;

  // 2. Only inboxes listed in config/branches.ts.
  const branch = BRANCHES_BY_INBOX[inboxId];
  if (!branch) {
    console.log(`[bot] ignoring inbox ${inboxId} (not in config/branches.ts)`);
    return;
  }

  const log = (msg: string) => console.log(`[bot] conv ${conversationId} (${branch.key}): ${msg}`);

  // 3. Only while the bot owns the chat. "open" means a person has it.
  if (body.conversation?.status && body.conversation.status !== 'pending') {
    log(`status is ${body.conversation.status}, staying silent`);
    return;
  }

  try {
    // 4. Wait briefly so several quick messages get one reply.
    await sleep(DEBOUNCE_MS);

    const info = await getConversationInfo(conversationId);
    if (info.status && info.status !== 'pending') {
      log(`status changed to ${info.status} while waiting, staying silent`);
      return;
    }

    const history = await getMessages(conversationId);
    const lastIncoming = [...history].reverse().find(isIncoming);
    if (body.id && lastIncoming && lastIncoming.id !== body.id) {
      log('a newer customer message arrived, letting that one answer');
      return;
    }

    // Old chat that got a new message (e.g. reopened after being resolved):
    // the bot doesn't know the earlier context, so pass it straight to staff without replying.
    const createdAt = info.createdAt ?? history[0]?.created_at;
    if (createdAt && Date.now() / 1000 - createdAt > MAX_CHAT_AGE_HOURS * 3600) {
      await passToStaffSilently(conversationId, branch);
      log('returning customer (old chat), passed to staff without replying');
      return;
    }

    const hours = getBusinessStatus(new Date(), branch.key);

    // 5. Catalogue orders arrive with no text: turn the items into text the AI can read.
    let content = (body.content ?? '').trim();
    let catalogueOrder = '';
    if (!content) {
      const latestMsg = history.find((m) => m.id === body.id);
      const order = findOrderInMessage([
        body.content_attributes,
        body.additional_attributes,
        latestMsg?.content_attributes,
        latestMsg?.additional_attributes,
      ]);
      if (order) {
        catalogueOrder = orderText(order);
        content = catalogueOrder;
        log(`catalogue order with ${order.items.length} item(s)`);
      } else if (
        isUnsupported(body.content_attributes) ||
        isUnsupported(latestMsg?.content_attributes)
      ) {
        // WhatsApp coexistence: Meta often withholds a customer's FIRST message to the number
        // ("Message content unavailable", error 131060). Their next messages come through fine,
        // so let the AI greet them (or answer the ad they tapped) instead of handing over.
        content = UNAVAILABLE_NOTE;
        log('message content unavailable (WhatsApp coexistence), replying anyway');
      } else {
        // Shows us where Chatwoot keeps the details if a catalogue order is ever missed.
        log(
          'empty message, attributes: ' +
            JSON.stringify({
              content_attributes: body.content_attributes,
              additional_attributes: body.additional_attributes,
              message_content_attributes: latestMsg?.content_attributes,
              message_additional_attributes: latestMsg?.additional_attributes,
            }).slice(0, 1500),
        );
      }
    }

    // A photo or file sent together with a text question (e.g. a screenshot of the ad): answer the text
    // instead of handing over, and tell the AI there's also something it can't see.
    if (!content) {
      const recent = toTurns(history, '');
      const last = recent.at(-1);
      if (last && last.role === 'user' && last.content.trim()) {
        content = '[The customer also sent a photo, voice note or file, which you cannot see.]';
        log('media sent with a text question, answering the text');
      }
    }

    // Voice notes, photos and files on their own: the bot can't read them, so hand over.
    if (!content) {
      await handOver(conversationId, branch, {
        type: 'hand_over',
        reason: 'unsupported_media',
        category: 'other-product',
        summary: 'Customer sent a voice note, photo or file that the bot cannot read.',
        messageToCustomer: hours.isOpen
          ? 'Thanks! A Sunrose consultant will look at this and get back to you shortly.'
          : `Thanks! Our team is closed right now. A Sunrose consultant will look at this and reply ${hours.nextOpenText}.`,
      });
      log('media message, handed over');
      return;
    }

    // 6. Did they come from an ad? (Meta attaches the ad to their first message.)
    const ad = findAdInConversation([
      body.content_attributes,
      body.additional_attributes,
      body.conversation?.additional_attributes,
      ...history.flatMap((m) => [m.content_attributes, m.additional_attributes]),
    ]);
    if (ad) log(`came from an ad: ${ad.headline ?? ad.sourceUrl ?? 'no headline'}`);
    else if (history.filter(isIncoming).length <= 2) {
      // Helps us see where Chatwoot keeps ad details if detection ever misses one.
      const first = history.find(isIncoming);
      log(
        'no ad found. first message attributes: ' +
          JSON.stringify({
            content_attributes: first?.content_attributes,
            additional_attributes: first?.additional_attributes,
            conversation: body.conversation?.additional_attributes,
          }).slice(0, 1500),
      );
    }

    // 7. Ask the AI (or the mock) what to do.
    const turns = toTurns(history, content);
    if (catalogueOrder) {
      const last = turns.at(-1);
      if (last && last.role === 'user' && !last.content.includes(catalogueOrder)) last.content += `\n${catalogueOrder}`;
    }
    const rightNow = [businessStatusText(hours), adContextText(ad)].filter(Boolean).join('\n\n');
    let decision: Decision =
      process.env.BOT_MODE === 'live'
        ? await decide(buildSystemPrompt(branch), rightNow, turns)
        : mockDecide(turns, hours);

    // Don't hand over a buying enquiry on the bot's very first reply: help first (deal, link, online ordering),
    // so customers can buy straight away, especially after hours. Ask the AI once more with a nudge.
    const botHasReplied = history.some((m) => isOutgoing(m) && !m.private);
    if (
      process.env.BOT_MODE === 'live' &&
      decision.type === 'hand_over' &&
      !botHasReplied &&
      (decision.reason === 'lead' ||
        decision.reason === 'unsure' ||
        (decision.reason === 'unknown_deal' && !!ad)) // a Sunrose ad is never an unknown deal
    ) {
      log('first reply was a handover, asking the AI to help first');
      decision = await decide(buildSystemPrompt(branch), `${rightNow}\n\n${FIRST_REPLY_NUDGE(hours.isOpen)}`, turns);
    }

    // 7. Carry it out.
    if (decision.type === 'reply') {
      await sendReply(conversationId, decision.text);
      log('replied');
    } else if (decision.type === 'hand_over') {
      await handOver(conversationId, branch, decision);
      log(`handed over (${decision.reason}, ${decision.category})`);
    } else if (decision.type === 'resolve') {
      await resolveSelfServed(conversationId, history, decision.messageToCustomer, decision.reason);
      log('resolved: customer sorted (self-served)');
    } else {
      await closeJunk(conversationId);
      log('closed as junk');
    }
  } catch (err) {
    // 8. Anything fails: a person gets the chat. Never leave the customer hanging.
    console.error(`[bot] conv ${conversationId} error:`, err);
    await fallback(conversationId, branch).catch((e) =>
      console.error(`[bot] conv ${conversationId} fallback also failed:`, e),
    );
  }
}

// Chatwoot history -> alternating user/assistant turns for Claude.
function toTurns(history: CwMessage[], latest: string): Turn[] {
  const turns: Turn[] = [];
  for (const m of history) {
    const text = m.content?.trim();
    if (m.private || !text) continue;
    const role = isIncoming(m) ? 'user' : isOutgoing(m) ? 'assistant' : null;
    if (!role) continue; // activity messages etc.
    const prev = turns.at(-1);
    if (prev && prev.role === role) prev.content += `\n${text}`;
    else turns.push({ role, content: text });
  }

  // Claude needs the conversation to start and end with the customer.
  while (turns.length && turns[0].role !== 'user') turns.shift();
  if (!turns.length || turns.at(-1)?.role !== 'user') turns.push({ role: 'user', content: latest });

  let trimmed = turns.slice(-MAX_TURNS);
  while (trimmed.length && trimmed[0].role !== 'user') trimmed = trimmed.slice(1);
  return trimmed;
}

// Team first (so the whole branch sees it), then a specific login if one is set.
async function assignBranch(conversationId: number, branch: Branch) {
  if (branch.teamId) await assignTeam(conversationId, branch.teamId);
  if (branch.assigneeId === 'admin') {
    await assignAgent(conversationId, await getAdminUserId());
  } else if (branch.assigneeId) {
    await assignAgent(conversationId, branch.assigneeId);
  }
  if (!branch.teamId && !branch.assigneeId) {
    console.log(`[bot] conv ${conversationId}: no teamId/assigneeId for ${branch.key}, left unassigned`);
  }
}

// Status label(s) for each handover reason, plus the product label.
function labelsFor(d: Extract<Decision, { type: 'hand_over' }>): string[] {
  const byReason: Record<string, string[]> = {
    after_sales: ['after-sales'],
    order_status: ['order-status'],
    bulk_order: ['lead', 'bulk-order'],
    unknown_deal: ['lead', 'deal-check'],
  };
  return [...(byReason[d.reason] ?? ['lead']), d.category];
}

const FIRST_REPLY_NUDGE = (isOpen: boolean) =>
  [
    '## Important for this reply',
    "This is the customer's first message and you haven't replied yet. Do NOT hand over in this reply unless they asked for a person,",
    'have a complaint or a problem with an order. Instead help first:',
    '- Name the product or deal they asked about (from their message or the ad), with the price if the ad or the website gives it.',
    '- Start with the website link: use find_product (or the deal link in the knowledge) for that product or deal.',
    isOpen
      ? '- Say they can order online straight away, or a consultant can help them order.'
      : "- Say we're closed right now, but they can order online on the website any time, right now, and a consultant will reply when we open.",
    '- Ask ONE short question (e.g. delivery or collection, and their area, or if they want a consultant to quote).',
    `"I'd like a quote for <deal>" from an ad means they want the price and details: give them, don't hand over yet.`,
    'If the customer came from a Sunrose ad, the deal is real and current: use the price in the ad or their message. Never treat it as an unknown deal',
    'and never ask for a screenshot. If the website search finds no exact product, send the closest category link or the search_page_url.',
  ].join('\n');

async function handOver(
  conversationId: number,
  branch: Branch,
  d: Extract<Decision, { type: 'hand_over' }>,
) {
  // Lead for another branch (e.g. a Durban customer messaging the JHB number): that branch's staff handle it,
  // replying in this same chat. Only if that branch has a login to assign to.
  const target = d.handleBranch && d.handleBranch !== branch.key ? branchByKey(d.handleBranch) : undefined;
  const transfer = target && (target.assigneeId || target.teamId) ? target : undefined;
  const owner = transfer ?? branch;

  // Always end with where to visit or call (the AI picks the branch, otherwise the handling branch).
  const visit = visitText(
    d.visitBranches?.length ? d.visitBranches : defaultLocations(owner.key, d.category),
    getBusinessStatus(new Date(), owner.key).isOpen,
  );
  const st = getBusinessStatus(new Date(), owner.key);
  const message =
    d.messageToCustomer.trim() ||
    (st.isOpen
      ? 'Thanks! A Sunrose consultant will continue this chat shortly.'
      : `Thanks! We're closed right now, so a Sunrose consultant will reply ${st.nextOpenText}. You can also order online any time at sunrose.co.za.`);
  await sendReply(conversationId, `${message}\n\n${visit}`);

  await addLabels(conversationId, [...labelsFor(d), ...(transfer ? ['transfer'] : [])]).catch((e) =>
    console.error('[bot] labels failed:', e),
  );
  if (d.reason === 'bulk_order') {
    await setPriority(conversationId, 'high').catch((e) => console.error('[bot] priority failed:', e));
  }

  const note = [
    'Bot summary',
    `Reason: ${d.reason.replace(/_/g, ' ')}`,
    `Name: ${d.customerName || 'not given'}`,
    `Product: ${d.product || 'not given'}`,
    `Quantity: ${d.quantity || 'not given'}`,
    `Use: ${d.use || 'not given'}`,
    `Summary: ${d.summary}`,
    ...(transfer
      ? [
          '',
          `Transferred to ${transfer.name}: the customer messaged the ${branch.name} number but wants to buy from ${transfer.name}.`,
          'Reply here in this chat (the customer sees the same WhatsApp number they used).',
        ]
      : target
        ? ['', `Note: the customer wants ${target.name}, but that branch has no login yet, so ${branch.name} has the lead.`]
        : []),
  ].join('\n');
  await addPrivateNote(conversationId, note);

  await setStatus(conversationId, 'open');
  await assignBranch(conversationId, owner).catch((e) => console.error('[bot] assign failed:', e));
  if (transfer) console.log(`[bot] conv ${conversationId}: transferred from ${branch.key} to ${transfer.key}`);
}

// Branch settings by key, taken from the inbox list in config/branches.ts.
function branchByKey(key: string): Branch | undefined {
  return (Object.values(BRANCHES_BY_INBOX) as Branch[]).find((b) => b.key === key);
}

async function passToStaffSilently(conversationId: number, branch: Branch) {
  await addLabels(conversationId, ['returning']).catch((e) => console.error('[bot] labels failed:', e));
  await addPrivateNote(
    conversationId,
    'Returning customer: this is an older chat, so the bot did not reply. Please read the history and reply.',
  );
  await setStatus(conversationId, 'open');
  await assignBranch(conversationId, branch).catch((e) => console.error('[bot] assign failed:', e));
}

// Customer got what they needed (often a website link) and doesn't need staff.
async function resolveSelfServed(conversationId: number, history: CwMessage[], message: string, reason: string) {
  await sendReply(conversationId, message);
  const labels = ['self-served', ...(botSentLink(history) ? ['link-sent'] : [])];
  await addLabels(conversationId, labels).catch((e) => console.error('[bot] labels failed:', e));
  await addPrivateNote(conversationId, `Bot closed this chat: ${reason || 'customer was sorted'}.`).catch(() => undefined);
  await setStatus(conversationId, 'resolved');
}

export function botSentLink(history: CwMessage[]) {
  return history.some((m) => isOutgoing(m) && !m.private && /sunrose(wholesale)?\.co\.za\//i.test(m.content ?? ''));
}

const UNAVAILABLE_NOTE =
  "[WhatsApp didn't pass on the content of this message: it can't be read. " +
  'It is usually the first message a customer sends us. Follow "Unreadable messages" in your instructions.]';

// Chatwoot marks messages Meta didn't provide with content_attributes.is_unsupported = true.
function isUnsupported(attrs: unknown): boolean {
  return !!attrs && typeof attrs === 'object' && (attrs as Record<string, unknown>).is_unsupported === true;
}

async function closeJunk(conversationId: number) {
  await addLabels(conversationId, ['junk']).catch((e) => console.error('[bot] labels failed:', e));
  await setStatus(conversationId, 'resolved');
}

async function fallback(conversationId: number, branch: Branch) {
  // Let the customer know someone will reply, so they aren't left with silence.
  const hours = getBusinessStatus(new Date(), branch.key);
  await sendReply(
    conversationId,
    (hours.isOpen
      ? 'Thanks for your message! A Sunrose consultant will get back to you shortly.'
      : `Thanks for your message! Our team is closed right now. A Sunrose consultant will reply ${hours.nextOpenText}.`) +
      `\n\n${visitText(defaultLocations(branch.key), hours.isOpen)}`,
  ).catch((e) => console.error('[bot] fallback reply failed:', e));
  await addPrivateNote(conversationId, 'Bot error: the assistant could not reply. Please take over this chat.');
  await addLabels(conversationId, ['bot-error']).catch(() => undefined);
  await setStatus(conversationId, 'open');
  await assignBranch(conversationId, branch).catch(() => undefined);
}
