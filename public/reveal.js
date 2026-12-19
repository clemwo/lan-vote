// The result show: a full-screen overlay that reveals the vote result step by
// step, with bars, runoff rounds, a podium, a drum roll and confetti.
// Sounds are made with the Web Audio API, so no audio files are needed.

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- sound ----------

let ctx = null;
let master = null;
let noiseBuf = null;
let muted = localStorage.getItem('revealMuted') === '1';
const playing = new Set();

function audio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!ctx) {
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    master = ctx.createGain();
    master.gain.value = 0.8;
    master.connect(comp).connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

// Browsers only allow sound after a tap on the page. Every tap in the app
// (voting, for example) unlocks it, so the show can play sound later.
function unlock() {
  const a = audio();
  if (!a) return;
  const src = a.createBufferSource(); // iOS needs a sound started inside the tap
  src.buffer = a.createBuffer(1, 1, 22050);
  src.connect(a.destination);
  src.start();
}
document.addEventListener('pointerdown', unlock, true);
document.addEventListener('keydown', unlock, true);

const canPlay = () => !muted && ctx && ctx.state === 'running';

function track(src, end) {
  playing.add(src);
  src.onended = () => playing.delete(src);
  src.start(src._t);
  src.stop(end);
}

function noise({ at = 0, dur = 0.2, type = 'bandpass', freq = 1800, to, q = 1, gain = 0.4, attack = 0.002 } = {}) {
  if (!canPlay()) return;
  const t = ctx.currentTime + at;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  src._t = t;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(freq, t);
  if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(master);
  track(src, t + dur + 0.05);
}

function tone({ at = 0, freq = 440, to, dur = 0.3, type = 'sine', gain = 0.2, attack = 0.005, lp } = {}) {
  if (!canPlay()) return;
  const t = ctx.currentTime + at;
  const o = ctx.createOscillator();
  o.type = type;
  o._t = t;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  let out = o.connect(g);
  if (lp) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = lp;
    out = out.connect(f);
  }
  out.connect(master);
  track(o, t + dur + 0.05);
}

const sfx = {
  boom(at = 0, gain = 0.9) {
    tone({ at, freq: 130, to: 38, dur: 0.7, gain });
    noise({ at, dur: 0.25, type: 'lowpass', freq: 500, gain: gain * 0.5 });
  },
  snare(at = 0, gain = 0.35) {
    noise({ at, dur: 0.11, freq: 2600, q: 0.7, gain });
    tone({ at, freq: 210, to: 120, dur: 0.07, gain: gain * 0.4, type: 'triangle' });
  },
  // A drum roll that swells over `dur` seconds.
  roll(dur, from = 0.06, to = 0.45) {
    const step = 0.045;
    for (let t = 0; t < dur; t += step) {
      const k = t / dur;
      sfx.snare(t, from + (to - from) * k * k);
    }
  },
  tick(i = 0) {
    tone({ freq: 520 * Math.pow(1.07, i), dur: 0.09, type: 'triangle', gain: 0.18 });
  },
  out() {
    noise({ dur: 0.6, freq: 2400, to: 180, q: 2, gain: 0.3, attack: 0.05 });
    tone({ freq: 240, to: 70, dur: 0.5, type: 'square', gain: 0.05, lp: 900 });
  },
  crash(at = 0) {
    noise({ at, dur: 2.6, type: 'highpass', freq: 4500, gain: 0.45 });
    noise({ at, dur: 1.2, freq: 7500, q: 0.5, gain: 0.25 });
    sfx.boom(at, 1);
  },
  fanfare(at = 0) {
    const brass = (freq, t, dur, gain = 0.07) => {
      tone({ at: at + t, freq, dur, type: 'sawtooth', gain, attack: 0.03, lp: 2400 });
      tone({ at: at + t, freq: freq * 1.003, dur, type: 'sawtooth', gain: gain * 0.6, attack: 0.03, lp: 1800 });
    };
    brass(392, 0, 0.16);
    brass(523, 0.16, 0.16);
    brass(659, 0.32, 0.16);
    brass(784, 0.48, 0.5);
    for (const f of [523, 659, 784, 1047]) brass(f, 1.0, 1.6, 0.06);
  },
  sad() {
    [392, 370, 349, 311].forEach((f, i) =>
      tone({ at: i * 0.45, freq: f, to: i === 3 ? f * 0.94 : undefined, dur: i === 3 ? 1.1 : 0.42, type: 'sawtooth', gain: 0.07, lp: 1200, attack: 0.04 }));
  },
};

