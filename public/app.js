// LAN Vote frontend: plain JS, no build step.

import { playReveal } from './reveal.js';
import { places } from './places.js';

const app = document.getElementById('app');

// ---------- tiny helpers ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.setAttribute('style', v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

let toastTimer;
function toast(msg, bad = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 2600);
}

async function attempt(fn) {
  try {
    await fn();
  } catch (e) {
    if (e.status === 401) return showAuth();
    toast(e.message, true);
  }
}

// ---------- game details (Steam / GOG / PCGamingWiki / CheapShark) ----------

const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null);

function priceView(info) {
  if (!info) return null;
  if (info.free) return h('span', { class: 'price free' }, 'Free');
  if (!info.price) return null;
  return h('span', { class: 'price' },
    info.price.initial && h('s', { class: 'muted' }, info.price.initial), ' ',
    h('strong', {}, info.price.final),
    info.price.discount > 0 && h('span', { class: 'discount' }, `-${info.price.discount}%`));
}

// A mode is false (not supported), null (unknown) or { players: number|null }.
function modeBadge(label, mode) {
  if (!mode) return null;
  return h('span', { class: 'tag' }, label, mode.players ? h('span', { class: 'players' }, ` 👥 ${mode.players}`) : null);
}

// Manual values (set in the app) win over Steam / PCGamingWiki data.
function effectiveModes(g) {
  const info = g.info;
  const pick = (manual, fromInfo) => {
    if (manual === false) return false;
    if (manual === true) return { players: fromInfo?.players ?? null };
    return fromInfo || false;
  };
  return {
    lan: pick(g.lan, info?.lan),
    online: pick(g.online, info?.online),
    local: info?.local || false,
  };
}

function gameDetails(g, { compact = false } = {}) {
  const info = g.info;
  const modes = effectiveModes(g);
  // With a manual max player count, show it once instead of per mode.
  const perMode = g.players ? (m) => (m ? { players: null } : m) : (m) => m;
  const tags = [
    modeBadge('LAN', perMode(modes.lan)),
    modeBadge('Online', perMode(modes.online)),
    modeBadge('Same PC', perMode(modes.local)),
    g.players && h('span', { class: 'tag' }, h('span', { class: 'players' }, `👥 up to ${g.players}`)),
    (g.size_gb ?? info?.diskGb) != null && h('span', { class: 'tag', title: 'Disk space' }, `💾 ${formatGb(g.size_gb ?? info.diskGb)}`),
    info?.multiplayer && !modes.lan && !modes.online && !modes.local && h('span', { class: 'tag' }, 'Multiplayer'),
    info?.coop && h('span', { class: 'tag' }, 'Co-op'),
    info?.singleplayerOnly && !g.lan && !g.online && h('span', { class: 'tag dim' }, 'Singleplayer only'),
  ].filter(Boolean);
  const links = compact ? [] : [
    g.steam_appid && h('a', { href: safeUrl(info?.url) || `https://store.steampowered.com/app/${g.steam_appid}/`, target: '_blank', rel: 'noopener noreferrer' }, 'Steam ↗'),
    g.gog_id && safeUrl(info?.url) && h('a', { href: info.url, target: '_blank', rel: 'noopener noreferrer' }, 'GOG ↗'),
    safeUrl(info?.wiki) && h('a', { href: info.wiki, target: '_blank', rel: 'noopener noreferrer' }, 'PCGamingWiki ↗'),
    safeUrl(g.link) && h('a', { href: g.link, target: '_blank', rel: 'noopener noreferrer' }, `🔗 ${linkLabel(g.link)}`),
  ].filter(Boolean);
  const price = priceView(info);
  // The full price list is shown separately in full width (see dealsRow); the ballot shows the cheapest price.
  const deals = compact ? dealsView(g.deals, { compact }) : null;
  if (!price && !tags.length && !links.length && !deals) {
    return (g.steam_appid || g.gog_id) && !info && !compact ? h('div', { class: 'muted small' }, 'Loading store info…') : null;
  }
  return h('div', { class: 'details' },
    (price || tags.length > 0) && h('div', { class: 'tags' }, price, tags),
    deals,
    links.length > 0 && h('div', { class: 'links small' }, links));
}

const usd = (n) => `$${n.toFixed(2)}`;
const formatGb = (gb) => (gb < 1 ? `${Math.round(gb * 1024)} MB` : `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`);

// Prices in other stores (CheapShark, USD). Compact: just the cheapest.
function dealsView(d, { compact }) {
  if (!d?.deals?.length) return null;
  const best = d.deals[0];
  const line = h('span', {}, 'Cheapest: ', h('strong', {}, usd(best.price)), ` at ${best.store}`,
    best.discount > 0 ? h('span', { class: 'muted' }, ` (-${best.discount}%)`) : null);
  if (compact) return h('div', { class: 'deals small muted' }, line);
  const rows = d.deals.map((x) => h('li', {},
    h('a', { href: safeUrl(x.url), target: '_blank', rel: 'noopener noreferrer' }, x.store, ' ↗'),
    h('span', {},
      x.discount > 0 && h('s', { class: 'muted' }, usd(x.retail)), ' ',
      h('strong', {}, usd(x.price)),
      x.discount > 0 && h('span', { class: 'discount' }, `-${x.discount}%`))));
  if (d.deals.length === 1) return h('div', { class: 'deals small' }, line, ' ', h('a', { href: safeUrl(best.url), target: '_blank', rel: 'noopener noreferrer' }, '↗'));
  return h('details', { class: 'deals small' },
    h('summary', {}, line, h('span', { class: 'muted' }, ` · ${d.deals.length} stores`)),
    h('ul', { class: 'deal-list' }, rows));
}

// ---------- ratings ----------

