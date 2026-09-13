import test from 'node:test';
import assert from 'node:assert/strict';
import { patchAchievementFlags } from './packer.mjs';

const eightFf = Buffer.alloc(8, 0xFF);
const sixteenFf = Buffer.alloc(16, 0xFF);

test('patches the /cheat flag without changing the trailing non-flag byte', () => {
  const payload = Buffer.concat([
    Buffer.from([0xAA, 0x01, 0x00, 0x01]),
    sixteenFf,
    Buffer.from('cheat-will-disable-achievements\0', 'ascii'),
  ]);

  const result = patchAchievementFlags(payload);

  assert.equal(result.foundCheatMarker, true);
  assert.deepEqual(result.changes.map(change => change.label), ['command/cheat']);
  assert.equal(result.buffer[1], 0x00);
  assert.equal(result.buffer[2], 0x00);
  assert.equal(result.buffer[3], 0x01);
});

test('patches both command and editor flags in the combined cheat layout', () => {
  const payload = Buffer.concat([
    Buffer.from([0x01, 0x01, 0x01]),
    sixteenFf,
    Buffer.from('player-tried-using-cheat\0', 'ascii'),
  ]);

  const result = patchAchievementFlags(payload);

  assert.deepEqual(result.changes.map(change => change.label), ['command/cheat', 'editor']);
  assert.equal(result.buffer[0], 0x00);
  assert.equal(result.buffer[1], 0x00);
  assert.equal(result.buffer[2], 0x01);
});

test('patches both flags in an editor save anchored by editor markers', () => {
  const editorWillMarker = Buffer.from('editor-will-disable-achievements', 'ascii');
  const editorTriedMarker = Buffer.from('player-tried-using-editor', 'ascii');
  const payload = Buffer.concat([
    Buffer.from([0x01, 0x01]),
    eightFf,
    Buffer.from([0x82, 0x01]),
    Buffer.alloc(6),
    eightFf,
    Buffer.from([0x50, 0x46]),
    Buffer.alloc(32),
    editorWillMarker,
    Buffer.alloc(65 - editorWillMarker.length),
    editorTriedMarker,
  ]);

  const result = patchAchievementFlags(payload);

  assert.deepEqual(result.changes.map(change => change.label), ['editor']);
  assert.equal(result.buffer[0], 0x00);
  assert.equal(result.buffer[1], 0x01);
  assert.equal(result.buffer.indexOf(editorWillMarker), 60);
});

test('patches a unique editor structure when its text markers have scrolled out', () => {
  const payload = Buffer.concat([
    Buffer.from([0x01, 0x01]),
    eightFf,
    Buffer.from([0x82, 0x01]),
    Buffer.alloc(6),
    eightFf,
    Buffer.from([0x50, 0x46]),
  ]);

  const result = patchAchievementFlags(payload);

  assert.equal(result.foundUniqueEditorStructure, true);
  assert.deepEqual(result.changes.map(change => change.label), ['editor']);
  assert.equal(result.buffer[0], 0x00);
  assert.equal(result.buffer[1], 0x01);
});

test('does not patch ambiguous editor structures without markers', () => {
  const structure = Buffer.concat([
    Buffer.from([0x01, 0x01]),
    eightFf,
    Buffer.from([0x82, 0x01]),
    Buffer.alloc(6),
    eightFf,
    Buffer.from([0x50, 0x46]),
  ]);
  const payload = Buffer.concat([structure, Buffer.alloc(32), structure]);

  const result = patchAchievementFlags(payload);

  assert.equal(result.foundUniqueEditorStructure, false);
  assert.equal(result.changes.length, 0);
});

test('does not patch an unanchored editor-looking byte sequence', () => {
  const payload = Buffer.concat([Buffer.from([0x01, 0x01]), eightFf]);

  const result = patchAchievementFlags(payload);

  assert.equal(result.changes.length, 0);
  assert.deepEqual(result.buffer, payload);
});

