import express from 'express';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { instantRunoff } from './irv.js';
import { searchSteam, fetchGameInfo } from './steam.js';
import { searchGog, fetchGogInfo, fetchDeals, normalizeTitle } from './stores.js';
import { parseSteamInput, storedValue, describeSteam, resolveVanity, SteamInputError } from './steamid.js';

const scrypt = promisify(crypto.scrypt);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const SESSION_DAYS = 30;

const db = await openDb();
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- helpers ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new HttpError(status, message);
};
const route = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const now = () => Date.now();

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}
async function checkPassword(pw, stored) {
  const [saltHex, keyHex] = stored.split(':');
  const key = await scrypt(pw, Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(key, Buffer.from(keyHex, 'hex'));
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function setSessionCookie(req, res, token, maxAgeSec) {
  const parts = [`sid=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (req.secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
async function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.run('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)', [token, userId, now()]);
  setSessionCookie(req, res, token, SESSION_DAYS * 86400);
}

// Small rate limits, counted per key for 10 minutes. Limits per IP are generous
// because everyone at a LAN party usually shares one public IP address.
const LIMITS = { u: 10, ip: 50, guest: 100 }; // by key prefix
const attempts = new Map();
function tooManyAttempts(key) {
  const a = attempts.get(key);
  if (!a || a.reset < now()) return false;
  return a.count >= (LIMITS[key.split(':')[0]] ?? 10);
}
function noteFailure(key) {
  const a = attempts.get(key);
  if (!a || a.reset < now()) attempts.set(key, { count: 1, reset: now() + 10 * 60_000 });
  else a.count++;
}

// Optional web link for a game. Only http(s) URLs, so nobody can store javascript: links.
function cleanLink(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') fail(400, 'Invalid link');
  const v = value.trim();
  if (!v) return null;
  if (v.length > 500) fail(400, 'Link is too long');
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(v) ? v : `https://${v}`);
  } catch {
    fail(400, 'That does not look like a link');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') fail(400, 'Link must start with http:// or https://');
  return url.href;
}

function cleanPlayers(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 1000) fail(400, 'Players must be a number from 1 to 1000');
  return n;
}
function cleanSize(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 10000) fail(400, 'Disk space must be a number of GB from 0.1 to 10000');
  return Math.round(n * 10) / 10;
}
// true / false / null (unknown, use Steam data)
function cleanFlag(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'boolean') fail(400, 'Expected true, false or null');
  return value ? 1 : 0;
}

function cleanName(value, max, what) {
  if (typeof value !== 'string') fail(400, `${what} is required`);
  const v = value.replace(/\s+/g, ' ').trim();
  if (!v) fail(400, `${what} is required`);
  if (v.length > max) fail(400, `${what} must be at most ${max} characters`);
  return v;
}

