// Steam accounts in profiles: what people type, and what everyone else gets.
//
// The best thing to share is the friend code: Steam shows it under
// Friends -> Add a Friend, and that is where others type it in. The friend
// code is the account number, and the 17-digit SteamID is that number plus a
// fixed offset, so a friend code gives the profile link and the profile link
// gives the friend code. Custom profile links (steamcommunity.com/id/name) are
// looked up to find the SteamID.

const BASE = 76561197960265728n;

export class SteamInputError extends Error {}

const HELP = 'Enter your Steam friend code (Steam: Friends → Add a Friend) or your profile link (steamcommunity.com/…).';

// Reads what someone typed. Returns { id64 } or { vanity }; throws SteamInputError.
export function parseSteamInput(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/^\d{1,10}$/.test(s)) {
    const n = BigInt(s);
    if (n < 1n || n > 4294967295n) throw new SteamInputError(`That is not a friend code. ${HELP}`);
    return { id64: String(BASE + n) };
  }
  if (/^7656119\d{10}$/.test(s)) return { id64: s };
  const url = s.match(/^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(profiles|id)\/([^\s/?#]+)\/?(?:[?#].*)?$/i);
  if (url) {
    if (url[1].toLowerCase() === 'profiles') {
      if (/^7656119\d{10}$/.test(url[2])) return { id64: url[2] };
      throw new SteamInputError(`That profile link looks broken. ${HELP}`);
    }
    if (/^[A-Za-z0-9_-]{2,32}$/.test(url[2])) return { vanity: url[2] };
    throw new SteamInputError(`That profile link looks broken. ${HELP}`);
  }
  if (/s\.team\/p\//i.test(s)) {
    throw new SteamInputError(`Quick invite links expire. ${HELP}`);
  }
  throw new SteamInputError(`A Steam name alone is not enough to find you. ${HELP}`);
}

// What is stored: the SteamID, or "id/<name>" when a custom link could not be looked up.
export function storedValue(parsed) {
  return parsed.id64 ?? `id/${parsed.vanity}`;
}

// What everyone sees, from the stored value.
export function describeSteam(stored) {
  if (!stored) return null;
  if (/^7656119\d{10}$/.test(stored)) {
    return {
      friendCode: String(BigInt(stored) - BASE),
      url: `https://steamcommunity.com/profiles/${stored}`,
      addUrl: `steam://friends/add/${stored}`, // opens "add friend" in the Steam app on a PC
    };
  }
  const vanity = stored.match(/^id\/([A-Za-z0-9_-]{2,32})$/);
  if (vanity) return { friendCode: null, url: `https://steamcommunity.com/id/${vanity[1]}`, addUrl: null };
  return { friendCode: null, url: null, addUrl: null, invalid: stored }; // entered before the format was checked
}

// Looks up a custom profile link. Returns the SteamID, null if the profile
// does not exist, or undefined if Steam could not be asked.
export async function resolveVanity(name, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`https://steamcommunity.com/id/${encodeURIComponent(name)}/?xml=1`, {
      headers: { 'User-Agent': 'LanVoteApp/1.0 (LAN party game voting)' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return undefined;
    const xml = await res.text();
    const id = xml.match(/<steamID64>\s*(7656119\d{10})\s*<\/steamID64>/);
    if (id) return id[1];
    if (/<error>/i.test(xml)) return null;
    return undefined;
  } catch {
    return undefined;
  }
}