const SCALES = [
  { key: 'fun', label: 'Fun', values: ['★', '★★', '★★★', '★★★★', '★★★★★'] },
  { key: 'setup', label: 'Setup effort', hint: 'until it finally runs', values: ['Plug & play', 'Easy', 'Some setup', 'Fiddly', 'Painful'] },
  { key: 'length', label: 'Round length', values: ['< 10 min', '10–30 min', '30–60 min', '1–2 h', '2 h+'] },
  { key: 'skill', label: 'Luck or skill', values: ['Pure luck', 'Mostly luck', 'Mixed', 'Mostly skill', 'Pure skill'] },
];
const scaleLabel = (key, avg) => SCALES.find((s) => s.key === key).values[Math.min(4, Math.max(0, Math.round(avg) - 1))];

// One line with the averages, e.g. "★ 4.3 · Plug & play · 10–30 min · Mostly skill · 5 ratings".
function ratingSummary(g, { compact = false } = {}) {
  const r = g.ratings;
  if (!r?.count) return null;
  const parts = [
    r.fun != null && h('span', { class: 'stars' }, `★ ${r.fun.toFixed(1)}`),
    !compact && r.setup != null && h('span', { title: 'Setup effort' }, `🔧 ${scaleLabel('setup', r.setup)}`),
    r.length != null && h('span', { title: 'Round length' }, `⏱ ${scaleLabel('length', r.length)}`),
    !compact && r.skill != null && h('span', { title: 'Luck or skill' }, `🎲 ${scaleLabel('skill', r.skill)}`),
    r.soren != null && h('span', {
      class: 'soren',
      title: `${r.soren}% of ${r.sorenCount} ${r.sorenCount === 1 ? 'person says' : 'people say'} Sören is too good at this`,
    }, compact ? `😤 Sören ${r.soren}%` : `😤 Sören too good: ${r.soren}%`),
  ].filter(Boolean);
  if (!parts.length) return null;
  return h('div', { class: 'rating-summary small' }, parts,
    !compact && h('span', { class: 'muted' }, `${r.count} ${r.count === 1 ? 'rating' : 'ratings'}`));
}

// Fields for link, max players, LAN and online. Used when adding and when editing a game.
function detailFields(g = {}) {
  const flagSelect = (label, value) => h('label', { class: 'field' }, h('span', { class: 'muted small' }, label),
    h('select', {},
      h('option', { value: '', selected: value == null }, 'Auto'),
      h('option', { value: 'yes', selected: value === true }, 'Yes'),
      h('option', { value: 'no', selected: value === false }, 'No')));
  const link = h('input', { placeholder: 'Link (optional), e.g. website or download', inputMode: 'url', autocapitalize: 'none', maxLength: 500, value: g.link || '' });
  const players = h('input', { placeholder: 'e.g. 8', inputMode: 'numeric', type: 'number', min: 1, max: 1000, value: g.players ?? '' });
  const size = h('input', { placeholder: 'e.g. 20', inputMode: 'decimal', type: 'number', min: 0.1, max: 10000, step: 0.1, value: g.size_gb ?? '' });
  const lan = flagSelect('LAN', g.lan);
  const online = flagSelect('Online', g.online);
  const flag = (el) => ({ yes: true, no: false })[el.querySelector('select').value] ?? null;
  return {
    el: h('div', { class: 'stack' },
      link,
      h('div', { class: 'fields' },
        h('label', { class: 'field' }, h('span', { class: 'muted small' }, 'Max players'), players),
        h('label', { class: 'field' }, h('span', { class: 'muted small' }, 'Disk (GB)'), size),
        lan, online)),
    values: () => ({
      link: link.value.trim() || null,
      players: players.value ? Number(players.value) : null,
      sizeGb: size.value ? Number(size.value) : null,
      lan: flag(lan),
      online: flag(online),
    }),
    reset: () => {
      link.value = '';
      players.value = '';
      size.value = '';
      lan.querySelector('select').value = '';
      online.querySelector('select').value = '';
    },
  };
}

// Steam cover; falls back to the placeholder if the image cannot load.
function coverImg(src) {
  const img = h('img', { class: 'cover', src, alt: '', loading: 'lazy', width: 92, height: 43 });
  img.addEventListener('error', () => img.replaceWith(h('div', { class: 'cover ph' }, '🎮')), { once: true });
  return img;
}

function linkLabel(u) {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return 'Link';
  }
}

// ---------- routing ----------

let stopRoom = null;

async function router() {
  if (stopRoom) {
    stopRoom();
    stopRoom = null;
  }
  const me = await api('GET', '/api/me').catch(() => ({ user: null }));
  if (!me.user) return showAuth();
  const m = location.hash.match(/^#\/party\/(\d+)/);
  if (m) return showRoom(Number(m[1]), me.user);
  const join = location.hash.match(/^#\/join\/([A-Z0-9]+)/i);
  if (join) {
    try {
      const { room } = await api('POST', '/api/rooms/join', { code: join[1] });
      location.hash = `#/party/${room.id}`;
      return;
    } catch (e) {
      toast(e.message, true);
      location.hash = '';
    }
  }
  showHome(me);
}
window.addEventListener('hashchange', router);

// ---------- login / register ----------

function showAuth() {
  let mode = 'guest';
  const err = h('div', { class: 'error' });
  const username = h('input', { placeholder: 'Username', autocomplete: 'username', autocapitalize: 'none', maxLength: 24 });
  const password = h('input', { placeholder: 'Password', type: 'password', autocomplete: 'current-password' });
  const submit = h('button', { class: 'big', type: 'submit' }, 'Log in');
  const tabs = h('div', { class: 'tabs' });

  function setMode(m) {
    mode = m;
    fill(tabs, 
      h('button', { type: 'button', class: mode === 'guest' ? 'on' : '', onclick: () => setMode('guest') }, 'Guest'),
      h('button', { type: 'button', class: mode === 'login' ? 'on' : '', onclick: () => setMode('login') }, 'Log in'),
      h('button', { type: 'button', class: mode === 'register' ? 'on' : '', onclick: () => setMode('register') }, 'Sign up'),
    );
    submit.textContent = { guest: 'Join as guest', login: 'Log in', register: 'Create account' }[mode];
    username.placeholder = mode === 'login' ? 'Username' : 'Your name';
    password.hidden = mode === 'guest';
    hint.textContent = mode === 'guest'
      ? 'No password needed. This phone remembers you for 30 days, and you can set a password later.'
      : '';
    password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    password.placeholder = mode === 'login' ? 'Password' : 'Password (6+ characters)';
    err.textContent = '';
  }
  const hint = h('p', { class: 'muted small', style: 'margin:0' });
  setMode('guest');

  const form = h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      submit.disabled = true;
      try {
        const url = { guest: '/api/guest', login: '/api/login', register: '/api/register' }[mode];
        await api('POST', url, {
          username: username.value,
          password: mode === 'guest' ? undefined : password.value,
        });
        router();
      } catch (e2) {
        err.textContent = e2.message;
      } finally {
        submit.disabled = false;
      }
    },
  }, username, password, hint, err, submit);

  fill(app, 
    h('div', { class: 'hero' }, h('div', { class: 'logo' }, '🎮'), h('h1', {}, 'LAN Vote'),
      h('p', { class: 'muted' }, 'Pick what the party plays next.')),
    h('div', { class: 'panel' }, tabs, form),
  );
  username.focus();
}