// POST and PATCH requests must be JSON. Browsers cannot send JSON cross-site
// without a CORS preflight, which together with SameSite=Lax cookies keeps
// other sites from acting as a logged-in user. DELETE carries no body and
// always needs a preflight cross-site, so it is safe without this check.
app.use('/api', (req, res, next) => {
  if ((req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') && !req.is('application/json')) {
    return res.status(415).json({ error: 'Expected application/json' });
  }
  next();
});

async function currentUser(req) {
  const token = parseCookies(req.headers.cookie).sid;
  if (!token) return null;
  const row = await db.get(
    `SELECT u.id, u.username, u.is_guest, u.steam, s.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    [token],
  );
  if (!row) return null;
  if (row.created_at < now() - SESSION_DAYS * 86400_000) {
    await db.run('DELETE FROM sessions WHERE token = ?', [token]);
    return null;
  }
  return { id: row.id, username: row.username, guest: !!row.is_guest, steam: row.steam || null, token };
}
const auth = route(async (req, res, next) => {
  req.user = await currentUser(req);
  if (!req.user) fail(401, 'Not logged in');
  next();
});
async function requireMember(req) {
  const roomId = Number(req.params.roomId);
  if (!Number.isInteger(roomId)) fail(404, 'Room not found');
  const room = await db.get(
    `SELECT r.* FROM rooms r JOIN memberships m ON m.room_id = r.id WHERE r.id = ? AND m.user_id = ?`,
    [roomId, req.user.id],
  );
  if (!room) fail(404, 'Room not found');
  return room;
}

// ---------- live updates (Server-Sent Events) ----------

const listeners = new Map(); // roomId -> Set<{res, userId}>

function broadcast(roomId) {
  const set = listeners.get(roomId);
  if (!set) return;
  for (const l of set) l.res.write(`event: changed\ndata: {}\n\n`);
}
// Tells a removed user's open pages that they are out, and closes their streams.
function disconnectUser(roomId, userId) {
  const set = listeners.get(roomId);
  if (!set) return;
  for (const l of [...set]) {
    if (l.userId !== userId) continue;
    l.res.write(`event: kicked\ndata: {}\n\n`);
    l.res.end();
    set.delete(l);
  }
}
// Someone whose connection just dropped (phone screen off, network hiccup)
// still counts as online for a short while, so a vote does not end early.
const ONLINE_GRACE = Number(process.env.ONLINE_GRACE_MS) || 45_000;
const recentlyLeft = new Map(); // roomId -> Map<userId, time the last stream closed>

function connectedUserIds(roomId) {
  return [...new Set([...(listeners.get(roomId) || [])].map((l) => l.userId))];
}
function onlineUserIds(roomId) {
  const ids = new Set(connectedUserIds(roomId));
  for (const [userId, at] of recentlyLeft.get(roomId) || []) {
    if (at > now() - ONLINE_GRACE) ids.add(userId);
  }
  return [...ids];
}

// How the results appear on everyone's screen when a vote ends.
const REVEAL_MODES = ['instant', 'quick', 'cinematic'];
const revealMode = (m) => (REVEAL_MODES.includes(m) ? m : 'instant');

// Ends the open vote when every member who is online has handed in a ballot.
async function maybeAutoClose(roomId) {
  const poll = await db.get("SELECT id FROM polls WHERE room_id = ? AND status = 'open'", [roomId]);
  if (!poll) return;
  const members = new Set((await db.all('SELECT user_id FROM memberships WHERE room_id = ?', [roomId])).map((r) => r.user_id));
  const online = onlineUserIds(roomId).filter((id) => members.has(id));
  if (online.length === 0) return;
  const voters = new Set((await db.all('SELECT user_id FROM ballots WHERE poll_id = ?', [poll.id])).map((r) => r.user_id));
  if (!online.every((id) => voters.has(id))) return;
  const room = await db.get('SELECT reveal_mode FROM rooms WHERE id = ?', [roomId]);
  const closed = await db.all(
    "UPDATE polls SET status = 'closed', closed_at = ?, auto_closed = 1, reveal_mode = ? WHERE id = ? AND status = 'open' RETURNING id",
    [now(), revealMode(room?.reveal_mode), poll.id],
  );
  if (closed.length) broadcast(roomId);
}
const autoCloseSoon = (roomId) => maybeAutoClose(roomId).catch((e) => console.error('auto-close failed', e));

setInterval(() => {
  for (const set of listeners.values()) for (const l of set) l.res.write(`: ping\n\n`);
}, 25_000).unref();

// ---------- auth routes ----------

function cleanUsername(value) {
  const username = cleanName(value, 24, 'Name');
  if (!/^[\p{L}\p{N}_.\- ]+$/u.test(username)) fail(400, 'Names may use letters, numbers, spaces, _ . -');
  return username;
}

// Guest sign-in: a name, no password. The name is reserved like a normal
// username, so nobody else can use it while the guest exists.
app.post('/api/guest', route(async (req, res) => {
  const key = `guest:${req.ip}`;
  if (tooManyAttempts(key)) fail(429, 'Too many new guests from here, try again in a few minutes');
  const username = cleanUsername(req.body.username);
  const exists = await db.get('SELECT id FROM users WHERE username_lower = ?', [username.toLowerCase()]);
  if (exists) fail(409, 'That name is taken, pick another one');
  let user;
  try {
    user = await db.get(
      `INSERT INTO users (username, username_lower, pass_hash, created_at, is_guest) VALUES (?, ?, '', ?, 1) RETURNING id, username`,
      [username, username.toLowerCase(), now()],
    );
  } catch {
    fail(409, 'That name is taken, pick another one');
  }
  noteFailure(key); // counts guest creations per IP (see LIMITS)
  await startSession(req, res, user.id);
  res.json({ user: { ...user, guest: true } });
}));

// A guest can set a password to keep their account and log in on other devices.
app.post('/api/me/password', auth, route(async (req, res) => {
  if (!req.user.guest) fail(400, 'You already have a password');
  const password = req.body.password;
  if (typeof password !== 'string' || password.length < 6) fail(400, 'Password must be at least 6 characters');
  if (password.length > 200) fail(400, 'Password is too long');
  await db.run('UPDATE users SET pass_hash = ?, is_guest = 0 WHERE id = ?', [await hashPassword(password), req.user.id]);
  res.json({ ok: true });
}));

app.post('/api/register', route(async (req, res) => {
  const username = cleanUsername(req.body.username);
  const password = req.body.password;
  if (typeof password !== 'string' || password.length < 6) fail(400, 'Password must be at least 6 characters');
  if (password.length > 200) fail(400, 'Password is too long');
  const exists = await db.get('SELECT id FROM users WHERE username_lower = ?', [username.toLowerCase()]);
  if (exists) fail(409, 'That username is taken');
  const passHash = await hashPassword(password);
  let user;
  try {
    user = await db.get(
      'INSERT INTO users (username, username_lower, pass_hash, created_at) VALUES (?, ?, ?, ?) RETURNING id, username',
      [username, username.toLowerCase(), passHash, now()],
    );
  } catch {
    fail(409, 'That username is taken');
  }
  await startSession(req, res, user.id);
  res.json({ user });
}));

app.post('/api/login', route(async (req, res) => {
  const username = typeof req.body.username === 'string' ? req.body.username.trim().toLowerCase() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const keys = [`ip:${req.ip}`, `u:${username}`];
  if (keys.some(tooManyAttempts)) fail(429, 'Too many attempts, try again in a few minutes');
  const row = await db.get('SELECT id, username, pass_hash FROM users WHERE username_lower = ?', [username]);
  // Guests have no password (empty pass_hash) and cannot log in this way.
  if (!row || !row.pass_hash || !(await checkPassword(password, row.pass_hash))) {
    keys.forEach(noteFailure);
    fail(401, 'Wrong username or password');
  }
  await startSession(req, res, row.id);
  res.json({ user: { id: row.id, username: row.username } });
}));

app.post('/api/logout', route(async (req, res) => {
  const token = parseCookies(req.headers.cookie).sid;
  if (token) await db.run('DELETE FROM sessions WHERE token = ?', [token]);
  setSessionCookie(req, res, '', 0);
  res.json({ ok: true });
}));

// Profile: the Steam name (or friend code or profile link) everyone in your
// parties can see, so people can add each other as friends.
// Only a friend code or a profile link is accepted, so others can add you
// straight away; see steamid.js.
app.post('/api/me/profile', auth, route(async (req, res) => {
  const steam = req.body.steam;
  if (steam != null && typeof steam !== 'string') fail(400, 'steam must be text');
  if (steam && steam.length > 200) fail(400, 'That is too long for a friend code or profile link');
  let parsed;
  try {
    parsed = parseSteamInput(steam);
  } catch (e) {
    if (e instanceof SteamInputError) fail(400, e.message);
    throw e;
  }
  if (parsed?.vanity) {
    const id64 = await resolveVanity(parsed.vanity);
    if (id64 === null) fail(400, 'There is no Steam profile at that link. Check it, or enter your friend code instead.');
    if (id64) parsed = { id64 };
    // If Steam could not be asked, keep the link: it still opens the profile.
  }
  const stored = parsed ? storedValue(parsed) : null;
  await db.run('UPDATE users SET steam = ? WHERE id = ?', [stored, req.user.id]);
  const rooms = await db.all('SELECT room_id FROM memberships WHERE user_id = ?', [req.user.id]);
  for (const r of rooms) broadcast(r.room_id);
  res.json({ ok: true, steam: describeSteam(stored) });
}));

app.get('/api/me', route(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.json({ user: null });
  const rooms = await db.all(
    `SELECT r.id, r.name, r.code, r.owner_id,
            (SELECT COUNT(*) FROM memberships m2 WHERE m2.room_id = r.id) AS members
     FROM rooms r JOIN memberships m ON m.room_id = r.id
     WHERE m.user_id = ? ORDER BY m.joined_at DESC`,
    [user.id],
  );
  res.json({ user: { id: user.id, username: user.username, guest: user.guest, steam: describeSteam(user.steam) }, rooms: rooms.map((r) => ({ ...r, members: Number(r.members) })) });
}));

// ---------- rooms ----------

function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += alphabet[crypto.randomInt(alphabet.length)];
  return s;
}

app.post('/api/rooms', auth, route(async (req, res) => {
  const name = cleanName(req.body.name, 40, 'Party name');
  const room = await db.tx(async (t) => {
    for (let i = 0; i < 10; i++) {
      const code = newCode();
      if (await t.get('SELECT id FROM rooms WHERE code = ?', [code])) continue;
      const r = await t.get(
        'INSERT INTO rooms (name, code, owner_id, created_at) VALUES (?, ?, ?, ?) RETURNING id, name, code',
        [name, code, req.user.id, now()],
      );
      await t.run('INSERT INTO memberships (room_id, user_id, joined_at) VALUES (?, ?, ?)', [r.id, req.user.id, now()]);
      return r;
    }
    fail(500, 'Could not create a party code, try again');
  });
  res.json({ room });
}));

app.post('/api/rooms/join', auth, route(async (req, res) => {
  const code = typeof req.body.code === 'string' ? req.body.code.trim().toUpperCase() : '';
  const room = await db.get('SELECT id, name, code FROM rooms WHERE code = ?', [code]);
  if (!room) fail(404, 'No party with that code');
  const banned = await db.get('SELECT 1 AS x FROM bans WHERE room_id = ? AND user_id = ?', [room.id, req.user.id]);
  if (banned) fail(403, 'The host removed you from this party');
  const member = await db.get('SELECT 1 AS x FROM memberships WHERE room_id = ? AND user_id = ?', [room.id, req.user.id]);
  if (!member) {
    await db.run('INSERT INTO memberships (room_id, user_id, joined_at) VALUES (?, ?, ?)', [room.id, req.user.id, now()]);
    broadcast(room.id);
  }
  res.json({ room });
}));

app.post('/api/rooms/:roomId/leave', auth, route(async (req, res) => {
  const room = await requireMember(req);
  if (room.owner_id === req.user.id) fail(400, 'The host cannot leave their own party');
  await db.run('DELETE FROM memberships WHERE room_id = ? AND user_id = ?', [room.id, req.user.id]);
  await db.run(
    `DELETE FROM ballots WHERE user_id = ? AND poll_id IN (SELECT id FROM polls WHERE room_id = ? AND status = 'open')`,
    [req.user.id, room.id],
  );
  await maybeAutoClose(room.id);
  broadcast(room.id);
  res.json({ ok: true });
}));

app.post('/api/rooms/:roomId/members/:userId/kick', auth, route(async (req, res) => {
  const room = await requireMember(req);
  if (room.owner_id !== req.user.id) fail(403, 'Only the host can remove people');
  const userId = Number(req.params.userId);
  if (userId === room.owner_id) fail(400, 'The host cannot remove themselves');
  const member = await db.get('SELECT 1 AS x FROM memberships WHERE room_id = ? AND user_id = ?', [room.id, userId]);
  if (!member) fail(404, 'That person is not in this party');
  await db.tx(async (t) => {
    await t.run('DELETE FROM memberships WHERE room_id = ? AND user_id = ?', [room.id, userId]);
    await t.run(
      `INSERT INTO bans (room_id, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT (room_id, user_id) DO NOTHING`,
      [room.id, userId, now()],
    );
    // Their vote in a running poll no longer counts.
    await t.run(
      `DELETE FROM ballots WHERE user_id = ? AND poll_id IN (SELECT id FROM polls WHERE room_id = ? AND status = 'open')`,
      [userId, room.id],
    );
  });
  disconnectUser(room.id, userId);
  recentlyLeft.get(room.id)?.delete(userId);
  await maybeAutoClose(room.id);
  broadcast(room.id);
  res.json({ ok: true });
}));

app.delete('/api/rooms/:roomId/bans/:userId', auth, route(async (req, res) => {
  const room = await requireMember(req);
  if (room.owner_id !== req.user.id) fail(403, 'Only the host can do that');
  await db.run('DELETE FROM bans WHERE room_id = ? AND user_id = ?', [room.id, Number(req.params.userId)]);
  broadcast(room.id);
  res.json({ ok: true });
}));

async function pollState(poll, userId) {
  const options = await db.all('SELECT game_id AS id, name FROM poll_options WHERE poll_id = ? ORDER BY name', [poll.id]);
  const ballotRows = await db.all('SELECT user_id, ranking FROM ballots WHERE poll_id = ?', [poll.id]);
  const ballots = ballotRows.map((b) => JSON.parse(b.ranking));
  // Results stay secret while the vote is open, so nobody votes tactically
  // or follows the crowd. They are revealed when the vote ends.
  const result = poll.status === 'open' ? null : instantRunoff(options.map((o) => o.id), ballots);
  const mine = ballotRows.find((b) => b.user_id === userId);
  return {
    id: poll.id,
    status: poll.status,
    startedBy: poll.started_by,
    createdAt: poll.created_at,
    closedAt: poll.closed_at,
    autoClosed: !!poll.auto_closed,
    revealMode: revealMode(poll.reveal_mode),
    options,
    voterIds: ballotRows.map((b) => b.user_id),
    myBallot: mine ? JSON.parse(mine.ranking) : null,
    result,
  };
}

app.get('/api/rooms/:roomId', auth, route(async (req, res) => {
  const room = await requireMember(req);
  const members = await db.all(
    `SELECT u.id, u.username, u.is_guest, u.steam FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? ORDER BY m.joined_at`,
    [room.id],
  );
  for (const m of members) {
    m.guest = !!m.is_guest;
    delete m.is_guest;
    m.steam = describeSteam(m.steam);
  }
  const banned = room.owner_id === req.user.id
    ? await db.all(
        'SELECT u.id, u.username FROM bans b JOIN users u ON u.id = b.user_id WHERE b.room_id = ? ORDER BY b.created_at DESC',
        [room.id],
      )
    : [];
  const games = await db.all(
    `SELECT g.id, g.name, g.added_by, g.steam_appid, g.gog_id, g.link, g.players, g.size_gb, g.lan, g.online, u.username AS added_by_name
     FROM games g JOIN users u ON u.id = g.added_by WHERE g.room_id = ? ORDER BY g.name_lower`,
    [room.id],
  );
  const poll = await db.get('SELECT * FROM polls WHERE room_id = ? ORDER BY id DESC LIMIT 1', [room.id]);
  await attachStoreData(games, room.id);
  await attachRatings(games, req.user.id);
  for (const g of games) {
    g.lan = g.lan == null ? null : !!g.lan;
    g.online = g.online == null ? null : !!g.online;
  }
  res.json({
    me: { id: req.user.id, username: req.user.username },
    room: { id: room.id, name: room.name, code: room.code, ownerId: room.owner_id, revealMode: revealMode(room.reveal_mode) },
    now: now(), // lets clients start the reveal animation at the same moment
    members,
    banned,
    online: onlineUserIds(room.id),
    games,
    poll: poll ? await pollState(poll, req.user.id) : null,
  });
}));

app.get('/api/rooms/:roomId/events', auth, route(async (req, res) => {
  const room = await requireMember(req);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: changed\ndata: {}\n\n`);
  const entry = { res, userId: req.user.id };
  if (!listeners.has(room.id)) listeners.set(room.id, new Set());
  const set = listeners.get(room.id);
  const wasOnline = onlineUserIds(room.id).includes(req.user.id);
  set.add(entry);
  recentlyLeft.get(room.id)?.delete(req.user.id);
  if (!wasOnline) broadcast(room.id);
  req.on('close', () => {
    set.delete(entry);
    if (connectedUserIds(room.id).includes(req.user.id)) return;
    if (!recentlyLeft.has(room.id)) recentlyLeft.set(room.id, new Map());
    recentlyLeft.get(room.id).set(req.user.id, now());
    // After the grace period: if they did not come back, they are offline now,
    // which may mean everyone still online has voted.
    setTimeout(() => {
      const at = recentlyLeft.get(room.id)?.get(req.user.id);
      if (at === undefined || at > now() - ONLINE_GRACE) return; // came back, or left again later
      recentlyLeft.get(room.id).delete(req.user.id);
      broadcast(room.id);
      autoCloseSoon(room.id);
    }, ONLINE_GRACE + 500).unref();
  });
}));

