// Small helpers for the Chatwoot API.
// Docs: https://developers.chatwoot.com/api-reference

const BASE = (process.env.CHATWOOT_URL ?? 'https://app.chatwoot.com').replace(/\/$/, '');
const ACCOUNT = process.env.CHATWOOT_ACCOUNT_ID;
const BOT_TOKEN = process.env.CHATWOOT_BOT_TOKEN ?? '';
const ADMIN_TOKEN = process.env.CHATWOOT_ADMIN_TOKEN ?? '';

type Method = 'GET' | 'POST';

class ChatwootError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const MAX_RETRIES = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function cw(path: string, token: string, method: Method = 'GET', body?: unknown) {
  if (!ACCOUNT) throw new Error('CHATWOOT_ACCOUNT_ID is not set');
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}/api/v1/accounts/${ACCOUNT}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', api_access_token: token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    // Too many requests: wait as long as Chatwoot asks (usually 1 second), then try again.
    if (res.status === 429 && attempt < MAX_RETRIES) {
      let wait = Number(res.headers.get('retry-after'));
      try {
        wait = Number(JSON.parse(text)?.retry_after) || wait;
      } catch {
        // not JSON
      }
      await sleep(Math.min(Math.max(wait || 1, 1), 10) * 1000 + 200);
      continue;
    }
    if (!res.ok) {
      throw new ChatwootError(res.status, `Chatwoot ${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
    }
    return text ? JSON.parse(text) : null;
  }
}

// Try with the bot token first (so actions show as the bot); fall back to the admin token
// if the bot token isn't allowed to do this.
async function cwAsBot(path: string, method: Method, body?: unknown) {
  try {
    return await cw(path, BOT_TOKEN, method, body);
  } catch (err) {
    if (err instanceof ChatwootError && [401, 403, 404].includes(err.status) && ADMIN_TOKEN) {
      return cw(path, ADMIN_TOKEN, method, body);
    }
    throw err;
  }
}

export type CwMessage = {
  id: number;
  content: string | null;
  message_type: number | string; // 0/'incoming', 1/'outgoing', 2/'activity', 3/'template'
  private: boolean;
  created_at: number;
  content_attributes?: unknown; // holds ad referrals, among other things
  additional_attributes?: unknown;
};

export function isIncoming(m: CwMessage) {
  return m.message_type === 0 || m.message_type === 'incoming';
}

export function isOutgoing(m: CwMessage) {
  return [1, 3, 'outgoing', 'template'].includes(m.message_type);
}

export async function getMessages(conversationId: number): Promise<CwMessage[]> {
  const data = await cw(`/conversations/${conversationId}/messages`, ADMIN_TOKEN);
  const list: CwMessage[] = data?.payload ?? [];
  return [...list].sort((a, b) => a.created_at - b.created_at);
}

export async function getConversationStatus(conversationId: number): Promise<string | undefined> {
  const data = await cw(`/conversations/${conversationId}`, ADMIN_TOKEN);
  return data?.status;
}

// Status plus when the chat was first created (unix seconds), for spotting old chats.
export async function getConversationInfo(
  conversationId: number,
): Promise<{ status?: string; createdAt?: number }> {
  const data = await cw(`/conversations/${conversationId}`, ADMIN_TOKEN);
  const raw = data?.created_at;
  let createdAt: number | undefined;
  if (typeof raw === 'number') createdAt = raw > 1e12 ? Math.floor(raw / 1000) : raw;
  else if (typeof raw === 'string') {
    const n = Number(raw);
    const t = Number.isFinite(n) ? n : Date.parse(raw) / 1000;
    if (Number.isFinite(t)) createdAt = t > 1e12 ? Math.floor(t / 1000) : t;
  }
  return { status: data?.status, createdAt };
}

// Adds tracking tags to every Sunrose / Maestro website link the bot sends, so website orders from
// the bot show up in WooCommerce Order Attribution and Google Analytics as source "whatsapp", medium "chatbot".
// utm_term carries the Chatwoot chat number, so an order can be matched back to its chat.
// Full links (https://...) and bare ones ("sunrose.co.za", "www.sunrose.co.za/shop"), but not email addresses
// (aslam@sunrose.co.za) or other domains that merely end in sunrose.co.za.
const TRACKED_SITES =
  /(?<![@\w.\/-])(?:https?:\/\/)?(?:www\.)?(?:sunrose\.co\.za|maestropaint\.co\.za)(?![\w-])(?:\/[^\s)>\]]*)?/gi;

export function tagLinks(text: string, conversationId: number): string {
  return text.replace(TRACKED_SITES, (raw) => {
    const trail = raw.match(/[.,!?;:]+$/)?.[0] ?? ''; // keep punctuation outside the link
    const link = trail ? raw.slice(0, -trail.length) : raw;
    try {
      const url = new URL(/^https?:\/\//i.test(link) ? link : `https://${link.toLowerCase().startsWith('www.') || link.toLowerCase().startsWith('maestropaint') ? '' : 'www.'}${link}`);
      if (url.searchParams.has('utm_source')) return raw; // already tagged
      url.searchParams.set('utm_source', 'whatsapp');
      url.searchParams.set('utm_medium', 'chatbot');
      url.searchParams.set('utm_campaign', 'sunrose-ai-bot');
      url.searchParams.set('utm_term', `chat-${conversationId}`);
      return url.toString() + trail;
    } catch {
      return raw;
    }
  });
}

