import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const MAC_LAUNCHER_APP_NAME = 'Antigravity (AGY-Band).app';
const BUNDLE_ID = 'com.jetsonchan.agy-band.launcher';
const TARGET_APP = '/Applications/Antigravity.app';

export function macLauncherPath(home = homedir()) {
  return join(home, 'Applications', MAC_LAUNCHER_APP_NAME);
}

export function isOwnedMacLauncher(appPath) {
  try {
    const plistPath = join(appPath, 'Contents', 'Info.plist');
    const launchPath = join(appPath, 'Contents', 'MacOS', 'launch');
    if (!existsSync(plistPath) || !existsSync(launchPath)) return false;
    const plist = readFileSync(plistPath, 'utf8');
    return plist.includes(`<string>${BUNDLE_ID}</string>`);
  } catch {
    return false;
  }
}

export function getMacLauncherStatus(home = homedir()) {
  const appPath = macLauncherPath(home);
  const supported = process.platform === 'darwin';
  return {
    supported,
    exists: supported && isOwnedMacLauncher(appPath),
    path: appPath,
    command: 'open -a Antigravity --args --remote-debugging-port=0'
  };
}

function findSourceIcon() {
  const resDir = join(TARGET_APP, 'Contents', 'Resources');
  if (!existsSync(resDir)) return null;
  try {
    const icns = readdirSync(resDir).find(name => name.endsWith('.icns'));
    return icns ? { name: icns, fullPath: join(resDir, icns) } : null;
  } catch {
    return null;
  }
}

export function createMacLauncher(home = homedir()) {
  if (process.platform !== 'darwin') {
    return { supported: false, exists: false, path: macLauncherPath(home) };
  }
  const appPath = macLauncherPath(home);
  if (existsSync(appPath) && !isOwnedMacLauncher(appPath)) {
    throw new Error('目标路径已存在同名非 AGY-Band 应用，已保留原文件');
  }
  const contents = join(appPath, 'Contents');
  const macosDir = join(contents, 'MacOS');
  const resDir = join(contents, 'Resources');
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(resDir, { recursive: true });

  const icon = findSourceIcon();
  let iconKey = '';
  if (icon) {
    try {
      copyFileSync(icon.fullPath, join(resDir, icon.name));
      iconKey = `\n  <key>CFBundleIconFile</key>\n  <string>${icon.name.replace(/\.icns$/i, '')}</string>`;
    } catch {}
  }

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Antigravity (AGY-Band)</string>
  <key>CFBundleExecutable</key>
  <string>launch</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Antigravity (AGY-Band)</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>LSUIElement</key>
  <true/>${iconKey}
</dict>
</plist>
`;
  writeFileSync(join(contents, 'Info.plist'), plist, 'utf8');

  const script = `#!/bin/sh
if [ -d "${TARGET_APP}" ]; then
  exec /usr/bin/open -a "${TARGET_APP}" --args --remote-debugging-port=0 "$@"
fi
exec /usr/bin/open -a "Antigravity" --args --remote-debugging-port=0 "$@"
`;
  const launchFile = join(macosDir, 'launch');
  writeFileSync(launchFile, script, 'utf8');
  chmodSync(launchFile, 0o755);

  try {
    const now = new Date();
    utimesSync(appPath, now, now);
  } catch {}

  return getMacLauncherStatus(home);
}

export function removeMacLauncher(home = homedir()) {
  const appPath = macLauncherPath(home);
  if (isOwnedMacLauncher(appPath)) {
    rmSync(appPath, { recursive: true, force: true });
  }
  return getMacLauncherStatus(home);
}

export function revealMacLauncher(home = homedir()) {
  const status = getMacLauncherStatus(home);
  if (status.supported && status.exists) {
    execFileSync('/usr/bin/open', ['-R', status.path], { stdio: 'ignore' });
  }
  return status;
}
