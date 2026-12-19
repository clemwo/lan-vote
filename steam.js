// Game info from Steam (price, LAN/online modes) and PCGamingWiki (player counts).
//
// Steam store endpoints are public and need no API key:
//   /api/storesearch  - search by name
//   /api/appdetails   - price and categories for one app
// PCGamingWiki's Cargo API has per-game multiplayer data, including how many
// players are supported online, over LAN and locally. Steam does not publish that.

const CC = (process.env.STEAM_CC || 'de').toLowerCase(); // store country, decides currency
const LANG = process.env.STEAM_LANG || 'german';
const UA = 'lan-vote/1.0 (+https://github.com)';

// Steam category ids.
const CAT = {
  singleplayer: 2,
  multiplayer: 1,
  pvp: 49,
  onlinePvp: 36,
  lanPvp: 47,
  sharedPvp: 37,
  coop: 9,
  onlineCoop: 38,
  lanCoop: 48,
  sharedCoop: 39,
  splitScreen: 24,
  mmo: 20,
  crossPlatform: 27,
};

async function getJson(url, timeoutMs = 8000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

export async function searchSteam(term) {
  const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&cc=${CC}&l=${LANG}`;
  const data = await getJson(url);
  return (data.items || [])
    .filter((i) => i.type === 'app')
    .slice(0, 8)
    .map((i) => ({
      appid: i.id,
      name: i.name,
      image: i.tiny_image || null,
      price: i.price ? formatCents(i.price.final, i.price.currency) : null,
    }));
}

function formatCents(cents, currency) {
  try {
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

// Disk space from the system requirements, e.g. "Speicherplatz: 15 GB verfügbarer
// Speicherplatz" or "Hard Drive: 200 MB". Only lines labelled as disk space count,
// because "Speicher" / "Memory" alone means RAM. Returns GB or null.
export function diskGbFromRequirements(html) {
  if (typeof html !== 'string') return null;
  const items = html.match(/<li>[\s\S]*?<\/li>/gi) || [];
  for (const li of items) {
    const text = li.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!/^(Speicherplatz|Festplatte\w*|Storage|Hard\s*(Drive|Disk)[\w ]*)\s*:/i.test(text)) continue;
    const m = text.match(/(\d+(?:[.,]\d+)?)\s*(TB|GB|MB)/i);
    if (!m) continue;
    const n = Number(m[1].replace(',', '.'));
    const gb = { TB: n * 1024, GB: n, MB: n / 1024 }[m[2].toUpperCase()];
    return Math.round(gb * 10) / 10;
  }
  return null;
}

async function steamDetails(appid) {
  const url = `https://store.steampowered.com/api/appdetails?appids=${appid}&cc=${CC}&l=${LANG}`;
  const data = await getJson(url);
  const entry = data?.[appid];
  if (!entry?.success) return null;
  const d = entry.data;
  const cats = new Set((d.categories || []).map((c) => c.id));
  const has = (...ids) => ids.some((id) => cats.has(id));
  const po = d.price_overview;
  return {
    name: d.name,
    image: d.header_image || null,
    url: `https://store.steampowered.com/app/${appid}/`,
    free: !!d.is_free,
    price: po
      ? {
          final: po.final_formatted || formatCents(po.final, po.currency),
          initial: po.discount_percent ? po.initial_formatted || formatCents(po.initial, po.currency) : null,
          discount: po.discount_percent || 0,
        }
      : null,
    released: d.release_date?.coming_soon ? 'soon' : null,
    diskGb: diskGbFromRequirements(d.pc_requirements?.minimum) ?? diskGbFromRequirements(d.pc_requirements?.recommended),
    modes: {
      // Steam often tags online games only as "Multi-player" (Counter-Strike 2)
      // or "Cross-Platform Multiplayer" (Trackmania), so those count as online too.
      online:
        has(CAT.onlinePvp, CAT.onlineCoop, CAT.mmo, CAT.crossPlatform) ||
        (has(CAT.multiplayer) && !has(CAT.lanPvp, CAT.lanCoop, CAT.sharedPvp, CAT.sharedCoop, CAT.splitScreen)),
      lan: has(CAT.lanPvp, CAT.lanCoop),
      local: has(CAT.sharedPvp, CAT.sharedCoop, CAT.splitScreen),
      coop: has(CAT.coop, CAT.onlineCoop, CAT.lanCoop, CAT.sharedCoop),
      pvp: has(CAT.pvp, CAT.onlinePvp, CAT.lanPvp, CAT.sharedPvp),
      multiplayer: has(CAT.multiplayer, CAT.pvp, CAT.coop, CAT.onlinePvp, CAT.onlineCoop, CAT.lanPvp, CAT.lanCoop, CAT.mmo),
      singleplayer: has(CAT.singleplayer),
    },
  };
}

// PCGamingWiki values: "true", "false", "limited", "hackable", "unknown", "n/a".
const yes = (v) => v === 'true' || v === 'limited' || v === 'hackable';
const playerCount = (v) => {
  const m = String(v ?? '').match(/\d+/);
  return m ? Number(m[0]) : null;
};

async function pcgwMultiplayer(appid) {
  const params = new URLSearchParams({
    action: 'cargoquery',
    tables: 'Infobox_game,Multiplayer',
    join_on: 'Infobox_game._pageID=Multiplayer._pageID',
    fields: [
      'Infobox_game._pageName=page',
      'Multiplayer.Local=local',
      'Multiplayer.Local_players=localPlayers',
      'Multiplayer.LAN=lan',
      'Multiplayer.LAN_players=lanPlayers',
      'Multiplayer.Online=online',
      'Multiplayer.Online_players=onlinePlayers',
    ].join(','),
    where: `Infobox_game.Steam_AppID HOLDS "${Number(appid)}"`,
    limit: '1',
    format: 'json',
  });
  const data = await getJson(`https://www.pcgamingwiki.com/w/api.php?${params}`);
  const row = data?.cargoquery?.[0]?.title;
  if (!row) return null;
  return {
    page: row.page ? `https://www.pcgamingwiki.com/wiki/${encodeURIComponent(row.page.replace(/ /g, '_'))}` : null,
    online: yes(row.online) ? { players: playerCount(row.onlinePlayers) } : row.online === 'false' ? false : null,
    lan: yes(row.lan) ? { players: playerCount(row.lanPlayers) } : row.lan === 'false' ? false : null,
    local: yes(row.local) ? { players: playerCount(row.localPlayers) } : row.local === 'false' ? false : null,
  };
}

// Combine both sources. PCGamingWiki decides where it has an answer, because
// it also knows player counts; Steam's categories fill the gaps.
export async function fetchGameInfo(appid) {
  const [steam, pcgw] = await Promise.allSettled([steamDetails(appid), pcgwMultiplayer(appid)]);
  const s = steam.status === 'fulfilled' ? steam.value : null;
  const p = pcgw.status === 'fulfilled' ? pcgw.value : null;
  if (steam.status === 'rejected') console.warn(`Steam lookup for ${appid} failed: ${steam.reason.message}`);
  if (pcgw.status === 'rejected') console.warn(`PCGamingWiki lookup for ${appid} failed: ${pcgw.reason.message}`);
  if (!s && !p) {
    if (steam.status === 'rejected') throw steam.reason;
    return null;
  }
  const mode = (key) => {
    const fromWiki = p?.[key];
    if (fromWiki) return { players: fromWiki.players };
    if (fromWiki === false && !s?.modes[key]) return false;
    return s?.modes[key] ? { players: null } : false;
  };
  return {
    appid,
    name: s?.name ?? null,
    image: s?.image ?? null,
    url: s?.url ?? `https://store.steampowered.com/app/${appid}/`,
    wiki: p?.page ?? null,
    free: s?.free ?? false,
    diskGb: s?.diskGb ?? null,
    price: s?.price ?? null,
    online: mode('online'),
    lan: mode('lan'),
    local: mode('local'),
    coop: s?.modes.coop ?? false,
    pvp: s?.modes.pvp ?? false,
    singleplayerOnly: s ? s.modes.singleplayer && !s.modes.multiplayer && !p?.online && !p?.lan && !p?.local : false,
  };
}

export { CC as STEAM_CC };
