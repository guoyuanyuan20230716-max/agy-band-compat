import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { uninstallPlugin } from '../lib/lifecycle.mjs';
import { removeMacLauncher } from '../lib/mac-launcher.mjs';

const SKILL_MARKER = '.agy-band-managed.json';
const SHA256_RE = /^[a-f0-9]{64}$/i;
const ALLOWED_SKILL_FILES = new Set(['SKILL.md', 'scripts/run_codex.py']);

function safeLstat(targetPath) {
  try { return lstatSync(targetPath); }
  catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

function parseHomeArg(args) {
  const homeIndex = args.indexOf('--home');
  if (homeIndex < 0) return undefined;
  const raw = args[homeIndex + 1];
  if (!raw || raw.startsWith('--')) throw new Error('--home 需要指定目标目录路径');
  return resolve(raw);
}

function resolveSafeSkillDir(resolvedHome) {
  let cur = resolve(resolvedHome);
  if (safeLstat(cur)?.isSymbolicLink()) return null;
  for (const part of ['.agents', 'skills', 'find-codex']) {
    cur = join(cur, part);
    const st = safeLstat(cur);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
  }
  return cur;
}

function safeManagedFilePath(skillRoot, relPath) {
  if (!relPath || typeof relPath !== 'string' || !ALLOWED_SKILL_FILES.has(relPath)) return null;
  if (relPath.includes('\\') || isAbsolute(relPath)) return null;
  const parts = relPath.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) return null;
  const full = resolve(skillRoot, ...parts);
  const rel = relative(skillRoot, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  let cur = skillRoot;
  for (const part of parts) {
    cur = join(cur, part);
    const st = safeLstat(cur);
    if (!st || st.isSymbolicLink()) return null;
  }
  return safeLstat(full)?.isFile() ? full : null;
}

function removeManagedSkill(home) {
  const skillDir = resolveSafeSkillDir(home || homedir());
  if (!skillDir) return;
  const markerFile = join(skillDir, SKILL_MARKER);
  const markerStat = safeLstat(markerFile);
  if (!markerStat || markerStat.isSymbolicLink() || !markerStat.isFile()) return;
  let manifest;
  try { manifest = JSON.parse(readFileSync(markerFile, 'utf8')); } catch { return; }
  if (manifest?.owner !== 'agy-band' || !Array.isArray(manifest?.files)) return;

  const dirs = new Set([skillDir]);
  for (const entry of manifest.files) {
    if (typeof entry?.sha256 !== 'string' || !SHA256_RE.test(entry.sha256)) continue;
    const full = safeManagedFilePath(skillDir, entry.path);
    if (!full) continue;
    const currentHash = createHash('sha256').update(readFileSync(full)).digest('hex').toLowerCase();
    if (currentHash !== entry.sha256.toLowerCase()) continue;
    unlinkSync(full);
    let d = dirname(full);
    while (d !== skillDir && !relative(skillDir, d).startsWith('..')) {
      dirs.add(d);
      d = dirname(d);
    }
  }
  unlinkSync(markerFile);
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
    const st = safeLstat(d);
    if (st && !st.isSymbolicLink() && st.isDirectory() && readdirSync(d).length === 0) {
      rmdirSync(d);
    }
  }
}

try {
  const args = process.argv.slice(2);
  const home = parseHomeArg(args);
  process.chdir(tmpdir());
  const result = await uninstallPlugin({ home, purge: !args.includes('--keep-settings') });
  if (process.platform === 'darwin') removeMacLauncher(home);
  removeManagedSkill(home);
  if (args.includes('--json')) console.log(JSON.stringify(result));
  else {
    console.log(result.purged ? '已卸载并清理插件数据，原生聊天记录已保留。' : '已卸载，个人设置已保留。');
    if (result.retained.length) console.log(`有 ${result.retained.length} 项无法确认归属的文件未删除。`);
  }
} catch (error) { console.error('卸载失败：' + error.message); process.exitCode = 1; }