// ---------- game info from stores (Steam, GOG) and prices (CheapShark) ----------
//
// Everything fetched from outside is cached in store_cache under a key:
//   steam:<appid>         Steam store info
//   gog:<id>              GOG catalog info
//   deals:steam:<appid>   prices in all stores, found via the Steam app id
//   deals:title:<title>   prices in all stores, found via the exact title

const INFO_TTL = 6 * 3600_000; // prices change; refresh every 6 hours
const INFO_RETRY = 10 * 60_000; // after a failed lookup, wait before trying again
const refreshing = new Map(); // key -> Promise

// CheapShark rate-limits bursts, so its lookups run one after another.
let dealsQueue = Promise.resolve();
function queued(fn) {
  const run = dealsQueue.then(fn, fn);
  dealsQueue = run.then(() => new Promise((r) => setTimeout(r, 250)), () => new Promise((r) => setTimeout(r, 250)));
  return run;
}

// What to look up for a game: [{ key, fetch }].
function lookupsFor(g) {
  const out = [];
  if (g.steam_appid) out.push({ key: `steam:${g.steam_appid}`, fetch: () => fetchGameInfo(g.steam_appid) });
  else if (g.gog_id) out.push({ key: `gog:${g.gog_id}`, fetch: () => fetchGogInfo(g.gog_id, g.name) });
  const dealsKey = g.steam_appid ? `deals:steam:${g.steam_appid}` : `deals:title:${normalizeTitle(g.name)}`;
  out.push({ key: dealsKey, fetch: () => queued(() => fetchDeals({ steamAppId: g.steam_appid, title: g.name })) });
  return out;
}

