import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSteamInput, describeSteam, storedValue, resolveVanity, SteamInputError } from '../steamid.js';

test('friend code and SteamID convert both ways', () => {
  const p = parseSteamInput(' 22202 ');
  assert.equal(p.id64, '76561197960287930');
  const d = describeSteam(storedValue(p));
  assert.equal(d.friendCode, '22202');
  assert.equal(d.url, 'https://steamcommunity.com/profiles/76561197960287930');
  assert.equal(d.addUrl, 'steam://friends/add/76561197960287930');
});

test('profile links', () => {
  assert.deepEqual(parseSteamInput('https://steamcommunity.com/profiles/76561197960287930/'), { id64: '76561197960287930' });
  assert.deepEqual(parseSteamInput('steamcommunity.com/profiles/76561197960287930'), { id64: '76561197960287930' });
  assert.deepEqual(parseSteamInput('https://steamcommunity.com/id/some_player/'), { vanity: 'some_player' });
  assert.deepEqual(parseSteamInput('76561197960287930'), { id64: '76561197960287930' });
  assert.equal(describeSteam('id/some_player').url, 'https://steamcommunity.com/id/some_player');
  assert.equal(describeSteam('id/some_player').friendCode, null);
});

test('names and broken input are refused with help', () => {
  for (const bad of ['AnnaTheFragger', '0', '99999999999', 'https://steamcommunity.com/profiles/123', 'https://s.team/p/abcd-efgh/xyz', 'https://example.com/id/x']) {
    assert.throws(() => parseSteamInput(bad), SteamInputError, bad);
  }
  assert.equal(parseSteamInput('  '), null);
});

test('old free text is shown as invalid', () => {
  assert.equal(describeSteam('AnnaTheFragger').invalid, 'AnnaTheFragger');
});

test('custom links are looked up', async () => {
  const ok = async () => ({ ok: true, text: async () => '<?xml version="1.0"?><profile><steamID64>76561197960287930</steamID64><steamID><![CDATA[Some Player]]></steamID></profile>' });
  const missing = async () => ({ ok: true, text: async () => '<response><error><![CDATA[The specified profile could not be found.]]></error></response>' });
  const down = async () => { throw new Error('offline'); };
  assert.equal(await resolveVanity('x', ok), '76561197960287930');
  assert.equal(await resolveVanity('x', missing), null);
  assert.equal(await resolveVanity('x', down), undefined);
});
