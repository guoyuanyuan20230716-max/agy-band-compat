import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { normalizeSettings } from '../lib/settings.mjs';

const source = readFileSync(new URL('../lib/host-chinese.js', import.meta.url), 'utf8');
const mount = runInNewContext(source + '\nmountHostChinese');

function fixture(language) {
  let tick;
  let stops = 0;
  const win = {
    navigator: { language },
    setTimeout: () => 1, clearTimeout() {},
    setInterval(callback) { tick = callback; return 2; }, clearInterval() {}
  };
  const host = mount(win, 'auto', () => {
    win.__AGY_I18N_INITIALIZED__ = true;
    return () => { stops++; delete win.__AGY_I18N_INITIALIZED__; };
  });
  return { win, host, tick: () => tick(), stopped: () => stops };
}

test('auto translates Chinese systems and force-on works on other systems', () => {
  const chinese = fixture('zh-CN');
  chinese.tick();
  assert.equal(chinese.host.active, true);
  chinese.host.setMode('off');
  assert.equal(chinese.host.active, false);
  assert.equal(chinese.stopped(), 1);

  const english = fixture('en-US');
  english.tick();
  assert.equal(english.host.active, false);
  english.host.setMode('on');
  assert.equal(english.host.active, true);
  english.host.dispose();
  assert.equal(english.stopped(), 1);
});

test('coordinates with Prism and existing Chinese localization', () => {
  const app = fixture('zh-CN');
  app.win.__agPrismHostI18n = { getStatus: () => ({ status: 'active' }) };
  app.tick();
  assert.equal(app.host.active, false);
  app.win.__agPrismHostI18n = { getStatus: () => ({ status: 'off-enforced' }) };
  app.tick();
  assert.equal(app.host.active, false);
  delete app.win.__agPrismHostI18n;
  app.win.__AGY_I18N_INITIALIZED__ = true;
  app.tick();
  assert.equal(app.host.active, false);
  delete app.win.__AGY_I18N_INITIALIZED__;
  app.tick();
  assert.equal(app.host.active, true);
  app.win.__agPrismHostI18n = { getStatus: () => ({ status: 'active' }) };
  app.tick();
  assert.equal(app.host.active, false);
  assert.equal(app.stopped(), 1);
});

test('upgrades user settings with auto mode and preserves an explicit language choice', () => {
  assert.equal(normalizeSettings({ composerCodexButton: false }).hostLocalization, 'auto');
  assert.equal(normalizeSettings({ hostLocalization: 'off' }).hostLocalization, 'off');
  assert.equal(normalizeSettings({ hostLocalization: 'unknown' }).hostLocalization, 'auto');
});