// Fetches fresh data for key, stores it, and tells the given rooms.
function refreshCache({ key, fetch }, roomIds = []) {
  if (refreshing.has(key)) return refreshing.get(key);
  const p = (async () => {
    try {
      const data = await fetch();
      await upsertCache(key, data ? JSON.stringify(data) : null, now());
    } catch (e) {
      console.warn(`Lookup ${key} failed: ${e.message}`);
      // Keep old data if we have it; remember the failure so we do not hammer the store.
      const old = await db.get('SELECT data FROM store_cache WHERE cache_key = ?', [key]);
      await upsertCache(key, old?.data ?? null, now() - INFO_TTL + INFO_RETRY);
    } finally {
      refreshing.delete(key);
    }
    roomIds.forEach(broadcast);
  })();
  refreshing.set(key, p);
  return p;
}
function upsertCache(key, data, fetchedAt) {
  return db.run(
    `INSERT INTO store_cache (cache_key, data, fetched_at) VALUES (?, ?, ?)
     ON CONFLICT (cache_key) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at`,
    [key, data, fetchedAt],
  );
}

// Adds g.info (store page data) and g.deals (prices elsewhere) to each game,
// from the cache, and refreshes missing or stale entries in the background.
async function attachStoreData(games, roomId) {
  const wanted = new Map(); // key -> lookup
  for (const g of games) for (const l of lookupsFor(g)) wanted.set(l.key, l);
  const keys = [...wanted.keys()];
  const rows = keys.length
    ? await db.all(`SELECT cache_key, data, fetched_at FROM store_cache WHERE cache_key IN (${keys.map(() => '?').join(',')})`, keys)
    : [];
  const byKey = new Map(rows.map((r) => [r.cache_key, r]));
  for (const [key, lookup] of wanted) {
    const row = byKey.get(key);
    // Steam entries cached before disk space was added are refreshed right away.
    const outdated = key.startsWith('steam:') && row?.data && !row.data.includes('"diskGb"');
    if (!row || outdated || row.fetched_at < now() - INFO_TTL) refreshCache(lookup, [roomId]);
  }
  const read = (key) => {
    const row = byKey.get(key);
    return row?.data ? JSON.parse(row.data) : null;
  };
  for (const g of games) {
    // lookupsFor gives [storeInfo, deals] for store games and [deals] for the rest.
    const ls = lookupsFor(g);
    g.info = ls.length > 1 ? read(ls[0].key) : null;
    g.deals = read(ls[ls.length - 1].key);
  }
}

