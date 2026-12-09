import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAppDataDir, listRecentConversations, resolveConversationId, parseSessionData, exportTranscript } from '../../lib/session-parser.mjs';
import { startNativeIntegration } from '../../lib/native-host.mjs';
import { serveRuntime } from '../../lib/runtime-control.mjs';
import { installationPaths } from '../../lib/lifecycle.mjs';
import { createSettingsStore } from '../../lib/settings.mjs';
import { createExchangeRateStore } from '../../lib/pricing.mjs';
import {
  configureLaunchers,
  createColdStartRelaunchCoordinator,
  maybePromptPostUpdateRelaunch,
  recordDebugPortReady
} from '../../lib/launcher.mjs';

export { getAppDataDir, listRecentConversations, resolveConversationId, parseSessionData, exportTranscript };

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  const norm = p => {
    let resolved = p;
    try { resolved = realpathSync(p); } catch {}
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return norm(fileURLToPath(import.meta.url)) === norm(process.argv[1]);
})();

if (isDirectRun) {
  const paths = installationPaths();
  const settings = createSettingsStore();
  const fxStore = createExchangeRateStore(paths.data, { home: paths.home, env: process.env });
  if (settings.get().currency === 'CNY') void fxStore.refresh().catch(() => {});

  let missingPortPolls = 0;
  let shortcutsHealed = false;
  let everConnectedDebugPort = false;
  const relaunchCoordinator = createColdStartRelaunchCoordinator({
    dataDir: paths.data,
    home: paths.home
  });

  const scheduleHealLaunchers = () => {
    if (shortcutsHealed) return;
    shortcutsHealed = true;
    const t = setTimeout(() => {
      if (relaunchCoordinator.isScheduled()) return;
      try { configureLaunchers({ home: paths.home, dataDir: paths.data }); } catch {}
    }, 0);
    t.unref?.();
  };

  const stop = startNativeIntegration({
    parseSessionData,
    dataDir: paths.data,
    fxStore,
    home: paths.home,
    onDebugPortReady() {
      const wasConnected = everConnectedDebugPort;
      everConnectedDebugPort = true;
      missingPortPolls = 0;
      if (!wasConnected) {
        try { recordDebugPortReady({ dataDir: paths.data }); } catch {}
      }
    },
    onMissingDebugPort() {
      if (everConnectedDebugPort) return;
      missingPortPolls++;
      scheduleHealLaunchers();
      const current = settings.get();
      if (current.enabled !== false && missingPortPolls >= 2) {
        if (process.platform === 'darwin') {
          if (!current.macAutoRelaunch) return;
          const autoRes = relaunchCoordinator.attemptMac({
            enabled: current.enabled !== false,
            macAutoRelaunch: current.macAutoRelaunch !== false
          });
          if (autoRes.relaunched || autoRes.reason === 'already-attempted-session' || autoRes.reason === 'cooldown') return;
        }
        maybePromptPostUpdateRelaunch({
          dataDir: paths.data,
          installDir: paths.installed,
          language: 'zh-CN',
          home: paths.home
        });
      }
    }
  });

  const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
  const close = await serveRuntime({ directory: join(paths.data, 'runtime'), version, stop, health: stop.health });
  for (const event of ['SIGINT', 'SIGTERM']) {
    process.on(event, async () => {
      await stop();
      await close();
      process.exit(0);
    });
  }
}
