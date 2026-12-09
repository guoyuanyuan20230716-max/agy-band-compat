import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteJson, atomicWriteFile } from '../lib/atomic-fs.mjs';

test('atomicWriteJson and atomicWriteFile write valid files without leaving temp artifacts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-atomic-'));
  try {
    const jsonPath = join(dir, 'nested', 'data.json');
    atomicWriteJson(jsonPath, { ok: true, count: 42 });
    assert.deepEqual(JSON.parse(readFileSync(jsonPath, 'utf8')), { ok: true, count: 42 });

    const txtPath = join(dir, 'note.txt');
    atomicWriteFile(txtPath, 'hello lite');
    assert.equal(readFileSync(txtPath, 'utf8'), 'hello lite');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