// Search Steam and GOG together. GOG results that are also on Steam are left out.
const searchCache = new Map(); // term -> { at, items }
app.get('/api/games/search', auth, route(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  if (q.length < 2) return res.json({ items: [] });
  const key = q.toLowerCase();
  const hit = searchCache.get(key);
  if (hit && hit.at > now() - 3600_000) return res.json({ items: hit.items });
  const [steam, gog] = await Promise.allSettled([searchSteam(q), searchGog(q)]);
  if (steam.status === 'rejected') console.warn(`Steam search failed: ${steam.reason.message}`);
  if (gog.status === 'rejected') console.warn(`GOG search failed: ${gog.reason.message}`);
  const steamItems = steam.status === 'fulfilled' ? steam.value.map((i) => ({ ...i, source: 'steam' })) : [];
  const onSteam = new Set(steamItems.map((i) => normalizeTitle(i.name)));
  const gogItems = gog.status === 'fulfilled'
    ? gog.value.filter((i) => !onSteam.has(normalizeTitle(i.name))).map((i) => ({ ...i, source: 'gog' }))
    : [];
  const items = [...steamItems.slice(0, 6), ...gogItems.slice(0, 4)];
  if (steam.status === 'fulfilled' || gog.status === 'fulfilled') {
    searchCache.set(key, { at: now(), items });
    if (searchCache.size > 500) searchCache.delete(searchCache.keys().next().value);
  }
  res.json({ items, error: items.length === 0 && steam.status === 'rejected' && gog.status === 'rejected' ? 'Game search is not reachable right now' : undefined });
}));

