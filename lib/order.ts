// WhatsApp catalogue orders: when a customer taps "Send to business" in the WhatsApp catalogue,
// Meta sends an "order" message with the items (product IDs, quantities, prices) but no text.
// Chatwoot's exact field names aren't documented, so we search for anything that looks like one.

export type OrderItem = { id?: string; quantity?: number; price?: number; currency?: string };
export type OrderInfo = { items: OrderItem[]; note?: string };

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}
function str(v: unknown): string | undefined {
  if (typeof v === 'number') return String(v);
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined;
}

export function findOrderInfo(value: unknown, depth = 0): OrderInfo | null {
  if (!value || typeof value !== 'object' || depth > 6) return null;
  const obj = value as Record<string, unknown>;
  const list = obj.product_items ?? obj.productItems;
  if (Array.isArray(list) && list.length) {
    const items = list.slice(0, 30).map((raw) => {
      const it = (raw ?? {}) as Record<string, unknown>;
      return {
        id: str(it.product_retailer_id ?? it.productRetailerId ?? it.retailer_id ?? it.id ?? it.name),
        quantity: num(it.quantity),
        price: num(it.item_price ?? it.itemPrice ?? it.price),
        currency: str(it.currency),
      };
    });
    return { items, note: str(obj.text) };
  }
  for (const child of Object.values(obj)) {
    const found = findOrderInfo(child, depth + 1);
    if (found) return found;
  }
  return null;
}

export function findOrderInMessage(sources: unknown[]): OrderInfo | null {
  for (const s of sources) {
    const found = findOrderInfo(s);
    if (found) return found;
  }
  return null;
}

// Plain-language version for Claude.
export function orderText(order: OrderInfo): string {
  let total = 0;
  const lines = order.items.map((it) => {
    const qty = it.quantity ?? 1;
    const each = it.price !== undefined ? ` at R${it.price.toLocaleString('en-ZA')} each` : '';
    if (it.price !== undefined) total += it.price * qty;
    return `- ${qty} x catalogue item ${it.id ?? '(unknown ID)'}${each}`;
  });
  return [
    '[The customer sent an order from the Sunrose WhatsApp catalogue]',
    ...lines,
    total ? `Estimated total: R${total.toLocaleString('en-ZA')}` : '',
    order.note ? `Customer note: ${order.note}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
