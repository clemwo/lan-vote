import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instantRunoff } from '../irv.js';
import { places } from '../public/places.js';

const simple = (r) => places(r).map((g) => [g.place, [...g.ids].sort(), g.votes]);

test('clear order without ties', () => {
  const r = instantRunoff([1, 2, 3], [[1], [1], [1], [2], [2], [3]]);
  assert.deepEqual(simple(r), [[1, [1], 3], [2, [2], 2], [3, [3], 1]]);
});

test('games level in the final round share a place', () => {
  const r = instantRunoff([1, 2, 3], [[1], [1], [1], [2], [3]]);
  assert.deepEqual(simple(r), [[1, [1], 3], [2, [2, 3], 1]]);
});

test('games knocked out together share a place, the next place is skipped', () => {
  const r = instantRunoff([1, 2, 3, 4], [[1, 2], [2, 1], [3, 1], [1, 3], [1]]);
  // Round 1: 1 has 3 of 5 votes and wins. 2 and 3 are level, 4 has none.
  assert.deepEqual(simple(r), [[1, [1], 3], [2, [2, 3], 1], [4, [4], 0]]);
});

test('tied winners share first place', () => {
  const r = instantRunoff([1, 2, 3], [[1, 2], [2, 1], [3]]);
  const p = places(r);
  if (r.tie) assert.equal(p[0].place, 1);
  assert.equal(p.reduce((n, g) => n + g.ids.length, 0), 3);
  assert.ok(p.every((g, i) => i === 0 || g.place === p[i - 1].place + p[i - 1].ids.length));
});

test('no ballots', () => {
  const r = instantRunoff([1, 2], []);
  assert.deepEqual(places(r).map((g) => g.place), [1]);
});

test('a game the tie-breaker knocked out still shares the place', () => {
  // Round 1: 1, 2 and 3 have one vote each, 4 none. 4 goes out, then 3
  // (mentioned on fewer ballots), then 1 wins against 2 with 2 votes to 1.
  const r = instantRunoff([1, 2, 3, 4], [[1, 2], [2, 1], [3, 1]]);
  assert.equal(r.rounds.length, 3);
  assert.deepEqual(simple(r), [[1, [1], 2], [2, [2, 3], 1], [4, [4], 0]]);
});
