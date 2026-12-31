import Anthropic from '@anthropic-ai/sdk';
import { CATEGORIES, type Category, type Decision, type HandOverReason, type Turn } from './types';
import { LOCATION_KEYS, type LocationKey } from '@/config/locations';
import { findProducts } from './products';

const MAX_SEARCH_ROUNDS = 2;

const MODEL = process.env.CLAUDE_MODEL ?? 'claude-haiku-5-5';

let client: Anthropic | null = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set');
  client ??= new Anthropic(); // reads ANTHROPIC_API_KEY
  return client;
}

// Ask Claude what to do with the latest customer message.
// Claude either writes a reply, or calls one of two tools; our code carries the tool out.
// `system` = rules + knowledge (the same every time, so it is cached).
// `rightNow` = current date/time and open/closed status (changes, so it goes after the cached part).
export async function decide(system: string, rightNow: string, turns: Turn[]): Promise<Decision> {
  const first = await ask(system, rightNow, turns, false);
  if (first) return first;
  // Rarely Claude answers with nothing at all. Try once more with a firm reminder,
  // so the worst case is a normal handover with a summary instead of a silent chat.
  console.warn('[bot] Claude returned nothing, retrying with a reminder');
  const second = await ask(system, rightNow, turns, true);
  if (second) return second;
  throw new Error('Claude returned no text and no tool call (twice)');
}

const EMPTY_RETRY_NOTE =
  '## Important\nYour previous answer was empty. Now either write your reply to the customer, ' +
  'or call hand_over, resolve_chat or close_junk. Do not answer with nothing.';

const TOOLS: Anthropic.Tool[] = [
  {
    name: 'find_product',
    description:
      'Search the Sunrose website (sunrose.co.za). Returns matching CATEGORY pages (with product counts and subcategories) ' +
      'and matching PRODUCTS (name, online price, link). Use a short search like "baking oven", "gas deck oven" or "chromium air conditioner". ' +
      'Not for hardware, paint or building products (they are not on this website).',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string', description: '2-5 words' } },
      required: ['query'],
    },
  },
  {
    name: 'hand_over',
    description:
      'Hand the conversation to a Sunrose salesperson, only when a person is really needed (see "When to hand over"): ' +
      'they want a consultant to help them order or quote, need something you cannot answer, bulk/after-sales/order status, ' +
      'ask for a person, are unhappy, or you are unsure.',
    input_schema: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          enum: ['lead', 'after_sales', 'order_status', 'bulk_order', 'asked_for_person', 'unsure', 'unknown_deal'],
          description:
            'lead = buying enquiry; after_sales = fault, spare part, return or refund; order_status = existing order or delivery; ' +
            'bulk_order = large quantity, trade or wholesale; unknown_deal = a deal or price (e.g. seen on Facebook) not in the knowledge.',
        },
        category: {
          type: 'string',
          enum: [...CATEGORIES],
          description: 'The product range label from the knowledge (e.g. snowbros for fridges and freezers).',
        },
        customer_name: { type: 'string' },
        product: { type: 'string' },
        quantity: { type: 'string' },
        use: { type: 'string', description: 'home or business' },
        summary: { type: 'string', description: 'One or two sentences for the salesperson.' },
        message_to_customer: {
          type: 'string',
          description:
            'Short message telling the customer what happens next. Name the product or deal they asked about, and keep any website link you sent. ' +
            'If Sunrose is OPEN: a consultant will continue the chat. ' +
            'If CLOSED: say we are closed right now, a consultant will reply at the next opening time (say when), and they can order online any time on the website. Never say "now" or "shortly" when closed. ' +
            'Do NOT include addresses, phone numbers or map links: the system adds the visit-or-call details for visit_branches automatically.',
        },
        handle_branch: {
          type: 'string',
          enum: ['durban', 'johannesburg', 'pretoria', 'maestro'],
          description:
            'Only when ANOTHER branch should handle this lead: the customer clearly wants to buy from, collect at, or is based near a ' +
            'different branch than the one this chat belongs to (see "Leads for another branch"). Leave out otherwise.',
        },
        visit_branches: {
          type: 'array',
          items: { type: 'string', enum: [...LOCATION_KEYS] },
          maxItems: 2,
          description:
            'Which branch details to show the customer for visiting or calling (see "Which branch to show" in the instructions). ' +
            'online = no branch nearby, show the online order line.',
        },
      },
      required: ['reason', 'category', 'summary', 'message_to_customer', 'visit_branches'],
    },
  },
  {
    name: 'resolve_chat',
    description:
      'Close the chat because the customer is sorted and needs nothing more from staff: e.g. they say thanks after getting ' +
      'the info or link they wanted, will order online themselves, or are just browsing. Not for spam (use close_junk), ' +
      'and never when they want to buy through a consultant, have a problem, or asked something still unanswered.',
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Short reason for staff, e.g. "got the link, will order online"' },
        message_to_customer: {
          type: 'string',
          description: 'A short, friendly goodbye. Say they can message here any time if they need help.',
        },
      },
      required: ['reason', 'message_to_customer'],
    },
  },
  {
    name: 'close_junk',
    description:
      'Close as junk: spam, wrong numbers, or an "ok" or emoji as the very first message with nothing to answer. ' +
      'If a real customer is simply done after you helped, use resolve_chat instead.',
    input_schema: {
      type: 'object',
      properties: { reason: { type: 'string' } },
      required: ['reason'],
    },
  },
];