// ---------- home: your parties ----------

function showHome(me) {
  const nameInput = h('input', { placeholder: 'Party name, e.g. Winter LAN 2026', maxLength: 40 });
  const codeInput = h('input', { placeholder: 'Party code', autocapitalize: 'characters', maxLength: 6, style: 'text-transform:uppercase' });

  const create = h('form', {
    class: 'row',
    onsubmit: (e) => {
      e.preventDefault();
      attempt(async () => {
        const { room } = await api('POST', '/api/rooms', { name: nameInput.value });
        location.hash = `#/party/${room.id}`;
      });
    },
  }, h('div', { class: 'grow' }, nameInput), h('button', {}, 'Create'));

  const join = h('form', {
    class: 'row',
    onsubmit: (e) => {
      e.preventDefault();
      attempt(async () => {
        const { room } = await api('POST', '/api/rooms/join', { code: codeInput.value });
        location.hash = `#/party/${room.id}`;
      });
    },
  }, h('div', { class: 'grow' }, codeInput), h('button', {}, 'Join'));

  const list = me.rooms.length
    ? h('ul', { class: 'list' }, me.rooms.map((r) =>
        h('li', {},
          h('div', { class: 'grow' },
            h('div', {}, h('strong', {}, r.name)),
            h('div', { class: 'muted small' }, `${r.members} ${r.members === 1 ? 'person' : 'people'} · code ${r.code}`)),
          h('button', { class: 'ghost', onclick: () => (location.hash = `#/party/${r.id}`) }, 'Open'))))
    : h('p', { class: 'muted' }, 'You are not in a party yet. Create one or join with a code.');

  fill(app, 
    h('div', { class: 'between' },
      h('h1', {}, '🎮 LAN Vote'),
      h('button', { class: 'link', onclick: logout }, 'Log out')),
    h('p', { class: 'muted' }, 'Logged in as ', h('strong', {}, me.user.username), me.user.guest ? ' (guest)' : ''),
    me.user.guest && guestUpgrade(),
    h('div', { class: 'panel' }, h('h2', {}, 'Your parties'), list),
    h('div', { class: 'panel stack' }, h('h2', {}, '🎮 Your Steam account'),
      me.user.steam && !me.user.steam.invalid && h('div', {}, steamView(me.user.steam)),
      steamForm(me.user.steam, { onSaved: (v) => { me.user.steam = v; showHome(me); } })),
    h('div', { class: 'panel stack' }, h('h2', {}, 'Join a party'), join),
    h('div', { class: 'panel stack' }, h('h2', {}, 'Host a new party'), create),
  );
}

// ---------- Steam accounts ----------
// The server only accepts a friend code or a profile link (see steamid.js)
// and sends back { friendCode, url, addUrl }, or { invalid } for old free text.

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    prompt('Copy this:', text);
  }
}

// "steam://" links open the Steam app, which only exists on computers.
const hasSteamApp = matchMedia('(pointer: fine)').matches;

function steamView(d) {
  if (d.invalid) return h('span', { class: 'steam-name muted' }, `"${d.invalid}" (not a friend code or link)`);
  return h('span', { class: 'steam-name' },
    d.friendCode && h('span', {}, 'Code ', h('strong', { class: 'mono' }, d.friendCode)),
    d.friendCode && h('button', { type: 'button', class: 'link small', 'aria-label': `Copy friend code ${d.friendCode}`, onclick: () => copyText(d.friendCode) }, 'Copy'),
    d.url && h('a', { href: d.url, target: '_blank', rel: 'noopener' }, 'Profile ↗'),
    hasSteamApp && d.addUrl && h('a', { href: d.addUrl, title: 'Opens "Add friend" in the Steam app' }, '➕ Add on Steam'));
}

// Form to set your Steam friend code or profile link. Everyone in your parties sees it.
function steamForm(current, { onSaved, onCancel } = {}) {
  const input = h('input', {
    value: current?.friendCode || current?.url || current?.invalid || '',
    placeholder: 'Friend code, e.g. 12345678, or profile link',
    maxLength: 200,
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: false,
    'aria-label': 'Your Steam friend code or profile link',
  });
  const error = h('p', { class: 'form-error', role: 'alert' });
  const save = h('button', { class: 'grow' }, 'Save');
  return h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = '';
      save.disabled = true;
      try {
        const r = await api('POST', '/api/me/profile', { steam: input.value });
        toast(!r.steam ? 'Steam account removed' : r.steam.friendCode ? `Saved: friend code ${r.steam.friendCode}` : 'Saved: profile link');
        onSaved?.(r.steam);
      } catch (err) {
        error.textContent = err.message;
        input.focus();
      } finally {
        save.disabled = false;
      }
    },
  },
    input,
    error,
    h('div', { class: 'muted small' },
      'Best is your friend code: in Steam, open ', h('strong', {}, 'Friends → Add a Friend'),
      ' and copy "Your Friend Code". Your profile link works too. A Steam name alone does not, because names are not unique. Everyone in your parties can see it.'),
    h('div', { class: 'row' },
      save,
      onCancel && h('button', { type: 'button', class: 'ghost', onclick: onCancel }, 'Cancel')));
}

