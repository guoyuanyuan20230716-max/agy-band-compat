import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installPlugin, installationPaths, uninstallPlugin } from '../lib/lifecycle.mjs';
import { collectPackage, decodePackage, encodePackage, validatePackage, writePackage } from '../lib/package.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('collectPackage and round-trip encode/decode succeed on the Lite Composer repository', () => {
  const bundle = collectPackage(repoRoot);
  assert.equal(bundle.id, 'agy-band');
  assert.ok(bundle.files.some(f => f.path === 'lib/native-ui.js'));
  assert.ok(bundle.files.some(f => f.path === 'lib/native-composer-drop.mjs'));
  assert.ok(!bundle.files.some(f => f.path === 'lib/intent-predictor.mjs'));
  assert.ok(!bundle.files.some(f => f.path === 'lib/native-beta-ai.js'));
  assert.ok(!bundle.files.some(f => f.path === 'lib/native-panels.js'));
  assert.ok(!bundle.files.some(f => f.path === 'lib/native-i18n.js'));
  assert.ok(!bundle.files.some(f => f.path.startsWith('lib/locales/')));
  assert.ok(bundle.files.some(f => f.path === 'skills/find-codex/SKILL.md'));
  assert.ok(bundle.files.some(f => f.path === 'skills/find-codex/scripts/run_codex.py'));
  assert.ok(bundle.files.some(f => f.path === 'docs/INSTALL_AGENT.md'));
  assert.ok(!bundle.files.some(f => f.path.startsWith('rules/')));

  const encoded = encodePackage(bundle);
  const decoded = decodePackage(encoded, bundle.version);
  validatePackage(decoded, bundle.version);
  assert.equal(decoded.files.length, bundle.files.length);
});

