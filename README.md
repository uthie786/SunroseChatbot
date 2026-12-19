# Sunrose Chatbot

WhatsApp AI assistant for Sunrose. Chatwoot sends each new customer message to this app. The app asks Claude (Haiku) what to do, then:
**replies** (answers, product links, recommendations), **hands the chat to the right branch** with labels and a summary,
**resolves** it when the customer is sorted, or **closes junk**. A daily job tidies up quiet and stale chats.

Everything runs on GitHub + Vercel. Nothing needs to be installed on a computer. To change a file: open it on GitHub, click the pencil, paste, **Commit changes**, wait for Vercel to show **Ready**.

---

## Status (17 Dec 2026)

| Branch | WhatsApp | Chatwoot inbox | Inbox ID | Handovers go to | Status |
| --- | --- | --- | --- | --- | --- |
| Durban (Overport) | 073 400 4991 | Sunrose DUR WhatsApp | set in `config/branches.ts` | Admin login ("Mine") | **Live** |
| Johannesburg | 081 891 1862 | Sunrose Johannesburg WhatsApp | 158482 | Sunrose JHB agent (286504) | **Live** |
| Pretoria | 060 144 6390 | not connected yet | - | not set | **Blocked by Meta** (see Known issues) |
| Bot Test (website widget) | - | Bot Test | 157844 | Durban rules | Testing only |