// ---------- games ----------

app.post('/api/rooms/:roomId/games', auth, route(async (req, res) => {
  const room = await requireMember(req);
  const name = cleanName(req.body.name, 60, 'Game name');
  const link = cleanLink(req.body.link);
  const players = cleanPlayers(req.body.players);
  const sizeGb = cleanSize(req.body.sizeGb);
  const lan = cleanFlag(req.body.lan);
  const online = cleanFlag(req.body.online);
  let appid = null;
  let gogId = null;
  if (req.body.appid != null) {
    appid = Number(req.body.appid);
    if (!Number.isInteger(appid) || appid <= 0) fail(400, 'Invalid Steam app id');
  } else if (req.body.gogId != null) {
    gogId = Number(req.body.gogId);
    if (!Number.isInteger(gogId) || gogId <= 0) fail(400, 'Invalid GOG id');
  }
  const count = await db.get('SELECT COUNT(*) AS n FROM games WHERE room_id = ?', [room.id]);
  if (Number(count.n) >= 200) fail(400, 'This party already has 200 games');
  const dup = await db.get('SELECT id FROM games WHERE room_id = ? AND name_lower = ?', [room.id, name.toLowerCase()]);
  if (dup) fail(409, `${name} is already on the list`);
  if (appid) {
    const dupApp = await db.get('SELECT name FROM games WHERE room_id = ? AND steam_appid = ?', [room.id, appid]);
    if (dupApp) fail(409, `${dupApp.name} is already on the list`);
  }
  if (gogId) {
    const dupGog = await db.get('SELECT name FROM games WHERE room_id = ? AND gog_id = ?', [room.id, gogId]);
    if (dupGog) fail(409, `${dupGog.name} is already on the list`);
  }
  try {
    await db.run(
      `INSERT INTO games (room_id, name, name_lower, added_by, created_at, steam_appid, gog_id, link, players, size_gb, lan, online)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [room.id, name, name.toLowerCase(), req.user.id, now(), appid, gogId, link, players, sizeGb, lan, online],
    );
  } catch {
    fail(409, `${name} is already on the list`);
  }
  // Fetch the store page data now so it shows up right away (prices follow in the
  // background); give up waiting after a few seconds.
  const [infoLookup] = lookupsFor({ steam_appid: appid, gog_id: gogId, name });
  if (appid || gogId) {
    const cached = await db.get('SELECT fetched_at FROM store_cache WHERE cache_key = ?', [infoLookup.key]);
    if (!cached || cached.fetched_at < now() - INFO_TTL) {
      await Promise.race([refreshCache(infoLookup, [room.id]), new Promise((r) => setTimeout(r, 6000))]);
    }
  }
  broadcast(room.id);
  res.json({ ok: true });
}));

app.patch('/api/rooms/:roomId/games/:gameId', auth, route(async (req, res) => {
  const room = await requireMember(req);
  const game = await db.get('SELECT * FROM games WHERE id = ? AND room_id = ?', [Number(req.params.gameId), room.id]);
  if (!game) fail(404, 'Game not found');
  if (game.added_by !== req.user.id && room.owner_id !== req.user.id) {
    fail(403, 'Only the person who added it or the host can change it');
  }
  const changes = {};
  if ('link' in req.body) changes.link = cleanLink(req.body.link);
  if ('players' in req.body) changes.players = cleanPlayers(req.body.players);
  if ('sizeGb' in req.body) changes.size_gb = cleanSize(req.body.sizeGb);
  if ('lan' in req.body) changes.lan = cleanFlag(req.body.lan);
  if ('online' in req.body) changes.online = cleanFlag(req.body.online);
  const keys = Object.keys(changes); // fixed column names from the lines above, never user input
  if (keys.length) {
    await db.run(`UPDATE games SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => changes[k]), game.id]);
  }
  broadcast(room.id);
  res.json({ ok: true });
}));

