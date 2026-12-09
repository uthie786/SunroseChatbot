// Live product search on the Sunrose website (WooCommerce), so the bot can send real product links.
// Uses WooCommerce's public Store API: no key needed, read-only.
// If the search fails or finds nothing, the bot gets a link to the website's search results instead.

const SHOP_URL = (process.env.SHOP_URL ?? 'https://www.sunrose.co.za').replace(/\/$/, '');
const TIMEOUT_MS = 6000;

export type ProductHit = { name: string; url: string; price?: string; wasPrice?: string; inStock?: boolean };
export type CategoryHit = { name: string; path: string; url: string; productCount: number; subcategories: string[] };
export type ProductSearch = {
  categories: CategoryHit[];
  results: ProductHit[];
  searchPageUrl: string;
  error?: string;
};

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

// ---- Categories (e.g. BAKERBROS > Ovens), cached for a few hours ----

type StoreCategory = { id: number; name: string; slug: string; parent: number; count: number; permalink?: string };
let categoryCache: { at: number; list: StoreCategory[] } | null = null;
const CATEGORY_TTL_MS = 6 * 60 * 60 * 1000;

async function getCategories(): Promise<StoreCategory[]> {
  if (categoryCache && Date.now() - categoryCache.at < CATEGORY_TTL_MS) return categoryCache.list;
  const list: StoreCategory[] = [];
  for (let page = 1; page <= 5; page++) {
    const res = await fetch(`${SHOP_URL}/wp-json/wc/store/v1/products/categories?per_page=100&page=${page}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`categories HTTP ${res.status}`);
    const batch = (await res.json()) as StoreCategory[];
    if (!Array.isArray(batch)) break;
    list.push(...batch);
    if (batch.length < 100) break;
  }
  categoryCache = { at: Date.now(), list };
  return list;
}

// "Baking Ovens" -> ["baking", "oven"]
function words(text: string): string[] {
  return decode(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !['and', 'for', 'the', 'with', 'of'].includes(w))
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));
}

async function findCategories(query: string): Promise<CategoryHit[]> {
  const all = await getCategories();
  const byId = new Map(all.map((c) => [c.id, c]));
  const pathOf = (c: StoreCategory) => {
    const parts: StoreCategory[] = [];
    for (let cur: StoreCategory | undefined = c; cur && parts.length < 5; cur = byId.get(cur.parent)) parts.unshift(cur);
    return parts;
  };
  const q = new Set(words(query));
  return all
    .filter((c) => c.count > 0)
    .map((c) => {
      const own = words(c.name);
      const parents = pathOf(c).slice(0, -1).flatMap((p) => words(p.name));
      // Words in the category's own name count most; parent names (e.g. BAKERBROS) help break ties.
      const score = own.filter((w) => q.has(w)).length * 2 + parents.filter((w) => q.has(w)).length;
      return { c, score };
    })
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score || b.c.count - a.c.count)
    .slice(0, 4)
    .map(({ c }) => {
      const path = pathOf(c);
      return {
        name: decode(c.name),
        path: path.map((p) => decode(p.name)).join(' > '),
        url: c.permalink ?? `${SHOP_URL}/product-category/${path.map((p) => p.slug).join('/')}/`,
        productCount: c.count,
        subcategories: all.filter((s) => s.parent === c.id && s.count > 0).map((s) => decode(s.name)).slice(0, 10),
      };
    });
}

export async function findProducts(query: string): Promise<ProductSearch> {
  const q = query.trim().slice(0, 80);
  const categories = await findCategories(q).catch((err) => {
    console.warn(`[bot] category lookup failed: ${(err as Error).message}`);
    return [] as CategoryHit[];
  });
  const searchPageUrl = `${SHOP_URL}/?s=${encodeURIComponent(q).replace(/%20/g, '+')}&post_type=product`;
  try {
    const res = await fetch(
      `${SHOP_URL}/wp-json/wc/store/v1/products?search=${encodeURIComponent(q)}&per_page=8`,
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
    return { categories, results, searchPageUrl };
  } catch (err) {
    console.warn(`[bot] product search failed: ${(err as Error).message}`);
    return { categories, results: [], searchPageUrl, error: 'product search unavailable' };
  }
}
