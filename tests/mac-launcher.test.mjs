import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMacLauncher, getMacLauncherStatus, macLauncherPath, removeMacLauncher } from '../lib/mac-launcher.mjs';

test('macOS direct launcher creates, reports, removes cleanly, and protects unowned same-name apps', () => {
  if (process.platform !== 'darwin') return;
  const dir = mkdtempSync(join(tmpdir(), 'agy-band-mac-launcher-'));
  try {
    // 1. Unowned same-name app must not be overwritten or deleted
    const appPath = macLauncherPath(dir);
    mkdirSync(join(appPath, 'Contents'), { recursive: true });
    const foreignMarker = join(appPath, 'Contents', 'Info.plist');
    writeFileSync(foreignMarker, '<plist><dict><string>com.example.other</string></dict></plist>', 'utf8');
    assert.equal(getMacLauncherStatus(dir).exists, false);
    assert.throws(() => createMacLauncher(dir), /同名非 AGY-Band 应用/);
    removeMacLauncher(dir);
    assert.equal(existsSync(foreignMarker), true);
    rmSync(appPath, { recursive: true, force: true });

    // 2. Owned launcher lifecycle works end-to-end
    const before = getMacLauncherStatus(dir);
    assert.equal(before.supported, true);
    assert.equal(before.exists, false);

    const created = createMacLauncher(dir);
    assert.equal(created.exists, true);
    assert.equal(existsSync(join(created.path, 'Contents', 'Info.plist')), true);
    const launchScript = readFileSync(join(created.path, 'Contents', 'MacOS', 'launch'), 'utf8');
    assert.match(launchScript, /--remote-debugging-port=0/);

    const removed = removeMacLauncher(dir);
    assert.equal(removed.exists, false);
    assert.equal(existsSync(created.path), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
