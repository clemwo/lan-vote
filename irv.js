// Instant-runoff (ranked choice) vote counting.
//
// optionIds: list of candidate ids.
// ballots:   list of rankings, each an array of option ids, most preferred first.
//            A voter may rank as few or as many options as they like.
//
// Each round, every ballot counts for its highest-ranked option that is still in
// the race. An option with more than half of the active ballots wins. Otherwise
// the option with the fewest votes is eliminated and its ballots move on to
// their next choice. Ballots with no remaining choices are "exhausted".
//
// Ties for last place are broken by: fewer total mentions on all ballots, then
// fewer votes in earlier rounds. This also applies when every remaining option
// is tied. If still tied, all tied options are dropped together, unless that
// would drop everyone, which is a tie for the win.

export function instantRunoff(optionIds, ballots) {
  const valid = new Set(optionIds);
  const clean = ballots
    .map((b) => [...new Set(b.filter((id) => valid.has(id)))])
    .filter((b) => b.length > 0);

  const mentions = new Map(optionIds.map((id) => [id, 0]));
  for (const b of clean) for (const id of b) mentions.set(id, mentions.get(id) + 1);

  const remaining = new Set(optionIds);
  const rounds = [];

  while (true) {
    const counts = new Map([...remaining].map((id) => [id, 0]));
    let exhausted = 0;
    for (const b of clean) {
      const top = b.find((id) => remaining.has(id));
      if (top === undefined) exhausted++;
      else counts.set(top, counts.get(top) + 1);
    }
    const active = clean.length - exhausted;
    const round = { counts: Object.fromEntries(counts), active, exhausted, eliminated: [] };
    rounds.push(round);

    if (remaining.size === 0 || active === 0) {
      return { ballots: clean.length, rounds, winners: [], tie: false };
    }

    const values = [...counts.values()];
    const max = Math.max(...values);
    if (max * 2 > active) {
      const winner = [...counts].find(([, n]) => n === max)[0];
      return { ballots: clean.length, rounds, winners: [winner], tie: false };
    }

    const min = Math.min(...values);
    let lowest = [...counts].filter(([, n]) => n === min).map(([id]) => id);

    if (lowest.length > 1) {
      // Tie-break 1: fewest total mentions.
      const minMentions = Math.min(...lowest.map((id) => mentions.get(id)));
      lowest = lowest.filter((id) => mentions.get(id) === minMentions);
    }
    // Tie-break 2: fewest votes in earlier rounds, most recent first.
    for (let r = rounds.length - 2; r >= 0 && lowest.length > 1; r--) {
      const prev = rounds[r].counts;
      const m = Math.min(...lowest.map((id) => prev[id] ?? 0));
      lowest = lowest.filter((id) => (prev[id] ?? 0) === m);
    }

    if (lowest.length === remaining.size) {
      // Everyone left is tied and no tie-breaker separates them.
      return { ballots: clean.length, rounds, winners: [...remaining], tie: true };
    }

    round.eliminated = lowest;
    for (const id of lowest) remaining.delete(id);
  }
}