// ---------- ratings ----------

const RATING_KEYS = ['fun', 'setup', 'length', 'skill'];

// Each member rates a game on up to four 1..5 scales; null clears one.
app.post('/api/rooms/:roomId/games/:gameId/rating', auth, route(async (req, res) => {
  const room = await requireMember(req);
  const game = await db.get('SELECT id FROM games WHERE id = ? AND room_id = ?', [Number(req.params.gameId), room.id]);
  if (!game) fail(404, 'Game not found');
  const values = RATING_KEYS.map((k) => {
    const v = req.body[k];
    if (v == null || v === '') return null;
    if (!Number.isInteger(v) || v < 1 || v > 5) fail(400, `${k} must be a whole number from 1 to 5`);
    return v;
  });
  // "Is Sören too good at this game?" yes / no / not answered
  const soren = req.body.soren;
  if (soren != null && typeof soren !== 'boolean') fail(400, 'soren must be true, false or null');
  values.push(soren == null ? null : soren ? 1 : 0);
  if (values.every((v) => v === null)) {
    await db.run('DELETE FROM ratings WHERE game_id = ? AND user_id = ?', [game.id, req.user.id]);
  } else {
    await db.run(
      `INSERT INTO ratings (game_id, user_id, fun, setup, length, skill, soren, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (game_id, user_id) DO UPDATE SET fun = excluded.fun, setup = excluded.setup,
         length = excluded.length, skill = excluded.skill, soren = excluded.soren, updated_at = excluded.updated_at`,
      [game.id, req.user.id, ...values, now()],
    );
  }
  broadcast(room.id);
  res.json({ ok: true });
}));

// Averages per game ({ count, fun, setup, length, skill }, each average or null)
// and the viewer's own rating.
async function attachRatings(games, userId) {
  if (!games.length) return;
  const rows = await db.all(
    `SELECT game_id, user_id, fun, setup, length, skill, soren FROM ratings WHERE game_id IN (${games.map(() => '?').join(',')})`,
    games.map((g) => g.id),
  );
  for (const g of games) {
    const mine = rows.filter((r) => r.game_id === g.id);
    const avg = (k) => {
      const vals = mine.map((r) => r[k]).filter((v) => v != null);
      return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
    };
    // Share of people who answered "yes, Sören is too good at this", in percent.
    const sorenVotes = mine.map((r) => r.soren).filter((v) => v != null);
    const soren = sorenVotes.length
      ? Math.round((sorenVotes.filter((v) => v === 1).length / sorenVotes.length) * 100)
      : null;
    g.ratings = { count: mine.length, ...Object.fromEntries(RATING_KEYS.map((k) => [k, avg(k)])), soren, sorenCount: sorenVotes.length };
    const own = mine.find((r) => r.user_id === userId);
    g.myRating = own
      ? { ...Object.fromEntries(RATING_KEYS.map((k) => [k, own[k]])), soren: own.soren == null ? null : own.soren === 1 }
      : null;
  }
}

app.delete('/api/rooms/:roomId/games/:gameId', auth, route(async (req, res) => {
  const room = await requireMember(req);
  const game = await db.get('SELECT * FROM games WHERE id = ? AND room_id = ?', [Number(req.params.gameId), room.id]);
  if (!game) fail(404, 'Game not found');
  if (game.added_by !== req.user.id && room.owner_id !== req.user.id) {
    fail(403, 'Only the person who added it or the host can remove it');
  }
  await db.run('DELETE FROM games WHERE id = ?', [game.id]);
  broadcast(room.id);
  res.json({ ok: true });
}));

