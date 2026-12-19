import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diskGbFromRequirements } from '../steam.js';

const ul = (...items) => `<ul class="bb_ul">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;

test('German storage line', () => {
  assert.equal(diskGbFromRequirements(ul('<strong>Arbeitsspeicher:</strong> 4 GB RAM', '<strong>Speicherplatz:</strong> 15 GB verfügbarer Speicherplatz')), 15);
});

test('"Speicher" alone is RAM and is ignored; Festplatte in MB', () => {
  assert.equal(diskGbFromRequirements(ul('<strong>Speicher:</strong> 512 MB', '<strong>Festplatte:</strong> 200 MB')), 0.2);
  assert.equal(diskGbFromRequirements(ul('<strong>Speicher:</strong> 512 MB')), null);
});

test('English labels, decimals and TB', () => {
  assert.equal(diskGbFromRequirements(ul('<strong>Memory:</strong> 8 GB RAM', '<strong>Hard Drive:</strong> 2.5 GB')), 2.5);
  assert.equal(diskGbFromRequirements(ul('<strong>Storage:</strong> 1 TB available space')), 1024);
});

test('missing or odd input', () => {
  assert.equal(diskGbFromRequirements(undefined), null);
  assert.equal(diskGbFromRequirements([]), null);
  assert.equal(diskGbFromRequirements(ul('<strong>Graphics:</strong> 2 GB VRAM')), null);
});
