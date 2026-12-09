import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeSource } from '../lib/native-host.mjs';

test('nativeSource compiles cleanly as valid JS and includes only composer features + mini settings popover', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-lite-source-'));
  try {
    const src = nativeSource('https://127.0.0.1:12345', [], { dataDir: dir });
    assert.doesNotThrow(() => new Function(src));
    assert.ok(src.includes('agy-usage-band-inline'));
    assert.ok(src.includes('agy-lite-settings-trigger'));
    assert.ok(src.includes('agy-lite-settings-panel'));
    assert.ok(src.includes('composerOversizedThresholdBytes'));
    assert.ok(src.includes('globalThis.__agyBandLiteComposer=true'));
    assert.ok(!src.includes('globalThis.__agyLocalePack='));
    assert.ok(!src.includes('globalThis.__agyLanguages='));
    assert.ok(!src.includes('native-panels'));
    assert.ok(!src.includes('setSettings('));
    assert.ok(!src.includes('查看账号与额度'));
    assert.ok(!src.includes('Tab 意图预测'));
    assert.ok(!src.includes('长文本粘贴转 .txt'));
    assert.ok(!src.includes('外框额度光环'));
    assert.ok(!src.includes('agy-composer-quota-halo'));
    assert.ok(!src.includes('静谧灰'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