// Lets a guest set a password, so they keep their account and can log in elsewhere.
function guestUpgrade() {
  const pw = h('input', { type: 'password', placeholder: 'New password (6+ characters)', autocomplete: 'new-password' });
  const box = h('div', { class: 'panel stack' },
    h('p', { class: 'muted small', style: 'margin:0' },
      "You're a guest. If you log out or switch phones, this name is gone. Set a password to keep it:"),
    h('form', {
      class: 'row',
      onsubmit: (e) => {
        e.preventDefault();
        attempt(async () => {
          await api('POST', '/api/me/password', { password: pw.value });
          toast('Password saved. You can now log in anywhere.');
          router();
        });
      },
    }, h('div', { class: 'grow' }, pw), h('button', {}, 'Save')));
  return box;
}

async function logout() {
  await api('POST', '/api/logout', {}).catch(() => {});
  location.hash = '';
  showAuth();
}

// ---------- party room ----------

function showRoom(roomId, user) {
  let state = null;
  let draft = null; // array of game ids, the ballot being edited
  let draftPollId = null;
  let draftDirty = false;
  let editingId = null; // game whose details are being edited
  let editor = null; // { id, fields } kept across live re-renders so typing is not lost
  let rater = null; // { id, values } the rating being edited, kept across live re-renders
  let closed = false;
  let steamEditor = null; // the open Steam name form, kept across live re-renders
  let show = null; // the result show that is playing: { pollId, close }

  const title = h('h1', {}, '…');
  const codeBox = h('div');
  const membersBox = h('div', { class: 'panel' });
  const voteBox = h('div');
  const gamesList = h('div');
  // Add-game form: type a name, optionally pick the matching Steam or GOG game, optionally add a link.
  const gameInput = h('input', { placeholder: 'Add a game, e.g. Trackmania', maxLength: 60, autocomplete: 'off' });
  const addDetails = detailFields();
  const suggestions = h('div', { class: 'suggest' });
  const picked = h('div');
  let pickedSteam = null; // the picked store game: { source: 'steam'|'gog', appid|gogId, name }
  let searchTimer;
  let searchSeq = 0;

  function renderPicked() {
    fill(picked, pickedSteam && h('div', { class: 'chip steam-chip' },
      h('span', {}, pickedSteam.source === 'gog' ? '✓ GOG: ' : '✓ Steam: '), h('strong', {}, pickedSteam.name),
      h('button', { type: 'button', class: 'link', 'aria-label': 'Not this game', onclick: () => { pickedSteam = null; renderPicked(); } }, '✕')));
  }
  gameInput.addEventListener('input', () => {
    if (pickedSteam && gameInput.value.trim() !== pickedSteam.name) {
      pickedSteam = null;
      renderPicked();
    }
    clearTimeout(searchTimer);
    const q = gameInput.value.trim();
    if (q.length < 2 || pickedSteam) return fill(suggestions);
    searchTimer = setTimeout(async () => {
      const seq = ++searchSeq;
      const res = await api('GET', `/api/games/search?q=${encodeURIComponent(q)}`).catch(() => ({ items: [] }));
      if (seq !== searchSeq || pickedSteam) return;
      fill(suggestions, res.items.length > 0 && [
        h('div', { class: 'muted small' }, 'Pick the game to show prices and player info:'),
        res.items.map((it) => h('button', {
          type: 'button',
          class: 'suggest-item',
          onclick: () => {
            pickedSteam = it.source === 'gog'
              ? { source: 'gog', gogId: it.gogId, name: it.name }
              : { source: 'steam', appid: it.appid, name: it.name };
            gameInput.value = it.name;
            fill(suggestions);
            renderPicked();
          },
        },
          it.image ? h('img', { src: it.image, alt: '', loading: 'lazy' }) : h('span', { class: 'thumb-ph' }),
          h('span', { class: 'grow' }, it.name, ' ', h('span', { class: 'store-badge' + (it.source === 'gog' ? ' gog' : '') }, it.source === 'gog' ? 'GOG' : 'Steam')),
          h('span', { class: 'muted small' }, it.price || '')),
        ),
        h('div', { class: 'muted small' }, 'Not listed? Just tap Add.'),
      ]);
    }, 300);
  });

  const addForm = h('form', {
    class: 'stack',
    onsubmit: (e) => {
      e.preventDefault();
      const name = gameInput.value.trim();
      if (!name) return;
      attempt(async () => {
        await api('POST', `/api/rooms/${roomId}/games`, {
          name,
          appid: pickedSteam?.appid ?? null,
          gogId: pickedSteam?.gogId ?? null,
          ...addDetails.values(),
        });
        gameInput.value = '';
        addDetails.reset();
        pickedSteam = null;
        renderPicked();
        fill(suggestions);
        toast(`Added ${name}`);
        refresh();
      });
    },
  },
    h('div', { class: 'row' }, h('div', { class: 'grow' }, gameInput), h('button', {}, 'Add')),
    picked,
    suggestions,
    h('details', { class: 'more' }, h('summary', {}, 'More: link, players, disk space, LAN / online'), addDetails.el));

  fill(app, 
    h('div', { class: 'between' },
      h('button', { class: 'link', onclick: () => (location.hash = '') }, '← Parties'),
      h('button', { class: 'link', onclick: logout }, 'Log out')),
    title,
    codeBox,
    voteBox,
    h('div', { class: 'panel stack' }, h('h2', {}, 'Games'), addForm, gamesList),
    membersBox,
  );

  // Live updates: the server pings "changed" and we reload the room state.
  let es;
  let refreshTimer;
  function connect() {
    es = new EventSource(`/api/rooms/${roomId}/events`);
    es.addEventListener('changed', () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(refresh, 80);
    });
    es.addEventListener('kicked', () => {
      closed = true;
      es.close();
      alert('The host removed you from this party.');
      location.hash = '';
    });
    es.onerror = () => {
      // EventSource reconnects by itself; make sure we are still logged in.
      if (es.readyState === EventSource.CLOSED && !closed) setTimeout(connect, 3000);
    };
  }
  connect();
  const onVisible = () => document.visibilityState === 'visible' && refresh();
  document.addEventListener('visibilitychange', onVisible);
  stopRoom = () => {
    closed = true;
    es.close();
    show?.close();
    document.removeEventListener('visibilitychange', onVisible);
  };

  async function refresh() {
    try {
      state = await api('GET', `/api/rooms/${roomId}`);
    } catch (e) {
      if (e.status === 401) return showAuth();
      toast(e.message, true);
      location.hash = '';
      return;
    }
    if (closed) return;
    maybePlayShow();
    const poll = state.poll;
    if (poll && poll.status === 'open' && (draftPollId !== poll.id || !draftDirty)) {
      draft = [...(poll.myBallot || [])];
      draftPollId = poll.id;
      draftDirty = false;
    }
    render();
  }

  // When a vote ends with a show, every phone in the room plays it, starting
  // together shortly after the vote ended. Each phone plays it only once.
  function maybePlayShow() {
    const poll = state.poll;
    if (!poll || poll.status !== 'closed' || poll.revealMode === 'instant' || !poll.result) return;
    const key = `shown-${poll.id}`;
    if (show?.pollId === poll.id || localStorage.getItem(key)) return;
    const skew = state.now - Date.now(); // server clock minus this phone's clock
    const endedAt = poll.closedAt - skew;
    if (Date.now() - endedAt > 60_000) return; // too late, just show the results
    localStorage.setItem(key, '1');
    playShow(poll, poll.revealMode, endedAt + 1500);
  }

  function playShow(poll, mode, startAt) {
    show?.close();
    const s = playReveal({
      poll, games: state.games, mode, startAt,
      onClose: () => { if (show === s) show = null; },
    });
    s.pollId = poll.id;
    show = s;
  }

  const nameOf = (id) => state.members.find((m) => m.id === id)?.username || 'Someone';

  // Everyone's Steam accounts, so people can add each other as friends.
  function steamList() {
    const mine = state.members.find((m) => m.id === state.me.id)?.steam;
    const listed = state.members.filter((m) => m.steam);
    const missing = !mine || mine.invalid;
    const open = () => {
      steamEditor = steamForm(mine, {
        onSaved: () => { steamEditor = null; refresh(); },
        onCancel: () => { steamEditor = null; render(); },
      });
      render();
      steamEditor.querySelector('input').focus();
    };
    return h('div', { class: 'stack', style: 'margin-top:14px; gap:8px' },
      h('div', { class: 'muted small' }, '🎮 Steam'),
      listed.length
        ? h('ul', { class: 'list steam-list' }, listed.map((m) => h('li', {},
            h('strong', { class: 'steam-user' }, m.username),
            h('span', { class: 'grow' }, steamView(m.steam)))))
        : h('p', { class: 'muted small', style: 'margin:0' }, 'Nobody has added their Steam account yet.'),
      steamEditor || (missing
        ? h('div', { class: 'callout' },
            h('div', {}, mine?.invalid
              ? 'Your Steam entry is not a friend code or link, so nobody can find you with it. Please update it.'
              : 'Add your Steam friend code, so the others can add you as a friend in seconds.'),
            h('button', { type: 'button', onclick: open }, mine ? 'Update my Steam account' : 'Add my friend code'))
        : h('button', { type: 'button', class: 'link small', style: 'align-self:flex-start', onclick: open }, '✎ Change your Steam account')));
  }

  function gameRater(g) {
    if (!rater || rater.id !== g.id) rater = { id: g.id, values: { fun: null, setup: null, length: null, skill: null, soren: null, ...(g.myRating || {}) } };
    const { values } = rater;
    const rows = SCALES.map((sc) => h('div', { class: 'scale' },
      h('div', { class: 'small' }, h('strong', {}, sc.label), sc.hint ? h('span', { class: 'muted' }, ` (${sc.hint})`) : null),
      h('div', { class: 'seg' + (sc.key === 'fun' ? ' stars-seg' : '') }, sc.values.map((label, i) => h('button', {
        type: 'button',
        class: values[sc.key] === i + 1 ? 'on' : '',
        'aria-pressed': String(values[sc.key] === i + 1),
        'aria-label': `${sc.label}: ${label}`,
        onclick: () => {
          values[sc.key] = values[sc.key] === i + 1 ? null : i + 1; // tap again to clear
          render();
        },
      }, sc.key === 'fun' ? '★'.repeat(i + 1) : label)))));
    // Yes / no, tap again to clear. Shown as a percentage on the game.
    rows.push(h('div', { class: 'scale' },
      h('div', { class: 'small' }, h('strong', {}, '😤 Is Sören too good at this game?')),
      h('div', { class: 'seg seg-2' }, [[true, 'Yes, way too good'], [false, 'No, we have a chance']].map(([v, label]) => h('button', {
        type: 'button',
        class: values.soren === v ? 'on' : '',
        'aria-pressed': String(values.soren === v),
        'aria-label': `Sören too good: ${v ? 'yes' : 'no'}`,
        onclick: () => {
          values.soren = values.soren === v ? null : v;
          render();
        },
      }, label)))));
    const close = () => { rater = null; render(); };
    return h('div', { class: 'editor li-full stack' },
      h('div', { class: 'muted small' }, 'Your rating. Skip anything you do not know; tap again to clear.'),
      rows,
      h('div', { class: 'row' },
        h('button', {
          type: 'button',
          class: 'grow',
          onclick: () => attempt(async () => {
            await api('POST', `/api/rooms/${roomId}/games/${g.id}/rating`, values);
            rater = null;
            toast(`Rated ${g.name}`);
            refresh();
          }),
        }, 'Save rating'),
        h('button', { type: 'button', class: 'ghost', onclick: close }, 'Cancel')));
  }

  function gameEditor(g) {
    if (!editor || editor.id !== g.id) editor = { id: g.id, fields: detailFields(g) };
    const { fields } = editor;
    return h('form', {
      class: 'editor stack',
      onsubmit: (e) => {
        e.preventDefault();
        attempt(async () => {
          await api('PATCH', `/api/rooms/${roomId}/games/${g.id}`, fields.values());
          editingId = null;
          editor = null;
          toast(`Saved ${g.name}`);
          refresh();
        });
      },
    },
      h('div', { class: 'muted small' }, 'Empty or "Auto" uses Steam data where available.'),
      fields.el,
      h('div', { class: 'row' },
        h('button', { class: 'grow' }, 'Save'),
        h('button', { type: 'button', class: 'ghost', onclick: () => { editingId = null; editor = null; render(); } }, 'Cancel')));
  }

  function render() {
    const { room, me } = state;
    title.textContent = room.name;
    const isHost = room.ownerId === me.id;

    const inviteUrl = `${location.origin}/#/join/${room.code}`;
    fill(codeBox, 
      h('div', { class: 'row', style: 'margin:6px 0 4px;flex-wrap:wrap' },
        h('span', { class: 'muted' }, 'Party code'),
        h('span', { class: 'code' }, room.code),
        h('button', {
          class: 'ghost',
          onclick: async () => {
            const text = `Join my LAN party "${room.name}" on LAN Vote: ${inviteUrl}`;
            if (navigator.share) navigator.share({ title: 'LAN Vote', text, url: inviteUrl }).catch(() => {});
            else {
              await navigator.clipboard?.writeText(inviteUrl);
              toast('Invite link copied');
            }
          },
        }, 'Invite')),
    );

    // games
    fill(gamesList, state.games.length
      ? h('ul', { class: 'list' }, state.games.map((g) =>
          h('li', { class: 'game' },
            g.info?.image ? coverImg(g.info.image) : h('div', { class: 'cover ph' }, '🎮'),
            h('div', { class: 'grow' },
              h('div', {}, h('strong', {}, g.name)),
              gameDetails(g),
              ratingSummary(g),
              h('div', { class: 'muted small' }, `added by ${g.added_by_name} · `,
                h('button', {
                  type: 'button',
                  class: 'link small',
                  onclick: () => {
                    rater = rater?.id === g.id ? null : { id: g.id, values: { fun: null, setup: null, length: null, skill: null, ...(g.myRating || {}) } };
                    render();
                  },
                }, g.myRating ? '⭐ Your rating' : '⭐ Rate'))),
            (g.added_by === me.id || isHost) && h('button', {
              class: 'icon',
              title: 'Edit',
              'aria-label': `Edit ${g.name}`,
              onclick: () => {
                editingId = editingId === g.id ? null : g.id;
                render();
              },
            }, '✎'),
            (g.added_by === me.id || isHost) && h('button', {
              class: 'icon',
              title: 'Remove',
              'aria-label': `Remove ${g.name}`,
              onclick: () => {
                if (!confirm(`Remove ${g.name}?`)) return;
                attempt(async () => {
                  await api('DELETE', `/api/rooms/${roomId}/games/${g.id}`);
                  refresh();
                });
              },
            }, '✕'),
            g.deals?.deals?.length > 0 && h('div', { class: 'li-full' }, dealsView(g.deals, { compact: false })),
            rater?.id === g.id && gameRater(g),
            editingId === g.id && gameEditor(g))))
      : h('p', { class: 'muted' }, 'No games yet. Add the first one!'));

    // members
    const voted = new Set(state.poll?.status === 'open' ? state.poll.voterIds : []);
    const online = new Set(state.online);
    fill(membersBox, 
      h('h2', {}, `People (${state.members.length})`),
      h('div', {}, state.members.map((m) =>
        h('span', { class: 'chip' },
          h('span', { class: 'dot' + (online.has(m.id) ? ' on' : '') }),
          m.username,
          m.id === room.ownerId && h('span', { class: 'muted small' }, 'host'),
          m.guest && h('span', { class: 'muted small' }, 'guest'),
          voted.has(m.id) && h('span', { class: 'badge' }, '✓ voted'),
          isHost && m.id !== me.id && h('button', {
            class: 'kick',
            title: 'Remove from party',
            'aria-label': `Remove ${m.username}`,
            onclick: () => {
              if (!confirm(`Remove ${m.username} from the party? They cannot rejoin with the code unless you let them back in.`)) return;
              attempt(async () => {
                await api('POST', `/api/rooms/${roomId}/members/${m.id}/kick`, {});
                toast(`${m.username} was removed`);
                refresh();
              });
            },
          }, '✕')))),
      steamList(),
      isHost && state.banned.length > 0 && h('div', { class: 'stack', style: 'margin-top:10px' },
        h('div', { class: 'muted small' }, 'Removed from this party:'),
        h('ul', { class: 'list' }, state.banned.map((b) => h('li', {},
          h('span', { class: 'grow' }, b.username),
          h('button', {
            class: 'ghost',
            onclick: () => attempt(async () => {
              await api('DELETE', `/api/rooms/${roomId}/bans/${b.id}`);
              toast(`${b.username} can join again`);
              refresh();
            }),
          }, 'Let back in'))))),
      !isHost && h('button', {
        class: 'link small',
        onclick: () => {
          if (!confirm('Leave this party?')) return;
          attempt(async () => {
            await api('POST', `/api/rooms/${roomId}/leave`, {});
            location.hash = '';
          });
        },
      }, 'Leave party'),
    );

    renderVote(isHost);
  }

  function renderVote(isHost) {
    const { poll, me } = state;
    const canManage = poll && (poll.startedBy === me.id || isHost);

    const startBtn = h('button', {
      class: 'big',
      disabled: state.games.length < 2,
      onclick: () => attempt(async () => {
        await api('POST', `/api/rooms/${roomId}/polls`, {});
        refresh();
      }),
    }, state.games.length < 2
      ? `Add ${state.games.length ? 'one more game' : 'two games'} to start a vote`
      : poll ? '🗳️ Start a new vote' : '🗳️ Start live vote');

    if (!poll || poll.status !== 'open') {
      fill(voteBox, 
        h('div', { class: 'panel stack' },
          h('div', { class: 'between' }, h('h2', { style: 'margin:0' }, 'Live vote'), poll && h('span', { class: 'pill done' }, 'Finished')),
          poll?.autoClosed && h('p', { class: 'muted small', style: 'margin:0' }, '✓ Everyone online voted, so the vote ended by itself.'),
          poll ? resultsView(poll, true) : h('p', { class: 'muted' },
            'Start a vote when it is time to pick the next game. Everyone ranks the games they want to play and the winner is found by instant runoff.'),
          poll?.result?.ballots > 0 && h('button', {
            class: 'ghost',
            onclick: () => playShow(poll, 'cinematic', Date.now()),
          }, '🎬 Watch the show again'),
          startBtn),
      );
      return;
    }

    // ----- open poll: ballot editor -----
    const optName = new Map(poll.options.map((o) => [o.id, o.name]));
    const ranked = draft.filter((id) => optName.has(id));
    const unranked = poll.options.filter((o) => !ranked.includes(o.id));
    const submitted = JSON.stringify(poll.myBallot || []) === JSON.stringify(ranked);

    const change = (next) => {
      draft = next;
      draftDirty = true;
      renderVote(isHost);
    };
    const move = (i, d) => {
      const next = [...ranked];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      change(next);
    };

    const ballot = h('div', { class: 'stack' },
      h('h2', { style: 'margin:0' }, 'Your ranking'),
      ranked.length
        ? h('ul', { class: 'list' }, ranked.map((id, i) =>
            h('li', {},
              h('span', { class: 'rank-num' }, i + 1),
              h('span', { class: 'grow' }, optName.get(id)),
              h('button', { class: 'icon', disabled: i === 0, 'aria-label': 'Move up', onclick: () => move(i, -1) }, '↑'),
              h('button', { class: 'icon', disabled: i === ranked.length - 1, 'aria-label': 'Move down', onclick: () => move(i, 1) }, '↓'),
              h('button', { class: 'icon', 'aria-label': 'Remove', onclick: () => change(ranked.filter((x) => x !== id)) }, '✕'))))
        : h('p', { class: 'muted' }, 'Tap games below in the order you want to play them. Rank as many as you like.'),
      unranked.length > 0 && h('div', {},
        h('div', { class: 'muted small', style: 'margin-bottom:8px' }, ranked.length ? 'Tap to add your next choice:' : 'Tap your first choice:'),
        unranked.map((o) => {
          const g = state.games.find((x) => x.id === o.id);
          return h('button', { class: 'pick', onclick: () => change([...ranked, o.id]) },
            h('span', { class: 'grow' }, h('span', {}, o.name), g && gameDetails(g, { compact: true }), g && ratingSummary(g, { compact: true })),
            h('span', { class: 'muted' }, `+ #${ranked.length + 1}`));
        })),
      h('button', {
        class: 'big',
        disabled: submitted,
        onclick: () => attempt(async () => {
          await api('POST', `/api/rooms/${roomId}/polls/current/ballot`, { ranking: ranked });
          draftDirty = false;
          toast(ranked.length ? 'Ballot submitted' : 'Ballot withdrawn');
          refresh();
        }),
      }, submitted ? (poll.myBallot ? '✓ Ballot submitted' : 'Pick at least one game') : poll.myBallot ? 'Update ballot' : 'Submit ballot'),
    );

    fill(voteBox, 
      h('div', { class: 'panel live stack' },
        h('div', { class: 'between' },
          h('h2', { style: 'margin:0' }, 'Live vote'),
          h('span', { class: 'pill live' }, 'Live')),
        h('p', { class: 'muted small', style: 'margin:0' },
          `Started by ${nameOf(poll.startedBy)} · ${poll.voterIds.length} of ${state.members.length} voted`),
        (() => {
          const online = new Set(state.online);
          const voted = new Set(poll.voterIds);
          const waiting = state.members.filter((m) => online.has(m.id) && !voted.has(m.id));
          return waiting.length > 0 && h('p', { class: 'muted small', style: 'margin:0' },
            `Waiting for ${waiting.map((m) => m.username).join(', ')}.`);
        })(),
        (() => {
          const inVote = new Set(poll.options.map((o) => o.id));
          const added = state.games.filter((g) => !inVote.has(g.id)).length;
          if (!added) return null;
          return h('p', { class: 'muted small', style: 'margin:0' },
            `${added} ${added === 1 ? 'game was' : 'games were'} added after this vote started and ${added === 1 ? 'is' : 'are'} not in it.`,
            canManage ? ' Restart the vote to include them.' : '');
        })(),
        ballot),
      h('div', { class: 'panel stack' },
        h('h2', { style: 'margin:0' }, 'Results'),
        h('p', { class: 'muted', style: 'margin:0' },
          `🔒 Hidden until everyone online has voted${isHost ? ', or until you reveal them' : ', or until the host reveals them'}.`),
        !isHost && state.room.revealMode !== 'instant' && h('p', { class: 'muted small', style: 'margin:0' },
          state.room.revealMode === 'cinematic'
            ? '🎬 The results will be revealed as a show. Turn your sound on!'
            : '⚡ The results will be revealed with a drum roll.'),
        isHost && revealControls(),
        canManage && h('div', { class: 'row', style: 'flex-wrap:wrap' },
          h('button', {
            class: 'ghost',
            style: 'flex:1',
            onclick: () => {
              if (!confirm('Start the vote over? All ballots are discarded and everyone votes again, with the current game list.')) return;
              attempt(async () => {
                await api('POST', `/api/rooms/${roomId}/polls`, { restart: true });
                toast('New vote started');
                refresh();
              });
            },
          }, '↻ Restart'),
          h('button', {
            class: 'danger',
            style: 'flex:1',
            onclick: () => {
              if (!confirm('Cancel this vote? All ballots are discarded.')) return;
              attempt(async () => {
                await api('POST', `/api/rooms/${roomId}/polls/current/cancel`, {});
                refresh();
              });
            },
          }, 'Cancel'))),
    );
  }

  // Pick how the results appear: as a show on everyone's phone, a short
  // drum roll, or straight away. The choice also applies when the vote ends
  // because everyone has voted.
  function revealControls() {
    const modes = {
      cinematic: { label: '🎬 Cinematic', button: '🎬 Reveal as a show' },
      quick: { label: '⚡ Quick', button: '⚡ Reveal with a drum roll' },
      instant: { label: '📊 Instant', button: '📊 Reveal results' },
    };
    const mode = modes[state.room.revealMode] ? state.room.revealMode : 'instant';
    const select = h('select', {
      'aria-label': 'Reveal style',
      onchange: () => attempt(async () => {
        state.room.revealMode = select.value;
        renderVote(state.room.ownerId === state.me.id);
        await api('POST', `/api/rooms/${roomId}/reveal-mode`, { mode: select.value });
      }),
    }, Object.entries(modes).map(([value, m]) => h('option', { value, selected: value === mode }, m.label)));
    return h('div', { class: 'stack', style: 'gap:6px' },
      h('div', { class: 'reveal-pick' },
        select,
        h('button', {
          class: 'big',
          onclick: () => {
            if (!confirm('End the vote now and show the results to everyone?')) return;
            attempt(async () => {
              await api('POST', `/api/rooms/${roomId}/polls/current/close`, { mode: select.value });
              refresh();
            });
          },
        }, modes[mode].button)),
      h('p', { class: 'muted small', style: 'margin:0' },
        mode === 'instant' ? 'Pick 🎬 Cinematic to reveal the results as a show on everyone\'s phone.'
          : 'Plays on everyone\'s phone at the same time, also when the vote ends because everyone voted.'));
  }

  function resultsView(poll, final) {
    const { result } = poll;
    const optName = new Map(poll.options.map((o) => [o.id, o.name]));
    if (result.ballots === 0) return h('p', { class: 'muted' }, final ? 'Nobody voted.' : 'No ballots yet.');

    const winners = result.winners.map((id) => optName.get(id));
    const banner = winners.length
      ? h('div', { class: 'winner' },
          h('div', { class: 'label' }, final ? (result.tie ? "🤝 It's a tie" : '🏆 Winner') : (result.tie ? 'Currently tied' : 'Currently leading')),
          h('div', { class: 'name' }, winners.join(' / ')),
          h('div', { class: 'muted small' }, `${result.ballots} ${result.ballots === 1 ? 'ballot' : 'ballots'} · decided in round ${result.rounds.length}`))
      : null;

    const eliminatedBefore = new Set();
    const roundViews = result.rounds.map((round, i) => {
      const rows = Object.entries(round.counts).map(([id, n]) => ({ id: Number(id), n }));
      for (const id of eliminatedBefore) rows.push({ id, n: 0, out: true });
      rows.sort((a, b) => (!!a.out - !!b.out) || (b.n - a.n) || optName.get(a.id).localeCompare(optName.get(b.id)));
      const view = h('div', { class: 'round' },
        h('h3', {}, i === 0 ? 'Round 1 · first choices' : `Round ${i + 1}`),
        rows.map((r) => bar(optName.get(r.id), r.n, round.active, {
          out: r.out,
          win: i === result.rounds.length - 1 && result.winners.includes(r.id),
        })),
        round.eliminated.length > 0 && h('p', { class: 'muted small', style: 'margin:6px 0 0' },
          `Eliminated: ${round.eliminated.map((id) => optName.get(id)).join(', ')} — their votes move to the next choice.`),
        round.exhausted > 0 && h('p', { class: 'muted small', style: 'margin:4px 0 0' },
          `${round.exhausted} ${round.exhausted === 1 ? 'ballot has' : 'ballots have'} no remaining choices.`));
      round.eliminated.forEach((id) => eliminatedBefore.add(id));
      return view;
    });

    const firstRound = result.rounds[0];
    const firstRows = poll.options
      .map((o) => ({ id: o.id, n: firstRound.counts[o.id] ?? 0 }))
      .sort((a, b) => b.n - a.n || optName.get(a.id).localeCompare(optName.get(b.id)));

    // Final standings; games that end level share a place.
    const medal = { 1: '🥇', 2: '🥈', 3: '🥉' };
    const standings = final && h('div', {},
      h('div', { class: 'muted small' }, 'Standings'),
      h('ol', { class: 'standings' }, places(result).map((g) =>
        h('li', {},
          h('span', { class: 'place' }, medal[g.place] || `${g.place}.`),
          h('span', { class: 'names' }, g.ids.map((id) => optName.get(id)).join(', '),
            g.ids.length > 1 && h('span', { class: 'shared-tag' }, `🤝 sharing place ${g.place}`)),
          h('span', { class: 'votes muted small' }, `${g.votes} ${g.votes === 1 ? 'vote' : 'votes'}${g.ids.length > 1 ? ' each' : ''}`)))));

    return h('div', {},
      banner,
      standings,
      h('div', { class: 'muted small' }, 'First-choice votes'),
      firstRows.map((r) => bar(optName.get(r.id), r.n, firstRound.active, { win: false })),
      result.rounds.length > 1
        ? h('details', {}, h('summary', {}, `How the runoff went (${result.rounds.length} rounds)`), roundViews)
        : h('p', { class: 'muted small', style: 'margin-top:10px' },
            winners.length && !result.tie ? 'Won outright with a majority of first choices.' : ''));
  }

  function bar(label, n, total, { out, win }) {
    const pct = total ? Math.round((n / total) * 100) : 0;
    return h('div', { class: 'bar-row' + (out ? ' out' : '') + (win ? ' win' : '') },
      h('div', { class: 'bar-label' },
        h('span', {}, label),
        h('span', { class: 'muted' }, out ? 'out' : `${n} ${n === 1 ? 'vote' : 'votes'}`)),
      h('div', { class: 'bar' }, h('i', { style: `width:${out ? 0 : pct}%` })));
  }

  refresh();
}

router();