// ---------- voting ----------

app.post('/api/rooms/:roomId/polls', auth, route(async (req, res) => {
  const room = await requireMember(req);
  await db.tx(async (t) => {
    const open = await t.get("SELECT id, started_by FROM polls WHERE room_id = ? AND status = 'open'", [room.id]);
    if (open) {
      // { restart: true } throws away the running vote and its ballots and starts fresh.
      if (req.body.restart !== true) fail(409, 'A vote is already running');
      if (open.started_by !== req.user.id && room.owner_id !== req.user.id) {
        fail(403, 'Only the person who started the vote or the host can restart it');
      }
      await t.run('DELETE FROM polls WHERE id = ?', [open.id]);
    }
    const games = await t.all('SELECT id, name FROM games WHERE room_id = ?', [room.id]);
    if (games.length < 2) fail(400, 'Add at least two games before starting a vote');
    const poll = await t.get(
      "INSERT INTO polls (room_id, started_by, status, created_at) VALUES (?, ?, 'open', ?) RETURNING id",
      [room.id, req.user.id, now()],
    );
    for (const g of games) {
      await t.run('INSERT INTO poll_options (poll_id, game_id, name) VALUES (?, ?, ?)', [poll.id, g.id, g.name]);
    }
  });
  broadcast(room.id);
  res.json({ ok: true });
}));

async function openPoll(roomId) {
  const poll = await db.get("SELECT * FROM polls WHERE room_id = ? AND status = 'open'", [roomId]);
  if (!poll) fail(409, 'No vote is running');
  return poll;
}

app.post('/api/rooms/:roomId/polls/current/ballot', auth, route(async (req, res) => {
  const room = await requireMember(req);
  const poll = await openPoll(room.id);
  const ranking = req.body.ranking;
  if (!Array.isArray(ranking)) fail(400, 'ranking must be a list');
  const options = new Set((await db.all('SELECT game_id FROM poll_options WHERE poll_id = ?', [poll.id])).map((o) => o.game_id));
  const clean = [...new Set(ranking.map(Number))].filter((id) => options.has(id));
  if (clean.length !== ranking.length) fail(400, 'Ballot contains unknown or repeated games');
  if (clean.length === 0) {
    await db.run('DELETE FROM ballots WHERE poll_id = ? AND user_id = ?', [poll.id, req.user.id]);
  } else {
    await db.run(
      `INSERT INTO ballots (poll_id, user_id, ranking, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (poll_id, user_id) DO UPDATE SET ranking = excluded.ranking, updated_at = excluded.updated_at`,
      [poll.id, req.user.id, JSON.stringify(clean), now()],
    );
  }
  await maybeAutoClose(room.id);
  broadcast(room.id);
  res.json({ ok: true });
}));

app.post('/api/rooms/:roomId/polls/current/close', auth, route(async (req, res) => {
  const room = await requireMember(req);
  const poll = await openPoll(room.id);
  if (room.owner_id !== req.user.id) fail(403, 'Only the host can reveal the results');
  const mode = req.body.mode === undefined ? revealMode(room.reveal_mode) : req.body.mode;
  if (!REVEAL_MODES.includes(mode)) fail(400, 'Unknown reveal mode');
  await db.run('UPDATE rooms SET reveal_mode = ? WHERE id = ?', [mode, room.id]);
  const closed = await db.all(
    "UPDATE polls SET status = 'closed', closed_at = ?, reveal_mode = ? WHERE id = ? AND status = 'open' RETURNING id",
    [now(), mode, poll.id],
  );
  if (!closed.length) fail(409, 'The vote has already ended');
  broadcast(room.id);
  res.json({ ok: true });
}));

// Sets how results are revealed, also when the vote ends because everyone voted.
app.post('/api/rooms/:roomId/reveal-mode', auth, route(async (req, res) => {
  const room = await requireMember(req);
  if (room.owner_id !== req.user.id) fail(403, 'Only the host can change this');
  if (!REVEAL_MODES.includes(req.body.mode)) fail(400, 'Unknown reveal mode');
  await db.run('UPDATE rooms SET reveal_mode = ? WHERE id = ?', [req.body.mode, room.id]);
  broadcast(room.id);
  res.json({ ok: true });
}));

app.post('/api/rooms/:roomId/polls/current/cancel', auth, route(async (req, res) => {
  const room = await requireMember(req);
  const poll = await openPoll(room.id);
  if (poll.started_by !== req.user.id && room.owner_id !== req.user.id) {
    fail(403, 'Only the person who started the vote or the host can cancel it');
  }
  await db.run('DELETE FROM polls WHERE id = ?', [poll.id]);
  broadcast(room.id);
  res.json({ ok: true });
}));

// ---------- errors & start ----------

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

app.listen(PORT, () => {
  console.log(`LAN Vote running on http://localhost:${PORT} (database: ${db.kind})`);
});
