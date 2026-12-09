import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installPlugin } from '../lib/lifecycle.mjs';
import { createMacLauncher, isOwnedMacLauncher, macLauncherPath } from '../lib/mac-launcher.mjs';

const SKILL_MARKER = '.agy-band-managed.json';
const SHA256_RE = /^[a-f0-9]{64}$/i;

function safeLstat(targetPath) {
  try { return lstatSync(targetPath); }
  catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

function hashFile(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function collectSkillFiles(dir, root = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === SKILL_MARKER) continue;
    const full = join(dir, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...collectSkillFiles(full, root));
    else if (st.isFile()) out.push({ path: relative(root, full).replaceAll('\\', '/'), sha256: hashFile(full) });
  }
  return out;
}

function parseHomeArg(args) {
  const homeIndex = args.indexOf('--home');
  if (homeIndex < 0) return undefined;
  const raw = args[homeIndex + 1];
  if (!raw || raw.startsWith('--')) throw new Error('--home 需要指定目标目录路径');
  return resolve(raw);
}

function assertNoSymlinkPath(baseDir, segments) {
  let cur = resolve(baseDir);
  if (safeLstat(cur)?.isSymbolicLink()) throw new Error(`目标目录不能是符号链接：${cur}`);
  for (const part of segments) {
    cur = join(cur, part);
    const st = safeLstat(cur);
    if (st?.isSymbolicLink()) throw new Error(`目标路径包含符号链接：${cur}`);
  }
  return cur;
}

function assertSafeTarget(rootDir, relPath) {
  if (!relPath || typeof relPath !== 'string' || relPath.includes('\\') || isAbsolute(relPath)) {
    throw new Error(`Skill 文件路径无效：${relPath}`);
  }
  const parts = relPath.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) throw new Error(`Skill 文件路径越界：${relPath}`);
  const rootResolved = resolve(rootDir);
  const full = resolve(rootResolved, ...parts);
  const rel = relative(rootResolved, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`Skill 文件路径越界：${relPath}`);
  let cur = rootResolved;
  for (const part of parts) {
    cur = join(cur, part);
    if (safeLstat(cur)?.isSymbolicLink()) {
      throw new Error(`Skill 目标包含符号链接：${relPath}`);
    }
  }
  return full;
}

function syncManagedSkill(bundledSkill, resolvedHome, version) {
  const targetSkill = assertNoSymlinkPath(resolvedHome, ['.agents', 'skills', 'find-codex']);
  const targetStat = safeLstat(targetSkill);
  if (targetStat && !targetStat.isDirectory()) {
    return { installedSkill: null, skippedExistingSkill: true, preservedSkillFiles: [] };
  }
  const markerFile = join(targetSkill, SKILL_MARKER);
  const markerStat = safeLstat(markerFile);
  if (targetStat && !markerStat) {
    return { installedSkill: null, skippedExistingSkill: true, preservedSkillFiles: [] };
  }
  let prevHashes = null;
  if (markerStat) {
    if (markerStat.isSymbolicLink() || !markerStat.isFile()) {
      return { installedSkill: null, skippedExistingSkill: true, preservedSkillFiles: [] };
    }
    let prevManifest = null;
    try { prevManifest = JSON.parse(readFileSync(markerFile, 'utf8')); } catch {}
    if (prevManifest?.owner !== 'agy-band' || !Array.isArray(prevManifest?.files)) {
      return { installedSkill: null, skippedExistingSkill: true, preservedSkillFiles: [] };
    }
    prevHashes = new Map();
    for (const entry of prevManifest.files) {
      if (entry?.path && typeof entry.path === 'string' && typeof entry.sha256 === 'string' && SHA256_RE.test(entry.sha256)) {
        prevHashes.set(entry.path, entry.sha256.toLowerCase());
      }
    }
  }

  const bundledFiles = collectSkillFiles(bundledSkill);
  // Pre-validate every destination path before mutating anything on disk so a
  // symlink or invalid path never leaves a partially updated Skill directory.
  const planned = bundledFiles.map(entry => ({
    entry,
    src: join(bundledSkill, ...entry.path.split('/')),
    dest: assertSafeTarget(targetSkill, entry.path)
  }));

  mkdirSync(targetSkill, { recursive: true });
  const managedFiles = [];
  const preservedSkillFiles = [];

  for (const { entry, src, dest } of planned) {
    const destStat = safeLstat(dest);
    if (destStat) {
      if (destStat.isFile()) {
        const currentHash = hashFile(dest).toLowerCase();
        const recordedHash = prevHashes ? prevHashes.get(entry.path) : null;
        if (!recordedHash || currentHash !== recordedHash) {
          preservedSkillFiles.push(entry.path);
          continue;
        }
      } else {
        preservedSkillFiles.push(entry.path);
        continue;
      }
    }
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    managedFiles.push({ path: entry.path, sha256: entry.sha256 });
  }

  writeFileSync(
    markerFile,
    JSON.stringify({ owner: 'agy-band', version, files: managedFiles }, null, 2) + '\n',
    'utf8'
  );
  return { installedSkill: targetSkill, skippedExistingSkill: false, preservedSkillFiles };
}