function stopSounds() {
  for (const s of playing) try { s.stop(); } catch {}
  playing.clear();
}

// ---------- confetti ----------

function confetti(canvas) {
  const c = canvas.getContext('2d');
  const colors = ['#ffc857', '#7c5cff', '#3ecf8e', '#ff5c7a', '#4cc9f0', '#ffffff'];
  let parts = [];
  let raf = 0;
  let rainUntil = 0;
  const resize = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  addEventListener('resize', resize);
  const make = (x, y, angle, speed) => ({
    x, y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    rot: Math.random() * 6,
    vr: (Math.random() - 0.5) * 0.4,
    w: 6 + Math.random() * 6,
    h: 8 + Math.random() * 8,
    color: colors[(Math.random() * colors.length) | 0],
    round: Math.random() < 0.25,
    life: 0,
  });
  const frame = () => {
    c.clearRect(0, 0, innerWidth, innerHeight);
    if (performance.now() < rainUntil) {
      for (let i = 0; i < 3; i++) parts.push(make(Math.random() * innerWidth, -20, Math.PI / 2, 2 + Math.random() * 2));
    }
    for (const p of parts) {
      p.vy += 0.12;
      p.vx *= 0.99;
      p.vy *= 0.99;
      p.x += p.vx + Math.sin(p.life / 12) * 0.6;
      p.y += p.vy;
      p.rot += p.vr;
      p.life++;
      c.save();
      c.translate(p.x, p.y);
      c.rotate(p.rot);
      c.fillStyle = p.color;
      if (p.round) {
        c.beginPath();
        c.arc(0, 0, p.w / 2, 0, Math.PI * 2);
        c.fill();
      } else {
        c.scale(1, Math.cos(p.life / 6)); // flutter
        c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      }
      c.restore();
    }
    parts = parts.filter((p) => p.y < innerHeight + 40);
    raf = parts.length || performance.now() < rainUntil ? requestAnimationFrame(frame) : 0;
  };
  const start = () => { if (!raf) raf = requestAnimationFrame(frame); };
  return {
    burst(x, y, n = 120) {
      const k = reduceMotion ? 0.25 : 1;
      for (let i = 0; i < n * k; i++) {
        parts.push(make(x, y, -Math.PI / 2 + (Math.random() - 0.5) * 2.2, 6 + Math.random() * 9));
      }
      start();
    },
    rain(ms) {
      if (reduceMotion) return;
      rainUntil = performance.now() + ms;
      start();
    },
    stop() {
      cancelAnimationFrame(raf);
      removeEventListener('resize', resize);
    },
  };
}

// ---------- helpers ----------

function el(tag, cls, ...kids) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
}