test('does not patch speculative legacy bytes just because an editor marker exists', () => {
  const payload = Buffer.concat([
    Buffer.from([0xFF, 0xFF, 0x01, 0x01, 0x00]),
    Buffer.from('editor-will-disable-achievements\0', 'ascii'),
  ]);

  const result = patchAchievementFlags(payload);

  assert.equal(result.changes.length, 0);
  assert.deepEqual(result.buffer, payload);
});

test('keeps command marker support with the 16-byte FF layout', () => {
  const prefix = Buffer.alloc(11, 0x00);
  prefix[0] = 0x01;
  const payload = Buffer.concat([
    prefix,
    sixteenFf,
    Buffer.from('command-ran\0', 'ascii'),
  ]);

  const result = patchAchievementFlags(payload);

  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].label, 'command/cheat');
  assert.equal(result.buffer[0], 0x00);
});

test('patches both flags in the large-save achievement layout', () => {
  const prefix = Buffer.alloc(20, 0x00);
  prefix[9] = 0x01;
  prefix[10] = 0x01;
  prefix[11] = 0x01;
  prefix[12] = 0x07;
  prefix[13] = 0xFE;
  prefix[14] = 0x6E;
  const payload = Buffer.concat([
    prefix,
    sixteenFf,
    Buffer.from('command-ran\0', 'ascii'),
  ]);

  const result = patchAchievementFlags(payload);

  assert.deepEqual(result.changes.map(change => change.label), ['command/cheat', 'editor']);
  assert.equal(result.buffer[9], 0x00);
  assert.equal(result.buffer[10], 0x00);
});

test('patches a unique large-save layout when all text markers are gone', () => {
  const payload = Buffer.concat([
    Buffer.from([0x01, 0x01, 0x01, 0x07, 0xFE, 0x6E]),
    Buffer.alloc(5),
    sixteenFf,
  ]);

  const result = patchAchievementFlags(payload);

  assert.equal(result.foundUniqueLargeAchievementStructure, true);
  assert.deepEqual(result.changes.map(change => change.label), ['command/cheat', 'editor']);
  assert.equal(result.buffer[0], 0x00);
  assert.equal(result.buffer[1], 0x00);
});

test('does not patch ambiguous large-save layouts without markers', () => {
  const structure = Buffer.concat([
    Buffer.from([0x01, 0x01, 0x01, 0x07, 0xFE, 0x6E]),
    Buffer.alloc(5),
    sixteenFf,
  ]);
  const payload = Buffer.concat([structure, Buffer.alloc(32), structure]);

  const result = patchAchievementFlags(payload);

  assert.equal(result.foundUniqueLargeAchievementStructure, false);
  assert.equal(result.changes.length, 0);
});

test('does not patch legacy-looking bytes elsewhere in a command save', () => {
  const prefix = Buffer.alloc(11, 0x00);
  prefix[0] = 0x01;
  const legacyLookingData = Buffer.from([0xFF, 0xFF, 0x00, 0x01, 0x00]);
  const payload = Buffer.concat([
    prefix,
    sixteenFf,
    Buffer.from('command-ran\0', 'ascii'),
    legacyLookingData,
  ]);

  const result = patchAchievementFlags(payload);

  assert.equal(result.changes.length, 1);
  assert.equal(result.buffer.at(-2), 0x01);
});

test('restores the editor-only legacy global search only when explicitly enabled', () => {
  const legacyLookingData = Buffer.from([0xFF, 0xFF, 0x01, 0x01, 0x00]);
  const payload = Buffer.concat([
    Buffer.from('command-ran\0', 'ascii'),
    legacyLookingData,
  ]);

  const result = patchAchievementFlags(payload, { allowLegacyGlobalEditorSearch: true });

  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].label, 'legacy global editor');
  assert.equal(result.buffer.at(-2), 0x00);
});
