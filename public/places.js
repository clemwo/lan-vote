// Final standings from an instant-runoff result (see irv.js).
//
// Returns groups from first to last: { place, ids, votes }. The winner comes
// first. Every other game is ranked by the votes it had in the last round it
// took part in. Games with the same number of votes share a place, even when
// the runoff's tie-breaker knocked one out earlier, and the next place is
// skipped (1, 2, 2, 4), as in sports.
//
// Ranking by those votes never puts a game knocked out earlier above one that
// lasted longer: a game still in the race always has at least as many votes
// as the game knocked out before it.
export function places(result) {
  const { rounds, winners } = result;
  if (!rounds?.length) return [];
  const lastVotes = new Map();
  for (const r of rounds) for (const [id, n] of Object.entries(r.counts)) lastVotes.set(Number(id), n);
  const groups = [];
  if (winners.length) groups.push({ ids: [...winners], votes: lastVotes.get(winners[0]) ?? 0 });
  const byVotes = new Map();
  for (const [id, n] of lastVotes) {
    if (winners.includes(id)) continue;
    byVotes.set(n, [...(byVotes.get(n) || []), id]);
  }
  [...byVotes.entries()].sort((a, b) => b[0] - a[0]).forEach(([votes, ids]) => groups.push({ ids, votes }));
  let place = 1;
  for (const g of groups) {
    g.place = place;
    place += g.ids.length;
  }
  return groups;
}