- Vercel project: `sunrose-aibot.vercel.app`. Chatwoot account ID: 197221. Captain (Chatwoot's built-in AI) is off on all live inboxes.
- **Holiday notice active:** Springfield (Sunrose Wholesalers) closed 24 Dec 2026, reopens Mon 4 Jan 2027. The bot sends those customers to Overport (see "Holiday and temporary closures").
- Backlog clean-up done 17 Dec 2026: 687 old chats bulk-resolved. The daily job keeps it clean from here.

---

## How it works

1. A customer messages a branch WhatsApp number. The message lands in that branch's Chatwoot inbox as **Pending**.
2. Chatwoot POSTs to `/api/chatwoot?secret=...` (the Agent Bot webhook).
3. The bot:
   - only acts on **incoming** messages in **Pending** chats, in inboxes listed in `config/branches.ts`
   - waits a few seconds (`DEBOUNCE_MS`) so quick double messages get one answer
   - **stays silent in old chats**: if the chat started more than `BOT_MAX_CHAT_AGE_HOURS` ago (default 12), it labels it `returning`, adds a note, opens it and assigns the branch, without replying
   - turns **WhatsApp catalogue orders** into readable text (items, quantities, estimated total)
   - hands **voice notes, photos and files** straight to staff (the bot can't read them)
   - reads **Click-to-WhatsApp ad** details (headline, text) so it knows which Sunrose ad the customer tapped
   - adds the current **date, time and open/closed status** (South Africa, incl. public holidays)
4. Claude talks to the customer like a friendly salesperson (see "How the bot sells"). It can call:
   - **find_product**: searches sunrose.co.za live for categories and products (real links and online prices)
   - **hand_over**: closing message, labels, **Bot summary** private note, status **Open**, assigns the branch login
   - **resolve_chat**: friendly goodbye, labels `self-served` (+ `link-sent`), resolves
   - **close_junk**: labels `junk`, resolves
5. **Every handover message ends with "Prefer to visit or call?"**: address, two phone numbers and a Google Maps link for the relevant branch (added by code, so it's never missed). After hours it also shows trading hours. Temporarily closed branches are swapped automatically.
6. If Claude returns nothing, the bot retries once and forces a decision. If anything still fails, the customer gets a holding message, and staff get a `bot-error` label and note.
7. **Daily at 07:00** (Vercel Cron) the clean-up job resolves quiet and stale chats (see "Daily clean-up job").

---

## How the bot sells

The goal is to handle as many chats as possible without staff, and drive customers to the website.

1. **Link first, then talk.** If the customer names a product or type, the reply **starts with the link** (product page if specific, category page if broad), then asks ONE follow-up question.
2. **Discovery questions** (at most two): new business or replacement, gas or electric, how many loaves a day, shop or food truck, etc.
3. **Recommends** 1 to 3 products, then **once** suggests what goes well with it (e.g. mincer + slicer + sausage filler) or a combo for new businesses, with real links. Ideas come from `knowledge/recommendations.md`.
4. **Helps them buy online** (card, EFT, SnapScan, Zapper, 3-month lay-by, nationwide delivery), or offers a consultant.
5. **Ad customers** get the deal page link straight away (from "Deal page links" in `shared.md`, or found with find_product). Multi-product ads get the category link plus "which one are you interested in?".
6. **Hands over only when a person is really needed**: wants a consultant to order or a formal quote; something the bot can't answer (exact delivery cost or date, stock, installation, discounts); hardware quotes; bulk; after-sales; existing orders; asks for a person or is upset; going in circles (about 8 bot messages).
7. **Resolves** the chat itself when the customer is sorted ("thanks, I'll order online", "just browsing").

Tone: warm, chatty but short, one question at a time, uses the customer's name, at most one emoji per message.

---

## Files

| File | What it is |
| --- | --- |
| `app/api/chatwoot/route.ts` | **The webhook** Chatwoot calls (POST). Also the ID lookup page (GET with `&list=ids`) |
| `app/api/cron/auto-resolve/route.ts` | **The daily clean-up job** (GET only). Different file from the webhook: never swap them |
| `vercel.json` | Cron schedule (top level of the repo) |
| `lib/handler.ts` | The main flow (all the steps above) |
| `lib/claude.ts` | Claude call, tools (find_product, hand_over, resolve_chat, close_junk), search loop, empty-reply retry |
| `lib/products.ts` | Live search of sunrose.co.za (WooCommerce Store API): categories + products, with search-page fallback |
| `lib/chatwoot.ts` | Chatwoot API helpers (reply, notes, labels, status, priority, assign, ID lookup, conversation lists, bulk actions) |
| `lib/ad.ts` | Finds Click-to-WhatsApp ad details |
| `lib/order.ts` | Finds WhatsApp catalogue orders |
| `lib/knowledge.ts` | Builds the prompt: rules + shared + recommendations + hardware + branch knowledge |
| `lib/mock.ts` | Fake AI for free testing (`BOT_MODE=mock`) |
| `lib/types.ts` | Decisions, handover reasons and product labels |
| `config/branches.ts` | **Inbox ID -> branch**, and who gets each branch's handovers |
| `config/hours.ts` | Trading hours and SA public holidays |
| `config/locations.ts` | Branch addresses, phone numbers, map links for the "visit or call" block, and **temporary closures** |
| `prompts/system.md` | The assistant's personality, sales flow, handover rules and situations |
| `knowledge/shared.md` | Company info, holiday notice, branch locations, product ranges, **current specials**, deal page links, FAQs, payment, delivery |
| `knowledge/recommendations.md` | Discovery questions and "goes well with" ideas per business type |
| `knowledge/hardware.md` | Sunrose Wholesalers (Springfield): Maestro paints, hardware, building, decor |
| `knowledge/durban.md`, `johannesburg.md`, `pretoria.md` | Branch-specific info |

---

## Branches and contacts

| Branch | Address | Phone |
| --- | --- | --- |
| Durban, Overport (commercial equipment) | 280 Felix Dlamini Rd, Overport | 072 558 4250 / 061 719 1000 (WhatsApp 073 400 4991) |
| Durban, Springfield (Sunrose Wholesalers: hardware, building, decor) | 9 Maplefield Place, Springfield | 073 451 6568 / 072 916 1786 |
| Johannesburg | 19 Modulus Road, Unit 7, Ormonde, Johannesburg South | 081 891 1862 / 064 387 2944 |
| Pretoria | 96 Fascia Rd, Silvertondale | 060 144 6390 / 075 191 4299 |
| Online orders (nationwide) | sunrose.co.za | 067 090 4774 |

Trading hours (all branches): Mon to Fri 8am to 5pm, Sat 8am to 2:30pm. Closed Sundays and public holidays.

**Which branch the "visit or call" block shows:** the chat's own branch by default. In Durban chats: Springfield for hardware/Maestro, Overport for commercial equipment. If the customer is elsewhere or asks about another branch: Durban/KZN = both Durban branches, Johannesburg area = JHB, Pretoria/Tshwane = PTA, Gauteng = both, other provinces = online orders line.

---

## What the bot handles

| Situation | What it does | Labels |
| --- | --- | --- |
| Product question | Link first, one follow-up question, recommends, suggests extras once, helps them order online | |
| Customer sorted / ordering online | Friendly goodbye, resolves | `self-served` (+ `link-sent`) |
| Needs a consultant to buy | Collects details, hands over | `lead` + product |
| Customer asks a question mid-way (e.g. "branch in Gauteng?") | Answers first, carries on | |
| Combo deals / specials | Price from knowledge or the site, deal page link, Ts & Cs, stock not guaranteed | `lead`, `combo-deal` |
| Came from a **Sunrose ad** | Treats the ad as a confirmed offer, sends the deal page link, never asks for a screenshot | `lead` + product |
| Deal **not** in the knowledge | Never confirms it; hands over for a consultant to check | `lead`, `deal-check` |
| Date-limited deal (e.g. Black Friday only) | Before: "available on that date"; after: "that special has ended" | |
| Bulk / trade order | Never quotes trade prices; collects products, quantities, area, date | `lead`, `bulk-order`, high priority |
| Order status | Asks for order number, gives 067 090 4774 | `order-status` |
| After-sales / faults / returns | Apologises, collects invoice, product, problem, photo; safety warning if dangerous | `after-sales` |
| Catalogue order | Repeats items and estimated total, collects details | `lead` + product |
| Voice note / photo / file | Hands straight to staff | `lead`, `other-product` |
| Old chat reopened | Silent, passed to staff | `returning` |
| Spam, wrong number | Closes | `junk` |
| Bot failure | Holding message to customer | `bot-error` |
| Bot spoke last, customer quiet 24h+ (daily job) | Resolves | `no-reply` (+ `link-sent`) |
| No activity for 7+ days (daily job) | Resolves | `stale` (+ `unanswered` if the customer spoke last) |

**Product labels:** `snowbros`, `butcherbros`, `bakerbros`, `caterbros`, `aircon`, `chillbros`, `combo-deal`, `spares`, `maestro`, `hardware`, `other-product`.
**Status labels:** `lead`, `after-sales`, `order-status`, `bulk-order`, `deal-check`, `returning`, `junk`, `bot-error`, `self-served`, `link-sent`, `no-reply`, `stale`, `unanswered`.
Each must exist in Chatwoot (**Settings > Labels**) to show with a colour. Useful report filters: `self-served` and `link-sent` (handled by the bot), `lead` (sent to staff).

---

## Daily clean-up job

`app/api/cron/auto-resolve/route.ts`, run by Vercel Cron every day at 05:00 UTC (07:00 SA), set in `vercel.json`.

1. **Scans** every Pending (and Open) chat in the inboxes in `config/branches.ts`, read-only, from Chatwoot's chat lists.
2. **Quiet rule:** Pending (bot-owned), bot spoke last, customer quiet for `AUTO_RESOLVE_HOURS` (default 24) -> `no-reply` (+ `link-sent`).
3. **Stale rule:** any chat with no activity for `STALE_DAYS` (default 7) -> `stale` (+ `unanswered`). Includes staff (Open) chats unless `STALE_INCLUDE_OPEN=false`.
4. **Closes them in bulk** with Chatwoot's bulk action (100 per call). Falls back to one by one if bulk fails. Bulk-closed chats get labels but no private note.

If a customer writes again later, the chat reopens and goes to staff through the "returning" rule.

**Run it by hand:** `https://sunrose-aibot.vercel.app/api/cron/auto-resolve?secret=<WEBHOOK_SECRET>`
Add `&dry=1` to only count. The result shows `scanned`, `scanComplete`, `quiet`, `stale`, `staleUnanswered`, `closed`, `bulkFailed`.
Check it ran: **Vercel > Logs**, look for `[cron] auto-resolve: {...}` around 07:00.

---

## Common jobs

### Update prices, specials or products
Edit `knowledge/shared.md` (commercial equipment) or `knowledge/hardware.md`. Short bullet points.
For a deal with dates, write them in: e.g. `R49,999, BLACK FRIDAY ONLY: valid on Friday 27 November 2026 only`. The bot checks today's date.
Product links and website prices come live from sunrose.co.za, so most product changes need no update here.

### Add a new ad's deal page
Add a line under **Deal page links** in `knowledge/shared.md`: deal name, price, exact link. The bot uses listed links first.

### Change what the bot recommends
Edit `knowledge/recommendations.md`: discovery questions and "goes well with" pairings per business type. Write product types, not prices.

### Holiday and temporary closures
1. In `config/locations.ts`, add or edit an entry in `TEMP_CLOSURES`: branch, `from` (first closed day), `until` (first open day again, or `null` for until further notice), `redirectTo`, and the notice text. The "visit or call" block swaps the branch automatically between those dates.
2. In `knowledge/shared.md`, update **Holiday notice (temporary)** so the bot says the same in chat.
3. Afterwards, delete both (they do nothing once the dates have passed).

### Change a branch address or phone number
Edit `config/locations.ts` (the handover block) **and** `knowledge/shared.md` > Branch locations (what the bot says in chat).

### Find inbox and agent IDs
- Inbox ID: **Settings > Inboxes**, click the inbox, number at the end of the address bar.
- Agent IDs (and all IDs): open the bot's webhook URL with `&list=ids` on the end:
  `https://sunrose-aibot.vercel.app/api/chatwoot?secret=<WEBHOOK_SECRET>&list=ids`
  Don't share this link: it contains the secret.

### Connect a new branch inbox
1. Connect the number in Chatwoot (**Add Inbox > WhatsApp > Quick setup**, on a laptop with ad blockers off). Turn off the WhatsApp Business app's greeting message and any Meta AI on that phone.
2. Leave **Bot Configuration** on None.
3. Create the branch agent login (role Agent), add it as collaborator on that inbox only.
4. In `config/branches.ts`: add `<inboxId>: <branch>,` to `BRANCHES_BY_INBOX`, and set that branch's `assigneeId`.
5. Wait for **Ready**, then set **Bot Configuration > Sunrose Assistant** and test from a phone.

### Switch the bot off for an inbox (rollback)
Chatwoot > **Settings > Inboxes > (inbox) > Bot Configuration > None**. Staff carry on manually.

### Check what the bot did
**Vercel > Logs**, filter `[bot]` or `[cron]`. Click a row to see all its lines and the response code. Useful lines: `replied`, `handed over (...)`, `resolved: customer sorted`, `product search "...": N categor(ies), N product(s)`, `came from an ad`, `catalogue order`, `returning customer`, `ignoring inbox` (inbox not in `branches.ts`), `empty Claude response`, `[cron] auto-resolve`.

### Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Every chat says "marked open by system due to an error with the agent bot", no `[bot]` lines in logs | The webhook isn't running. Click a `/api/chatwoot` log row: **405** = `app/api/chatwoot/route.ts` was overwritten (must contain `export async function POST`); **401** = secret in Chatwoot's bot URL doesn't match `WEBHOOK_SECRET` |
| Build fails "Module not found" | A new file wasn't created on GitHub (e.g. `lib/order.ts`, `lib/products.ts`). Failed builds keep the previous version live |
| Build fails "Couldn't find any pages or app directory" | Files uploaded into the wrong folder, or an old deployment was redeployed. Only redeploy the newest deployment |
| `ignoring inbox N` | Inbox ID missing from `config/branches.ts` |
| `product search failed: HTTP 401/403` | sunrose.co.za is blocking the Store API (security plugin). The bot falls back to the search-results link |
| Cron link shows `ok:false` | Wrong secret in the link, or `WEBHOOK_SECRET` changed without a redeploy |
| Staff can only reply with a template | WhatsApp's 24-hour window: the customer last wrote over 24h ago. Use an approved template or phone them |

---

## Environment variables (Vercel > Settings > Environment Variables)

| Name | What |
| --- | --- |
| `BOT_MODE` | `live` (Claude) or `mock` (free testing) |
| `ANTHROPIC_API_KEY` | Claude API key (move to Sunrose's own Console organisation, with auto-reload and a spend limit) |
| `CLAUDE_MODEL` | Optional. Default `claude-haiku-5-5` |
| `CHATWOOT_URL` | `https://app.chatwoot.com` |
| `CHATWOOT_ACCOUNT_ID` | `197221` |
| `CHATWOOT_BOT_TOKEN` | Sunrose Assistant bot token |
| `CHATWOOT_ADMIN_TOKEN` | Admin login's access token (Durban "Mine" uses this login) |
| `WEBHOOK_SECRET` | Must match `?secret=` in the bot's webhook URL in Chatwoot. Letters and numbers only |
| `CRON_SECRET` | Any random string. Vercel Cron uses it to call the daily job |
| `DEBOUNCE_MS` | Optional. Default 4000 |
| `BOT_MAX_CHAT_AGE_HOURS` | Optional. Default 12. Older chats go to staff without a bot reply |
| `AUTO_RESOLVE_HOURS` | Optional. Default 24. Quiet rule for the daily job |
| `STALE_DAYS` | Optional. Default 7. Stale rule for the daily job |
| `STALE_INCLUDE_OPEN` | Optional. Set `false` so the stale rule never touches staff (Open) chats |
| `SHOP_URL` | Optional. Default `https://www.sunrose.co.za` (product search) |

After changing a variable: **Deployments > (latest) > Redeploy**. Never redeploy an old deployment.

---

## Staff setup

- Staff use **one shared login per branch** (Durban uses the admin login). No individual seats.
- On phones, use Chatwoot **in the browser saved to the home screen** (Safari on iPhone, Chrome on Android), not the Chatwoot app: the app can't show custom folders. Guide graphic: "Save Chatwoot to your Home Screen" (iPhone + Android). The home-screen app always opens on the main screen; folders are in the ☰ menu.
- Turn on push in **Profile settings > Notifications** from inside the home-screen icon. Keep "assigned to you" and "new message in assigned conversation" on; turn "new conversation created" off.
- Folders (custom views) belong to the login that creates them. Name them `DBN · Leads`, `JHB · After-sales` etc.
- Turn off the WhatsApp Business app's greeting message on each branch phone, so customers don't get two welcome messages.
- Staff cheat sheet: separate doc.

---

## Known issues and open items

- **Pretoria not connected.** Number shows "Ineligible" in Quick setup because Sabina's login is locked to the Sunrose Group portfolio; the number is in the Sunrose Online Pretoria portfolio (its messaging account was also under Meta review). Next step: give **Lorenzo At Sunrose** Full access in the Pretoria portfolio and run Quick setup with his Facebook login (incognito). Fallback: a temporary personal account, or Meta support (error #3441060). Then add the inbox ID and agent ID to `config/branches.ts`.
- **Leads lost during the outage (about 10 to 12 Dec 2026)**, when the webhook file was overwritten: filter `bot-error` and follow up with a WhatsApp template or a phone call.
- **WhatsApp templates:** create an approved "follow-up" template so staff can reach customers outside the 24-hour window.
- **Catalogue orders:** Meta sends product codes, not names. Need a catalogue export (Commerce Manager CSV) to map codes to names.
- **Unknown number "N" (+27 71 078 8084)** registered under Sunrose Group. Confirm with Sunrose what it is.
- **Per-salesperson alerts** (e.g. Aslam only gets construction leads) without extra Chatwoot seats: planned via Telegram groups or email, mapped by label.
- **Move hosting to Sunrose's own Vercel account** (Pro for commercial use) and their own Claude Console key. A second, never-deployed Vercel project exists under the `sunrosewholesale` account: delete or set it up properly first.
- **Watch costs:** the chattier sales flow and product searches use more Claude calls. Check the Claude Console usage weekly.
- Confirm with Sunrose: Price Beat and Refunds summaries, the "goes well with" pairings in `recommendations.md`, the cake display page slug (1500mm vs 1600mm), whether Springfield also sells commercial equipment, and that Aslam's number (072 916 1786) may be shown publicly.

## Notes
- The bot only acts on **Pending** chats. Once a person has the chat (Open), it stays silent.
- The bot only shares links from the website search or the knowledge files; it never makes up URLs.
- Logs don't include customer message text. Debug lines for ads and catalogue orders log only the raw ad/order attributes.
- Keep the knowledge files short: the whole prompt is cached, and very large prompts cost more.
