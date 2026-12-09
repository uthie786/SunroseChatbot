// Live product search on the Sunrose website (WooCommerce), so the bot can send real product links.
// Uses WooCommerce's public Store API: no key needed, read-only.
// If the search fails or finds nothing, the bot gets a link to the website's search results instead.

const SHOP_URL = (process.env.SHOP_URL ?? 'https://www.sunrose.co.za').replace(/\/$/, '');
const TIMEOUT_MS = 6000;

export type ProductHit = { name: string; url: string; price?: string; wasPrice?: string; inStock?: boolean };
export type ProductSearch = { results: ProductHit[]; searchPageUrl: string; error?: string };

type StoreProduct = {
  name?: string;
  permalink?: string;
  is_in_stock?: boolean;
  prices?: { price?: string; regular_price?: string; currency_minor_unit?: number };
};

function decode(text: string) {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function rand(minor?: string, unit = 2): string | undefined {
  if (!minor) return undefined;
  const n = Number(minor) / 10 ** unit;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return `R${n.toLocaleString('en-ZA', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export async function findProducts(query: string): Promise<ProductSearch> {
  const q = query.trim().slice(0, 80);
  const searchPageUrl = `${SHOP_URL}/?s=${encodeURIComponent(q).replace(/%20/g, '+')}&post_type=product`;
  try {
    const res = await fetch(
      `${SHOP_URL}/wp-json/wc/store/v1/products?search=${encodeURIComponent(q)}&per_page=5`,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as StoreProduct[];
    const results = (Array.isArray(data) ? data : [])
      .filter((p) => p.name && p.permalink)
      .map((p) => {
        const unit = p.prices?.currency_minor_unit ?? 2;
        const price = rand(p.prices?.price, unit);
        const regular = rand(p.prices?.regular_price, unit);
        return {
          name: decode(p.name!),
          url: p.permalink!,
          price,
          wasPrice: regular && regular !== price ? regular : undefined,
          inStock: p.is_in_stock,
        };
      });
    return { results, searchPageUrl };
  } catch (err) {
    console.warn(`[bot] product search failed: ${(err as Error).message}`);
    return { results: [], searchPageUrl, error: 'search unavailable' };
  }
}
