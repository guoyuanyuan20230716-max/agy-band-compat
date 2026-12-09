import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSettingsStore, DEFAULT_SETTINGS, normalizeSettings } from '../lib/settings.mjs';

test('settings store enables pasteCollapse by default and ignores removed keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-lite-settings-'));
  try {
    assert.equal(DEFAULT_SETTINGS.pasteCollapse, true);
    assert.equal(DEFAULT_SETTINGS.pasteCollapseThreshold, 2000);
    assert.equal(DEFAULT_SETTINGS.contextRing, false);
    assert.equal(DEFAULT_SETTINGS.cacheHitStat, false);
    assert.equal(DEFAULT_SETTINGS.composerQuota5h, false);
    assert.equal(DEFAULT_SETTINGS.composerQuota7d, false);
    assert.equal(DEFAULT_SETTINGS.composerCodexButton, true);
    assert.equal(DEFAULT_SETTINGS.composerQuotaMode, 'used');

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({
      contextRing: true,
      cacheHitStat: true,
      composerQuota5h: true,
      composerQuota7d: false,
      composerQuotaMode: 'remaining',
      composerWorkingBeam: true,
      composerWorkingBeamPalette: 'aurora',
      composerWorkingBeamSpeed: 150,
      // Legacy removed keys should be silently ignored on read
      composerQuotaWindow: 'both',
      usageBandPalette: 'ocean',
      composerQuotaStyle: 'icon',
      betaComposerPredict: true,
      compact: true,
      multiAccount: true,
      proxyEnabled: true,
      language: 'ja'
    }));

    const store = createSettingsStore(dir);
    const loaded = store.get();
    assert.equal(loaded.contextRing, true);
    assert.equal(loaded.cacheHitStat, true);
    assert.equal(loaded.composerQuota5h, true);
    assert.equal(loaded.composerQuota7d, false);
    assert.equal(loaded.composerQuotaMode, 'remaining');
    assert.equal(loaded.pasteCollapse, true);
    assert.equal(loaded.composerWorkingBeam, true);
    assert.equal(loaded.composerWorkingBeamPalette, 'aurora');
    assert.equal(loaded.composerWorkingBeamSpeed, 150);
    assert.equal('composerQuotaWindow' in loaded, false);
    assert.equal('usageBandPalette' in loaded, false);
    assert.equal('composerQuotaStyle' in loaded, false);
    assert.equal('betaComposerPredict' in loaded, false);
    assert.equal('multiAccount' in loaded, false);
    assert.equal('proxyEnabled' in loaded, false);

    assert.throws(() => store.set({ betaComposerPredict: true }), /设置选项无效/);
    const reset = store.reset();
    assert.deepEqual(reset, DEFAULT_SETTINGS);
    assert.equal(normalizeSettings({ pasteCollapseThreshold: 10 }).pasteCollapseThreshold, 200);
    assert.equal(normalizeSettings({ composerQuotaMode: 'remaining' }).composerQuotaMode, 'remaining');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
