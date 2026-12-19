// LAN Vote frontend: plain JS, no build step.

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
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function fill(el, ...kids) {
  el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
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
  let mode = 'login';
  const err = h('div', { class: 'error' });
  const username = h('input', { placeholder: 'Username', autocomplete: 'username', autocapitalize: 'none', maxLength: 24 });
  const password = h('input', { placeholder: 'Password', type: 'password', autocomplete: 'current-password' });
  const submit = h('button', { class: 'big', type: 'submit' }, 'Log in');
  const tabs = h('div', { class: 'tabs' });

  function setMode(m) {
    mode = m;
    fill(tabs, 
      h('button', { type: 'button', class: mode === 'login' ? 'on' : '', onclick: () => setMode('login') }, 'Log in'),
      h('button', { type: 'button', class: mode === 'register' ? 'on' : '', onclick: () => setMode('register') }, 'Create account'),
    );
    submit.textContent = mode === 'login' ? 'Log in' : 'Create account';
    password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    password.placeholder = mode === 'login' ? 'Password' : 'Password (6+ characters)';
    err.textContent = '';
  }
  setMode('login');

  const form = h('form', {
    class: 'stack',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      submit.disabled = true;
      try {
        await api('POST', mode === 'login' ? '/api/login' : '/api/register', {
          username: username.value,
          password: password.value,
        });
        router();
      } catch (e2) {
        err.textContent = e2.message;
      } finally {
        submit.disabled = false;
      }
    },
  }, username, password, err, submit);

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
    h('p', { class: 'muted' }, 'Logged in as ', h('strong', {}, me.user.username)),
    h('div', { class: 'panel' }, h('h2', {}, 'Your parties'), list),
    h('div', { class: 'panel stack' }, h('h2', {}, 'Join a party'), join),
    h('div', { class: 'panel stack' }, h('h2', {}, 'Host a new party'), create),
  );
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
  let closed = false;

  const title = h('h1', {}, '…');
  const codeBox = h('div');
  const membersBox = h('div', { class: 'panel' });
  const voteBox = h('div');
  const gamesList = h('div');
  const gameInput = h('input', { placeholder: 'Add a game, e.g. Trackmania', maxLength: 60 });
  const addForm = h('form', {
    class: 'row',
    onsubmit: (e) => {
      e.preventDefault();
      const name = gameInput.value.trim();
      if (!name) return;
      attempt(async () => {
        await api('POST', `/api/rooms/${roomId}/games`, { name });
        gameInput.value = '';
        toast(`Added ${name}`);
        refresh();
      });
    },
  }, h('div', { class: 'grow' }, gameInput), h('button', {}, 'Add'));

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
    const poll = state.poll;
    if (poll && poll.status === 'open' && (draftPollId !== poll.id || !draftDirty)) {
      draft = [...(poll.myBallot || [])];
      draftPollId = poll.id;
      draftDirty = false;
    }
    render();
  }

  const nameOf = (id) => state.members.find((m) => m.id === id)?.username || 'Someone';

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
          h('li', {},
            h('div', { class: 'grow' },
              h('div', {}, g.name),
              h('div', { class: 'muted small' }, `added by ${g.added_by_name}`)),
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
            }, '✕'))))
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
          voted.has(m.id) && h('span', { class: 'badge' }, '✓ voted')))),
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
    }, poll ? '🗳️ Start a new vote' : '🗳️ Start live vote');

    if (!poll || poll.status !== 'open') {
      fill(voteBox, 
        h('div', { class: 'panel stack' },
          h('div', { class: 'between' }, h('h2', { style: 'margin:0' }, 'Live vote'), poll && h('span', { class: 'pill done' }, 'Finished')),
          poll ? resultsView(poll, true) : h('p', { class: 'muted' },
            'Start a vote when it is time to pick the next game. Everyone ranks the games they want to play and the winner is found by instant runoff.'),
          state.games.length < 2 && h('p', { class: 'muted small' }, 'Add at least two games first.'),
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
        unranked.map((o) => h('button', { class: 'pick', onclick: () => change([...ranked, o.id]) },
          h('span', {}, o.name), h('span', { class: 'muted' }, `+ #${ranked.length + 1}`)))),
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
        ballot),
      h('div', { class: 'panel stack' },
        h('h2', { style: 'margin:0' }, 'Results so far'),
        resultsView(poll, false),
        canManage && h('div', { class: 'row' },
          h('button', {
            class: 'grow',
            onclick: () => {
              if (!confirm('End the vote and show the final result?')) return;
              attempt(async () => {
                await api('POST', `/api/rooms/${roomId}/polls/current/close`, {});
                refresh();
              });
            },
          }, 'End vote'),
          h('button', {
            class: 'danger',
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

    return h('div', {},
      banner,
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