async function ask(
  system: string,
  rightNow: string,
  turns: Turn[],
  forceTool: boolean,
): Promise<Decision | null> {
  const messages: Anthropic.MessageParam[] = turns.map((t) => ({ role: t.role, content: t.content }));
  let res!: Anthropic.Message;

  // The tools list must stay EXACTLY the same on every call of one conversation turn: Claude's thinking
  // is tied to it, and a changed list makes the API refuse the request ("thinking block ... tools list differs").
  // So the search limit is enforced by answering extra searches with "limit reached", not by removing the tool.
  for (let round = 0; ; round++) {
    const canSearch = round < MAX_SEARCH_ROUNDS;
    res = await getClient().messages.create({
      model: MODEL,
      max_tokens: 4000, // room to think AND reply; short replies cost the same
      system: [
        { type: 'text', text: system, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: forceTool ? `${rightNow}\n\n${EMPTY_RETRY_NOTE}` : rightNow },
      ],
      messages,
      tools: TOOLS,
    });

    // Product searches: run them, give Claude the results, and ask again.
    const searches = res.content.filter(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === 'find_product',
    );
    const final = res.content.some((b) => b.type === 'tool_use' && b.name !== 'find_product');
    if (!searches.length || final || round >= MAX_SEARCH_ROUNDS + 1) break;

    messages.push({ role: 'assistant', content: res.content }); // passed back unchanged, thinking included
    const results = await Promise.all(
      searches.map(async (b) => {
        if (!canSearch) {
          return {
            type: 'tool_result' as const,
            tool_use_id: b.id,
            content: 'Search limit reached for this message. Reply now with what you already found, or call hand_over.',
          };
        }
        const query = String((b.input as { query?: unknown })?.query ?? '');
        const found = await findProducts(query);
        console.log(
          `[bot] product search "${query}": ${found.categories.length} categor(ies), ${found.results.length} product(s)`,
        );
        return {
          type: 'tool_result' as const,
          tool_use_id: b.id,
          content: JSON.stringify({
            ...found,
            note:
              'Only share these exact links. Prices are online prices and may vary by branch. ' +
              'Broad request: share the best category link and ask one narrowing question. Specific request: share 1-3 product links. ' +
              'If there are no categories or products, share search_page_url instead.',
            search_page_url: found.searchPageUrl,
          }),
        };
      }),
    );
    messages.push({ role: 'user', content: results });
  }

  // The decision tool (hand_over, resolve_chat, close_junk), ignoring any leftover product search.
  const toolUse = res.content.find((block) => block.type === 'tool_use' && block.name !== 'find_product');
  if (toolUse && toolUse.type === 'tool_use') {
    const input = (toolUse.input ?? {}) as Record<string, string | undefined>;
    const rawVisit = (toolUse.input as { visit_branches?: unknown } | undefined)?.visit_branches;
    const visitBranches = Array.isArray(rawVisit)
      ? (rawVisit.filter((k) => (LOCATION_KEYS as readonly string[]).includes(k)) as LocationKey[]).slice(0, 2)
      : undefined;
    if (toolUse.name === 'hand_over') {
      return {
        type: 'hand_over',
        reason: (input.reason as HandOverReason) ?? 'unsure',
        category: CATEGORIES.includes(input.category as Category)
          ? (input.category as Category)
          : 'other-product',
        customerName: input.customer_name,
        product: input.product,
        quantity: input.quantity,
        use: input.use,
        summary: input.summary ?? '',
        messageToCustomer: input.message_to_customer ?? '', // empty = the handler writes an hours-aware default
        visitBranches,
        handleBranch: (['durban', 'johannesburg', 'pretoria', 'maestro'] as const).find(
          (k) => k === (toolUse.input as { handle_branch?: unknown } | undefined)?.handle_branch,
        ),
      };
    }
    if (toolUse.name === 'resolve_chat') {
      return {
        type: 'resolve',
        reason: input.reason ?? '',
        messageToCustomer: input.message_to_customer ?? 'Glad we could help! Message us here any time if you need anything else.',
      };
    }
    if (toolUse.name === 'close_junk') {
      return { type: 'close_junk', reason: input.reason ?? '' };
    }
  }

  const text = res.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim();
  if (!text) {
    console.warn(
      `[bot] empty Claude response: stop_reason=${res.stop_reason}, blocks=${JSON.stringify(res.content).slice(0, 500)}`,
    );
    return null;
  }
  return { type: 'reply', text };
}