test('installPlugin rollback restores previous installation and uninstallPlugin protects native data & --keep-settings', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-band-lifecycle-'));
  try {
    const paths = installationPaths(home);
    // Seed a simulated native conversation file that must never be touched
    const convFile = join(paths.root, 'antigravity', 'conversations', 'keep-me.pb');
    mkdirSync(dirname(convFile), { recursive: true });
    writeFileSync(convFile, 'native-chat-history', 'utf8');

    // 1. Fresh install succeeds
    const installed = await installPlugin({ source: repoRoot, home, stop: async () => {} });
    assert.ok(installed.version);
    assert.equal(existsSync(join(paths.installed, 'plugin.json')), true);
    const cfgAfterInstall = JSON.parse(readFileSync(paths.config, 'utf8'));
    assert.equal(cfgAfterInstall.plugins['agy-band'].enabled, true);

    // Seed user settings
    mkdirSync(paths.data, { recursive: true });
    const settingsFile = join(paths.data, 'settings.json');
    writeFileSync(settingsFile, JSON.stringify({ composerWorkingBeam: true }), 'utf8');

    // 2. Failed upgrade rolls back cleanly to previous installation
    await assert.rejects(
      () => installPlugin({
        source: repoRoot,
        home,
        stop: async () => {},
        verify: async () => { throw new Error('simulated verify failure'); }
      }),
      /simulated verify failure/
    );
    assert.equal(existsSync(join(paths.installed, 'plugin.json')), true);
    assert.equal(existsSync(settingsFile), true);

    // 3. Uninstall with purge=false (--keep-settings) keeps settings & native chats
    const keepRes = await uninstallPlugin({ home, purge: false, stop: async () => {} });
    assert.equal(keepRes.purged, false);
    assert.equal(existsSync(paths.installed), false);
    assert.equal(existsSync(settingsFile), true);
    assert.equal(readFileSync(convFile, 'utf8'), 'native-chat-history');

    // 4. Re-install and full uninstall (purge=true) removes plugin data while preserving native chats
    await installPlugin({ source: repoRoot, home, stop: async () => {} });
    const purgeRes = await uninstallPlugin({ home, purge: true, stop: async () => {} });
    assert.equal(purgeRes.purged, true);
    assert.equal(existsSync(paths.installed), false);
    assert.equal(existsSync(settingsFile), false);
    assert.equal(readFileSync(convFile, 'utf8'), 'native-chat-history');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('real CLI install/reinstall/uninstall from extracted package isolates upstream powertools, relative --home, and managed Skill edits', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'agy-band-cli-e2e-'));
  try {
    // Extract from built release bundle to simulate a real downloaded package
    const extracted = join(workDir, 'pkg');
    const bundle = decodePackage(encodePackage(collectPackage(repoRoot)));
    writePackage(bundle, extracted);

    const profileDir = join(workDir, 'profile');
    mkdirSync(profileDir, { recursive: true });

    // Seed a simulated upstream agy-powertools installation that MUST remain untouched
    const upstreamPlugin = join(profileDir, '.gemini', 'config', 'plugins', 'agy-powertools', 'plugin.json');
    const upstreamData = join(profileDir, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools', 'settings.json');
    mkdirSync(dirname(upstreamPlugin), { recursive: true });
    mkdirSync(dirname(upstreamData), { recursive: true });
    writeFileSync(upstreamPlugin, JSON.stringify({ name: 'agy-powertools', version: '2.99.0' }), 'utf8');
    writeFileSync(upstreamData, JSON.stringify({ upstream: true }), 'utf8');

    // Seed a decoy file outside the skill directory to verify manifest traversal protection
    const outsideFile = join(profileDir, '.agents', 'skills', 'outside.txt');
    mkdirSync(dirname(outsideFile), { recursive: true });
    writeFileSync(outsideFile, 'do-not-delete', 'utf8');

    // 1. Install via real scripts/install.mjs using a RELATIVE --home ./profile
    const installOut = execFileSync(
      process.execPath,
      [join(extracted, 'scripts', 'install.mjs'), '--home', './profile', '--json'],
      { cwd: workDir, encoding: 'utf8' }
    );
    const installJson = JSON.parse(installOut);
    assert.equal(installJson.version, bundle.version);
    assert.equal(existsSync(join(profileDir, '.gemini', 'config', 'plugins', 'agy-band', 'plugin.json')), true);
    assert.equal(existsSync(upstreamPlugin), true);
    assert.equal(existsSync(upstreamData), true);

    const skillDir = join(profileDir, '.agents', 'skills', 'find-codex');
    const skillMd = join(skillDir, 'SKILL.md');
    const skillMarker = join(skillDir, '.agy-band-managed.json');
    const userNote = join(skillDir, 'local-notes.md');
    assert.equal(existsSync(skillMd), true);
    assert.equal(existsSync(skillMarker), true);

    // 2. Modify managed SKILL.md + add user file, then reinstall -> modified file must be preserved
    writeFileSync(skillMd, '# Custom User Edit\n', 'utf8');
    writeFileSync(userNote, 'personal note\n', 'utf8');
    const reinstallOut = execFileSync(
      process.execPath,
      [join(extracted, 'scripts', 'install.mjs'), '--home', './profile', '--json'],
      { cwd: workDir, encoding: 'utf8' }
    );
    const reinstallJson = JSON.parse(reinstallOut);
    assert.deepEqual(reinstallJson.preservedSkillFiles, ['SKILL.md']);
    assert.equal(readFileSync(skillMd, 'utf8'), '# Custom User Edit\n');
    assert.equal(readFileSync(userNote, 'utf8'), 'personal note\n');

    // 3. Inject malicious path traversal & missing-hash entries into manifest before uninstall
    const manifest = JSON.parse(readFileSync(skillMarker, 'utf8'));
    manifest.files.push(
      { path: '../outside.txt', sha256: '0'.repeat(64) },
      { path: 'local-notes.md' }
    );
    writeFileSync(skillMarker, JSON.stringify(manifest, null, 2), 'utf8');

    // 4. Missing --home value must fail instead of falling back to real homedir
    assert.throws(
      () => execFileSync(process.execPath, [join(extracted, 'scripts', 'uninstall.mjs'), '--home'], { cwd: workDir, stdio: 'pipe' })
    );

    // 5. Uninstall via real scripts/uninstall.mjs using RELATIVE --home ./profile
    const uninstallOut = execFileSync(
      process.execPath,
      [join(extracted, 'scripts', 'uninstall.mjs'), '--home', './profile', '--json'],
      { cwd: workDir, encoding: 'utf8' }
    );
    const uninstallJson = JSON.parse(uninstallOut);
    assert.equal(uninstallJson.removed, true);
    assert.equal(existsSync(join(profileDir, '.gemini', 'config', 'plugins', 'agy-band')), false);
    // Upstream plugin & data untouched
    assert.equal(existsSync(upstreamPlugin), true);
    assert.equal(existsSync(upstreamData), true);
    // Outside file, user note, and user-modified SKILL.md preserved; untouched managed script removed
    assert.equal(readFileSync(outsideFile, 'utf8'), 'do-not-delete');
    assert.equal(readFileSync(skillMd, 'utf8'), '# Custom User Edit\n');
    assert.equal(readFileSync(userNote, 'utf8'), 'personal note\n');
    assert.equal(existsSync(join(skillDir, 'scripts', 'run_codex.py')), false);
    assert.equal(existsSync(skillMarker), false);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