function countUp(node, from, to, ms) {
  const start = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - start) / ms);
    node.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3)));
    if (k < 1 && node.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Moves rows to their new order with a smooth slide (FLIP).
function reorder(container, rows) {
  const before = new Map(rows.map((r) => [r, r.getBoundingClientRect().top]));
  for (const r of rows) container.append(r);
  for (const r of rows) {
    const dy = before.get(r) - r.getBoundingClientRect().top;
    if (!dy) continue;
    r.style.transition = 'none';
    r.style.transform = `translateY(${dy}px)`;
    r.getBoundingClientRect();
    r.style.transition = '';
    r.style.transform = '';
  }
}

// Places from first to last. Tied winners share first place. The others are
// ordered by their votes in the final round, then by how long they lasted.
export function places(result) {
  const { rounds, winners } = result;
  const last = rounds[rounds.length - 1];
  const out = [];
  if (winners.length) out.push({ ids: winners, votes: last.counts[winners[0]] ?? 0 });
  Object.entries(last.counts)
    .map(([id, n]) => ({ id: Number(id), n }))
    .filter((r) => !winners.includes(r.id))
    .sort((a, b) => b.n - a.n)
    .forEach((r) => out.push({ ids: [r.id], votes: r.n }));
  for (let i = rounds.length - 2; i >= 0; i--) {
    rounds[i].eliminated
      .map((id) => ({ id, n: rounds[i].counts[id] ?? 0 }))
      .sort((a, b) => b.n - a.n)
      .forEach((r) => out.push({ ids: [r.id], votes: r.n }));
  }
  return out;
}

const votes = (n) => `${n} ${n === 1 ? 'vote' : 'votes'}`;

class Aborted extends Error {}

// ---------- the show ----------

// mode: 'cinematic' (the full show) or 'quick' (drum roll and podium).
// startAt: Date.now() time to start, so every phone in the room starts together.
export function playReveal({ poll, games = [], mode = 'cinematic', startAt = Date.now(), onClose }) {
  const result = poll.result;
  const name = new Map(poll.options.map((o) => [o.id, o.name]));
  const image = new Map(games.map((g) => [g.id, g.info?.image]));
  let aborted = false;
  const timers = new Set();

  const sleep = (ms) => new Promise((resolve, reject) => {
    if (aborted) return reject(new Aborted());
    const timer = { reject };
    timer.id = setTimeout(() => {
      timers.delete(timer);
      resolve();
    }, Math.max(0, ms));
    timers.add(timer);
  });

  // ----- overlay -----
  const canvas = el('canvas', 'r-confetti');
  const stage = el('div', 'r-stage');
  const soundBtn = el('button', 'r-chip');
  const skipBtn = el('button', 'r-chip', 'Skip ⏭');
  const overlay = el('div', 'reveal',
    el('div', 'r-beam left'), el('div', 'r-beam right'),
    canvas,
    el('div', 'r-top', soundBtn, skipBtn),
    stage);
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Vote result');
  soundBtn.type = skipBtn.type = 'button';
  const fx = confetti(canvas);

  const soundLabel = () => {
    soundBtn.textContent = muted ? '🔇 Sound off' : canPlay() ? '🔊 Sound on' : '🔇 Tap for sound';
  };
  soundBtn.onclick = () => {
    if (muted || !canPlay()) {
      muted = false;
      unlock();
    } else {
      muted = true;
      stopSounds();
    }
    localStorage.setItem('revealMuted', muted ? '1' : '0');
    setTimeout(soundLabel, 100);
  };
  audio();
  soundLabel();
  const soundCheck = setInterval(soundLabel, 1000);

  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  document.body.append(overlay);

  function close() {
    if (!overlay.isConnected) return;
    aborted = true;
    for (const t of timers) {
      clearTimeout(t.id);
      t.reject(new Aborted());
    }
    timers.clear();
    clearInterval(soundCheck);
    stopSounds();
    fx.stop();
    document.removeEventListener('keydown', onKey);
    overlay.classList.add('closing');
    document.body.style.overflow = prevOverflow;
    setTimeout(() => overlay.remove(), 300);
    onClose?.();
  }
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  skipBtn.onclick = close;

  const show = (...kids) => {
    stage.replaceChildren(...kids);
  };

  // ----- scenes -----

  async function intro() {
    show(el('div', 'r-intro',
      el('div', 'r-kicker', 'LAN Vote'),
      el('h1', 'r-title', 'The votes are in'),
      el('div', 'r-sub', `${result.ballots} ${result.ballots === 1 ? 'ballot' : 'ballots'}`)));
    sfx.boom(0);
    sfx.boom(1.3, 0.7);
    await sleep(2800);
  }

  async function rounds() {
    const opts = poll.options.map((o) => o.id);
    const first = result.rounds[0];
    const big = opts.length > 10; // hide games nobody picked, so the list fits
    const rowOf = new Map();
    let headEl = el('div', 'r-head');
    const note = el('div', 'r-note');
    const bars = el('div', 'r-bars', el('div', 'r-majority', el('span', null, 'majority')));
    // A new element each time, so the fade-in animation plays again.
    const title = (text) => {
      const h = el('div', 'r-head', text);
      headEl.replaceWith(h);
      headEl = h;
    };
    const sorted = [...opts].sort((a, b) => name.get(a).localeCompare(name.get(b)));
    for (const id of sorted) {
      const num = el('div', 'r-num', '0');
      const fillBar = el('i');
      const row = el('div', 'r-row', el('div', 'r-name', name.get(id)), num, el('div', 'r-track', fillBar));
      row._num = num;
      row._fill = fillBar;
      row._n = 0;
      if (big && !(first.counts[id] > 0)) row.classList.add('gone');
      rowOf.set(id, row);
      bars.append(row);
    }
    show(el('div', 'r-round', headEl, bars, note));
    title('Round 1 · first choices');
    await sleep(900);

    const setCount = (row, n, active, ms = 700) => {
      countUp(row._num, row._n, n, ms);
      row._n = n;
      row._fill.style.width = active ? `${(n / active) * 100}%` : '0';
      if (n > 0) row.classList.remove('gone');
    };
    const sortRows = (counts) => {
      const ids = [...rowOf.keys()].sort((a, b) =>
        (rowOf.get(a).classList.contains('gone') - rowOf.get(b).classList.contains('gone')) ||
        ((counts[b] ?? -1) - (counts[a] ?? -1)) || name.get(a).localeCompare(name.get(b)));
      reorder(bars, ids.map((id) => rowOf.get(id)));
    };

    // First choices, from fewest to most votes, so the leader comes last.
    const order = opts.filter((id) => first.counts[id] > 0).sort((a, b) => first.counts[a] - first.counts[b]);
    const per = Math.max(350, Math.min(900, 6000 / Math.max(1, order.length)));
    for (const [i, id] of order.entries()) {
      setCount(rowOf.get(id), first.counts[id], first.active);
      sfx.tick(i);
      await sleep(per);
    }
    await sleep(500);
    sortRows(first.counts);
    await sleep(1100);

    // Runoff rounds: the last game goes out and its votes move on.
    const n = result.rounds.length;
    const pace = n > 4 ? Math.max(0.5, 4 / (n - 1)) : 1;
    for (let r = 0; r < n - 1; r++) {
      const out = result.rounds[r].eliminated;
      const next = result.rounds[r + 1];
      title(`No majority yet · round ${r + 2}`);
      note.textContent = `${out.map((id) => name.get(id)).join(', ')} ${out.length === 1 ? 'has' : 'have'} the fewest votes…`;
      for (const id of out) rowOf.get(id).classList.add('out');
      sfx.out();
      await sleep(1300 * pace);
      note.textContent = `…and ${out.length === 1 ? 'is' : 'are'} out. ${out.length === 1 ? 'Its' : 'Their'} votes move to the next choice.`;
      for (const id of out) rowOf.get(id).classList.add('gone');
      await sleep(700 * pace);
      let i = 0;
      for (const [id, c] of Object.entries(next.counts)) {
        const row = rowOf.get(Number(id));
        if (c !== row._n) { setCount(row, c, next.active); sfx.tick(i++); }
        else row._fill.style.width = next.active ? `${(c / next.active) * 100}%` : '0';
      }
      await sleep(900 * pace);
      sortRows(next.counts);
      await sleep(900 * pace);
    }

    const last = result.rounds[n - 1];
    if (result.winners.length && !result.tie) {
      const row = rowOf.get(result.winners[0]);
      row.classList.add('lead');
      title(n === 1 ? 'A majority in round 1!' : 'We have a majority!');
      note.textContent = `${votes(last.counts[result.winners[0]])} out of ${last.active}.`;
      sfx.boom(0, 0.6);
    } else if (result.tie) {
      for (const id of result.winners) rowOf.get(id).classList.add('lead');
      title('Dead heat!');
      note.textContent = 'Nothing separates them.';
      sfx.boom(0, 0.6);
    }
    await sleep(2200);
  }

  async function podium(fast) {
    const list = places(result);
    const slots = [list[1], list[0], list[2]]; // 2nd, 1st, 3rd from left to right
    const cols = slots.map((p, i) => {
      if (!p) return null;
      const rank = [2, 1, 3][i];
      const img = image.get(p.ids[0]);
      const card = el('div', 'p-card',
        img ? Object.assign(el('img'), { src: img, alt: '' }) : el('div', 'p-ph', '🎮'),
        el('div', 'p-name', p.ids.map((id) => name.get(id)).join(' / ')),
        el('div', 'p-votes', votes(p.votes)));
      return Object.assign(el('div', `p-col p${rank}`, card, el('div', 'p-step', String(rank))), { _rank: rank });
    });
    const caption = el('div', 'r-head', fast ? 'And the winner is…' : 'The podium');
    const winnerLine = el('div', 'r-winner-slot');
    const actions = el('div', 'r-actions');
    show(el('div', 'r-podium-scene', caption, winnerLine, el('div', 'podium', cols.filter(Boolean)), actions));
    const col = (rank) => cols.find((c) => c?._rank === rank);
    const reveal = (rank) => col(rank)?.classList.add('shown');

    if (fast) {
      sfx.roll(1.6);
      overlay.classList.add('tense');
      await sleep(400);
      reveal(3);
      reveal(2);
      await sleep(1300);
    } else {
      await sleep(700);
      if (col(3)) {
        caption.textContent = 'Third place';
        reveal(3);
        sfx.boom(0, 0.7);
        await sleep(1800);
      }
      if (col(2)) {
        caption.textContent = 'Second place';
        reveal(2);
        sfx.boom(0, 0.8);
        await sleep(2000);
      }
      caption.textContent = list[0]?.ids.length > 1 ? 'And the winners are…' : 'And the winner is…';
      overlay.classList.add('tense');
      sfx.roll(3.4);
      await sleep(3500);
    }

    // The winner.
    overlay.classList.remove('tense');
    overlay.classList.add('finale');
    reveal(1);
    const flash = el('div', 'r-flash');
    overlay.append(flash);
    setTimeout(() => flash.remove(), 900);
    sfx.crash();
    sfx.fanfare(0.15);
    navigator.vibrate?.([80, 40, 200]);
    const top = list[0];
    caption.textContent = top?.ids.length > 1 ? "🤝 It's a tie!" : '🏆 Winner';
    const line = el('div', 'r-winner', top ? top.ids.map((id) => name.get(id)).join(' / ') : '');
    line.setAttribute('aria-live', 'assertive');
    winnerLine.replaceWith(line);
    await sleep(350);
    const rect = col(1)?.getBoundingClientRect();
    const cx = rect ? rect.left + rect.width / 2 : innerWidth / 2;
    const cy = rect ? rect.top : innerHeight / 2;
    fx.burst(cx, cy, 160);
    fx.burst(innerWidth * 0.1, innerHeight, 70);
    fx.burst(innerWidth * 0.9, innerHeight, 70);
    fx.rain(fast ? 2500 : 5000);
    await sleep(1400);
    if (!fast) {
      fx.burst(innerWidth * 0.25, innerHeight * 0.4, 60);
      fx.burst(innerWidth * 0.75, innerHeight * 0.4, 60);
    }
    await sleep(800);
    const done = el('button', 'big', 'See all results');
    done.type = 'button';
    done.onclick = close;
    actions.append(done);
    skipBtn.textContent = 'Close ✕';
    done.focus({ preventScroll: true });
  }

  async function nobody() {
    show(el('div', 'r-intro',
      el('div', 'r-kicker', 'The votes are in'),
      el('h1', 'r-title', 'Nobody voted'),
      el('div', 'r-sub r-cricket', '🦗')));
    sfx.sad();
    await sleep(2500);
    const done = el('button', 'big', 'Close');
    done.type = 'button';
    done.onclick = close;
    stage.append(el('div', 'r-actions', done));
  }

  (async () => {
    try {
      show(el('div', 'r-intro', el('div', 'r-drum', '🥁')));
      await sleep(startAt - Date.now());
      if (!result || result.ballots === 0 || !result.winners.length) return await nobody();
      if (mode === 'quick') return await podium(true);
      await intro();
      await rounds();
      await podium(false);
    } catch (e) {
      if (!(e instanceof Aborted)) {
        console.error(e);
        close();
      }
    }
  })();

  return { close };
}