export async function sendReply(conversationId: number, content: string) {
  return cwAsBot(`/conversations/${conversationId}/messages`, 'POST', {
    content: tagLinks(content, conversationId),
    message_type: 'outgoing',
    private: false,
  });
}

export async function addPrivateNote(conversationId: number, content: string) {
  return cwAsBot(`/conversations/${conversationId}/messages`, 'POST', {
    content,
    message_type: 'outgoing',
    private: true,
  });
}

// Chatwoot replaces the whole label list, so read the current labels and merge.
export async function addLabels(conversationId: number, labels: string[]) {
  const current = await cw(`/conversations/${conversationId}/labels`, ADMIN_TOKEN);
  const existing: string[] = current?.payload ?? [];
  const merged = Array.from(new Set([...existing, ...labels]));
  return cw(`/conversations/${conversationId}/labels`, ADMIN_TOKEN, 'POST', { labels: merged });
}

export async function setStatus(conversationId: number, status: 'open' | 'resolved' | 'pending') {
  return cwAsBot(`/conversations/${conversationId}/toggle_status`, 'POST', { status });
}

// The Chatwoot user that owns CHATWOOT_ADMIN_TOKEN (the admin login). Looked up once, then remembered.
let adminUserId: number | null = null;
export async function getAdminUserId(): Promise<number> {
  if (adminUserId) return adminUserId;
  const res = await fetch(`${BASE}/api/v1/profile`, { headers: { api_access_token: ADMIN_TOKEN } });
  if (!res.ok) throw new ChatwootError(res.status, `Chatwoot GET /profile -> ${res.status}`);
  const profile = (await res.json()) as { id?: number };
  if (!profile.id) throw new Error('Chatwoot profile has no id');
  adminUserId = profile.id;
  return adminUserId;
}

// For the ID lookup page (/api/chatwoot?secret=...&list=ids): names and IDs of agents, teams and inboxes.
export async function listIds() {
  const pick = (items: unknown) =>
    (Array.isArray(items) ? items : []).map((x: Record<string, unknown>) => ({
      id: x.id,
      name: x.name ?? x.available_name,
      ...(x.email ? { email: x.email } : {}),
      ...(x.role ? { role: x.role } : {}),
      ...(x.channel_type ? { type: x.channel_type } : {}),
    }));
  const [agents, teams, inboxes] = await Promise.all([
    cw('/agents', ADMIN_TOKEN).catch(() => []),
    cw('/teams', ADMIN_TOKEN).catch(() => []),
    cw('/inboxes', ADMIN_TOKEN).catch(() => ({ payload: [] })),
  ]);
  return {
    agents: pick(agents),
    teams: pick(teams),
    inboxes: pick(inboxes?.payload ?? inboxes),
  };
}

// Conversation priority (shows as a flag in Chatwoot and can be filtered/sorted on).
export async function setPriority(conversationId: number, priority: 'urgent' | 'high' | 'medium' | 'low') {
  return cw(`/conversations/${conversationId}/toggle_priority`, ADMIN_TOKEN, 'POST', { priority });
}

export async function assignTeam(conversationId: number, teamId: number) {
  return cw(`/conversations/${conversationId}/assignments`, ADMIN_TOKEN, 'POST', { team_id: teamId });
}

export async function assignAgent(conversationId: number, assigneeId: number) {
  return cw(`/conversations/${conversationId}/assignments`, ADMIN_TOKEN, 'POST', { assignee_id: assigneeId });
}

// Conversations in one inbox by status, newest activity first (25 per page). Used by the auto-resolve job.
export async function listConversations(
  inboxId: number,
  status: 'pending' | 'open',
  page = 1,
): Promise<Record<string, unknown>[]> {
  const data = await cw(
    `/conversations?status=${status}&inbox_id=${inboxId}&assignee_type=all&page=${page}`,
    ADMIN_TOKEN,
  );
  const list = data?.data?.payload ?? data?.payload ?? [];
  return Array.isArray(list) ? list : [];
}

export function listPendingConversations(inboxId: number, page = 1) {
  return listConversations(inboxId, 'pending', page);
}

// Bulk update many conversations in one call (what Chatwoot's own "select all" uses).
// Chatwoot applies it in the background, so changes can take a minute to show.
export async function bulkUpdate(ids: number[], opts: { addLabels?: string[]; status?: 'resolved' | 'open' }) {
  if (!ids.length) return;
  if (opts.addLabels?.length) {
    await cw('/bulk_actions', ADMIN_TOKEN, 'POST', { type: 'Conversation', ids, labels: { add: opts.addLabels } });
  }
  if (opts.status) {
    await cw('/bulk_actions', ADMIN_TOKEN, 'POST', { type: 'Conversation', ids, fields: { status: opts.status } });
  }
}
