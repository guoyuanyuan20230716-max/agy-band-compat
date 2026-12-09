import test from 'node:test';
import assert from 'node:assert/strict';
import { composerOversizedThresholdBytes, composerPathToFileUri } from '../lib/native-composer-drop.mjs';

test('composer drop enforces 20MB threshold and normalizes local paths to file URIs', () => {
  assert.equal(composerOversizedThresholdBytes(), 20 * 1024 * 1024);
  assert.equal(composerPathToFileUri('/Users/demo/video clip.mp4'), 'file:///Users/demo/video%20clip.mp4');
  assert.equal(composerPathToFileUri('file:///Users/demo/a.bin#L10'), 'file:///Users/demo/a.bin');
  assert.equal(composerPathToFileUri(''), '');
});
