// Other stores besides Steam:
//   GOG         - public catalog API: search, price in EUR, multiplayer features.
//   CheapShark  - price comparison across many PC stores (Steam, GOG, Epic,
//                 Ubisoft, Fanatical, GreenManGaming, ...). Prices are in USD.
// Neither needs an API key. EA app and Battle.net publish no prices anywhere.

const UA = 'LanVoteApp/1.0 (LAN party game voting)'; // CheapShark requires a descriptive User-Agent
const GOG_CC = (process.env.GOG_CC || 'DE').toUpperCase();
const GOG_CURRENCY = process.env.GOG_CURRENCY || 'EUR';

async function getJson(url, { timeoutMs = 8000, notFound } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 404 && notFound !== undefined) return notFound;
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

// Titles differ in punctuation and trademark signs between stores.
export function normalizeTitle(t) {
  return String(t || '')
    .toLowerCase()
    .replace(/[™®©]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

// ---------- GOG ----------

function gogUrl(slug) {
  return `https://www.gog.com/en/game/${slug}`;
}

function gogProduct(p) {
  const features = new Set((p.features || []).map((f) => f.slug));
  const fm = p.price?.finalMoney;
  const free = fm ? Number(fm.amount) === 0 : false;
  const discount = p.price?.discount ? Math.abs(parseInt(p.price.discount, 10)) || 0 : 0;
  return {
    gogId: Number(p.id),
    name: p.title,
    image: p.coverHorizontal || null,
    url: gogUrl(p.slug),
    free,
    price: p.price && !free
      ? { final: p.price.final, initial: discount ? p.price.base : null, discount }
      : null,
    multiplayer: features.has('multi') || features.has('galaxy_multiplayer') || features.has('coop'),
    coop: features.has('coop'),
    singleplayerOnly: features.has('single') && !features.has('multi') && !features.has('galaxy_multiplayer') && !features.has('coop'),
  };
}

async function gogCatalog(term, limit) {
  const params = new URLSearchParams({
    limit: String(limit),
    query: `like:${term}`,
    productType: 'in:game,pack',
    countryCode: GOG_CC,
    locale: 'en-US',
    currencyCode: GOG_CURRENCY,
  });
  const data = await getJson(`https://catalog.gog.com/v1/catalog?${params}`);
  return (data.products || []).map(gogProduct);
}

export async function searchGog(term) {
  const items = await gogCatalog(term, 6);
  return items.map((i) => ({ gogId: i.gogId, name: i.name, image: i.image, price: i.free ? 'Free' : i.price?.final ?? null }));
}

// The catalog has no lookup by id, so search by title and pick the id.
export async function fetchGogInfo(gogId, title) {
  const items = await gogCatalog(title, 24);
  const hit = items.find((i) => i.gogId === Number(gogId));
  if (!hit) return null;
  const { gogId: _, ...info } = hit;
  return { store: 'GOG', ...info };
}

// ---------- CheapShark price comparison ----------

let storeNames = null; // { at, map: Map<storeID, name> }
async function cheapSharkStores() {
  if (storeNames && storeNames.at > Date.now() - 24 * 3600_000) return storeNames.map;
  const list = await getJson('https://www.cheapshark.com/api/1.0/stores');
  const map = new Map(list.filter((s) => s.isActive).map((s) => [s.storeID, s.storeName.replace(/^Uplay$/, 'Ubisoft Store')]));
  storeNames = { at: Date.now(), map };
  return map;
}

// Finds the CheapShark game: by Steam app id first, then by exact title.
async function findCheapSharkGame({ steamAppId, title }) {
  if (steamAppId) {
    // CheapShark answers 404 for app ids it does not know.
    const byId = await getJson(`https://www.cheapshark.com/api/1.0/games?steamAppID=${Number(steamAppId)}`, { notFound: [] });
    if (byId.length) return byId[0].gameID;
  }
  if (!title) return null;
  const want = normalizeTitle(title);
  if (want.length < 2) return null;
  const byTitle = await getJson(`https://www.cheapshark.com/api/1.0/games?title=${encodeURIComponent(title)}&limit=20`, { notFound: [] });
  const hit = byTitle.find((g) => normalizeTitle(g.external) === want);
  return hit ? hit.gameID : null;
}

// Prices for one game in every store CheapShark knows, cheapest first.
export async function fetchDeals({ steamAppId, title }) {
  const gameID = await findCheapSharkGame({ steamAppId, title });
  if (!gameID) return null;
  const [data, names] = await Promise.all([
    getJson(`https://www.cheapshark.com/api/1.0/games?id=${encodeURIComponent(gameID)}`),
    cheapSharkStores(),
  ]);
  const deals = (data.deals || [])
    .filter((d) => names.has(d.storeID))
    .map((d) => ({
      store: names.get(d.storeID),
      price: Number(d.price),
      retail: Number(d.retailPrice),
      discount: Math.round(Number(d.savings) || 0),
      url: `https://www.cheapshark.com/redirect?dealID=${d.dealID}`,
    }))
    .sort((a, b) => a.price - b.price);
  if (!deals.length) return null;
  return { currency: 'USD', title: data.info?.title ?? null, deals };
}