const [major, minor] = process.versions.node.split('.').map(Number);
try {
  if (major < 22 || (major === 22 && minor < 13)) throw Error('需要 Node.js 22.13 或更高版本');
  const args = process.argv.slice(2);
  const home = parseHomeArg(args);
  const resolvedHome = resolve(home || homedir());
  const wantLauncher = process.platform === 'darwin' && args.includes('--launcher');
  if (wantLauncher) {
    const appPath = macLauncherPath(home);
    if (safeLstat(appPath) && !isOwnedMacLauncher(appPath)) {
      throw new Error('目标路径已存在同名非 AGY-Band 应用，已保留原文件');
    }
  }
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const result = await installPlugin({
    source: repoRoot,
    home
  });
  const bundledSkill = join(repoRoot, 'skills', 'find-codex');
  let skillResult = { installedSkill: null, skippedExistingSkill: false, preservedSkillFiles: [] };
  let skillSyncWarning = null;
  if (safeLstat(bundledSkill)?.isDirectory()) {
    try {
      skillResult = syncManagedSkill(bundledSkill, resolvedHome, result.version);
    } catch (err) {
      skillSyncWarning = err?.message || String(err);
    }
  }
  let macLauncher = null;
  let macLauncherError = null;
  if (wantLauncher) {
    try {
      macLauncher = createMacLauncher(home);
    } catch (err) {
      macLauncherError = err?.message || String(err);
    }
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify({
      ...result,
      ...(skillResult.installedSkill ? { installedSkill: skillResult.installedSkill } : {}),
      ...(skillResult.skippedExistingSkill ? { skippedExistingSkill: true } : {}),
      ...(skillResult.preservedSkillFiles.length ? { preservedSkillFiles: skillResult.preservedSkillFiles } : {}),
      ...(skillSyncWarning ? { skillSyncWarning } : {}),
      ...(macLauncher ? { macLauncher } : {}),
      ...(macLauncherError ? { macLauncherError } : {})
    }));
  } else {
    console.log(`已安装 AGY-Band ${result.version}`);
    if (skillResult.installedSkill) console.log(`已同步内置 Skill：${skillResult.installedSkill}`);
    else if (skillResult.skippedExistingSkill) console.log('检测到已有自定义 find-codex Skill，已保留原文件未覆盖。');
    else if (skillSyncWarning) console.warn(`提示：插件已安装成功，但已跳过内置 Skill 同步：${skillSyncWarning}`);
    if (skillResult.preservedSkillFiles.length) {
      console.log(`已保留本地修改过的 Skill 文件：${skillResult.preservedSkillFiles.join(', ')}`);
    }
    console.log('请重新打开 Antigravity，安装过程中没有关闭客户端。');
    if (process.platform === 'darwin') {
      if (macLauncher?.exists) {
        console.log(`已创建 macOS 一次直启图标：${macLauncher.path}`);
      } else if (macLauncherError) {
        console.warn(`提示：插件已安装成功，但可选 macOS 直启图标未能创建：${macLauncherError}`);
      } else {
        console.log('macOS 提示：正常打开 Antigravity 即可（冷启动自动重启一次）；如需零重启直启，可运行 sh ./install.sh --launcher 或在设置弹窗底部一键创建直启图标。');
      }
    }
  }
} catch (error) { console.error('安装失败：' + error.message); process.exitCode = 1; }
