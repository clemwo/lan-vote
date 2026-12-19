import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instantRunoff } from '../irv.js';

test('majority of first choices wins in round 1', () => {
  const r = instantRunoff([1, 2, 3], [[1], [1, 2], [2], [1, 3]]);
  assert.deepEqual(r.winners, [1]);
  assert.equal(r.rounds.length, 1);
});

test('votes transfer after elimination', () => {
  // first choices: A=2, B=2, C=1 -> C eliminated, its ballot goes to B
  const r = instantRunoff(['A', 'B', 'C'], [['A'], ['A'], ['B'], ['B'], ['C', 'B']]);
  assert.deepEqual(r.winners, ['B']);
  assert.deepEqual(r.rounds[0].eliminated, ['C']);
  assert.equal(r.rounds[1].counts.B, 3);
});

test('exhausted ballots shrink the majority threshold', () => {
  const r = instantRunoff(['A', 'B', 'C'], [['A'], ['A'], ['B'], ['B'], ['C']]);
  // C eliminated (mentions tie-break irrelevant), its ballot exhausts, A vs B 2-2 -> tie
  assert.equal(r.tie, true);
  assert.deepEqual(r.winners.sort(), ['A', 'B']);
});

test('zero-vote options are removed', () => {
  const r = instantRunoff([1, 2, 3, 4], [[1, 2], [2, 1], [1]]);
  assert.deepEqual(r.winners, [1]);
});

test('no ballots means no winner', () => {
  const r = instantRunoff([1, 2], []);
  assert.deepEqual(r.winners, []);
  assert.equal(r.ballots, 0);
});

test('unknown and duplicate ids are ignored', () => {
  const r = instantRunoff([1, 2], [[9, 1, 1], [2]]);
  assert.equal(r.ballots, 2);
  assert.equal(r.tie, true);
});

test('last-place tie broken by total mentions', () => {
  // first choices: A=3, B=1, C=1. B is mentioned more (as 2nd choice), so C goes.
  const r = instantRunoff(['A', 'B', 'C'], [['A', 'B'], ['A', 'B'], ['A'], ['B'], ['C', 'B']]);
  assert.deepEqual(r.winners, ['A']);
  const r2 = instantRunoff(['A', 'B', 'C', 'D'], [['A'], ['A'], ['D', 'B'], ['D', 'B'], ['B'], ['C']]);
  // round 1: A2 D2 B1 C1 -> B has 3 mentions, C 1 -> C out
  assert.deepEqual(r2.rounds[0].eliminated, ['C']);
});

test('all tied on first choices: second choices decide', () => {
  const r = instantRunoff(['TM', 'CS', 'AOE'], [['TM', 'CS'], ['CS'], ['AOE', 'TM']]);
  assert.deepEqual(r.rounds[0].eliminated, ['AOE']);
  assert.deepEqual(r.winners, ['TM']);
  assert.equal(r.tie, false);
});
