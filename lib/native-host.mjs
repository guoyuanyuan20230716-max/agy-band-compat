import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { devToolsPortFile } from './paths.mjs';
import { getAppDataDir } from './session-parser.mjs';
import { createNativeDeclarationCache } from './native-cache.mjs';
export { declaredNativeNames } from './native-cache.mjs';
import { createSettingsStore, DEFAULT_SETTINGS } from './settings.mjs';
import { usageDashboard } from './analytics.mjs';
import { createExchangeRateStore, createPricingStore, estimateCost } from './pricing.mjs';
import { createQuotaTracker } from './quota.mjs';
import { installationPaths } from './lifecycle.mjs';
import { createMacLauncher, getMacLauncherStatus, removeMacLauncher, revealMacLauncher } from './mac-launcher.mjs';

const isAuxSessionRequest = r => r?.kind === 'compaction' || r?.role === 'compaction' || r?.kind === 'checkpoint' || r?.role === 'checkpoint';

function estimateRequestsCost(requests = [], rates = [], { pricingMode = 'standard' } = {}) {
  let total = 0;
  let hasAny = false;
  for (const r of requests || []) {
    const c = estimateCost(r, rates, { pricingMode });
    if (typeof c === 'number' && Number.isFinite(c)) {
      total += c;
      hasAny = true;
    }
  }
  return hasAny ? total : null;
}

export function pricedSession(parsed, rates, settings) {
  const requests = parsed.requests || [];
  const cost = list => estimateRequestsCost(list, rates, { pricingMode: settings.pricingMode || 'standard' });
  const indexed = requests.filter(r => !isAuxSessionRequest(r) && Number.isInteger(r.stepIndex)).sort((a, b) => a.stepIndex - b.stepIndex);
  let next = 0;
  const turns = (parsed.turns || []).map(turn => {
    while (next < indexed.length && indexed[next].stepIndex < turn.stepIndexStart) next++;
    const start = next;
    while (next < indexed.length && indexed[next].stepIndex <= turn.stepIndexEnd) next++;
    return { ...turn, costUsd: next > start ? cost(indexed.slice(start, next)) : null };
  });
  return { ...parsed, turns, costUsd: cost(requests), settings };
}

const scriptPath = join(dirname(fileURLToPath(import.meta.url)), 'native-ui.js');
const HUB_TITLE_RE = /(?:(?:^| - |\(\d+\) )Antigravity(?:\s*(?:\([^)]+\)|\[[^\]]+\]))?)$/;
const HUB_PATH_RE = /^\/(?:c\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}|customizations|automations)(?:\/|$)/;

const isLoopbackPage = target => {
  try {
    const url = new URL(target.url);
    return target.type === 'page' && ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  } catch { return false; }
};

export const isHubTarget = target => {
  if (!isLoopbackPage(target)) return false;
  try {
    return HUB_TITLE_RE.test(target.title || '') || HUB_PATH_RE.test(new URL(target.url).pathname);
  } catch { return false; }
};

export function connectCdp(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    let sequence = 0;
    const listeners = new Set();
    const timeout = setTimeout(() => { socket.close(); reject(new Error('调试接口连接超时')); }, 4000);
    const close = () => {
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('调试接口已断开')); }
      pending.clear();
    };
    socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('调试接口不可用')); });
    socket.addEventListener('close', close);
    socket.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      const p = pending.get(message.id);
      if (p) {
        clearTimeout(p.timer); pending.delete(message.id);
        if (message.error) p.reject(new Error(message.error.message)); else p.resolve(message.result);
      } else for (const listener of listeners) listener(message);
    });
    socket.addEventListener('open', () => {
      clearTimeout(timeout);
      resolve({
        socket,
        onEvent: listener => listeners.add(listener),
        send(method, params = {}) {
          if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('调试接口已断开'));
          return new Promise((resolve, reject) => {
            const id = ++sequence;
            const timeoutMs = ['Page.captureScreenshot', 'Runtime.evaluate'].includes(method) ? 15000 : 5000;
            const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} 超时`)); }, timeoutMs);
            pending.set(id, { resolve, reject, timer });
            socket.send(JSON.stringify({ id, method, params }));
          });
        }
      });
    });
  });
}

export function findIdentifier(result, keys = ['conversationId', 'conversation_id', 'cascadeId', 'cascade_id']) {
  if (!result || typeof result !== 'object') return null;
  for (const key of keys) if (typeof result[key] === 'string' && result[key]) return result[key];
  for (const value of Object.values(result)) {
    if (value && typeof value === 'object') { const id = findIdentifier(value, keys); if (id) return id; }
  }
  return null;
}

const nativeDeclarations = createNativeDeclarationCache();
const pluginVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

function statStamp(filePath) {
  try {
    const st = statSync(filePath);
    return `${Math.trunc(st.mtimeMs)}:${st.size}`;
  } catch {
    return '0:0';
  }
}

export function conversationStateFilesStamp(conversationId, appDataDir = getAppDataDir()) {
  if (!conversationId || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(conversationId)) return '';
  const brainDir = join(appDataDir, 'brain', conversationId);
  const logsDir = join(brainDir, '.system_generated', 'logs');
  const dbBase = join(appDataDir, 'conversations', `${conversationId}.db`);
  return [
    statStamp(join(logsDir, 'transcript.jsonl')),
    statStamp(dbBase),
    statStamp(`${dbBase}-wal`),
    statStamp(join(logsDir, 'telemetry.jsonl')),
    statStamp(join(brainDir, 'task.md'))
  ].join('|');
}

export function nativeSource(
  origin,
  declaredNames = [],
  { dataDir = join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-band'), settingsObj = createSettingsStore(dataDir).get(), fxRate } = {}
) {
  const dir = dirname(scriptPath);
  const dashboard = readFileSync(join(dir, 'dashboard.mjs'), 'utf8').replaceAll('export function', 'function');
  const cache = readFileSync(join(dir, 'cache.mjs'), 'utf8').replaceAll('export function', 'function');
  const accountHelpers = readFileSync(join(dir, 'account-helpers.mjs'), 'utf8').replaceAll('export function', 'function');
  const bindings = readFileSync(join(dir, 'native-bindings.js'), 'utf8');
  const codex = readFileSync(join(dir, 'native-codex.js'), 'utf8');
  const quotaSource = readFileSync(join(dir, 'desktop-quota.js'), 'utf8');
  const hostChinese = readFileSync(join(dir, 'host-chinese.js'), 'utf8');
  const chineseVendor = join(dir, 'vendor', 'antigravity-chinese');
  const chineseRuntime = readFileSync(join(chineseVendor, 'runtime.js'), 'utf8');
  const chineseDictionary = JSON.parse(readFileSync(join(chineseVendor, 'zh-CN.json'), 'utf8'));
  chineseDictionary.officialPluginDescriptions = JSON.parse(
    readFileSync(join(chineseVendor, 'official-plugin-descriptions.json'), 'utf8')
  );
  const aliases = ['B', 'HC', 'IC', 'JC', 'KC', 'GC', 'Uy', 'XP', 'UP', 'TP', 'VP', 'dq', 'k0', 'Sy', 'kT', 'lT', 'mT', 'nT', 'um', 'HU', 'I', 'tc', 'Wb', 'IJ', 'LN', 'VD', 'Wz', 'YF', 'MUa', 'Gy', 'Shd', 'createProjectMsg'];
  const composerDrop = readFileSync(join(dir, 'native-composer-drop.mjs'), 'utf8').replaceAll('export function', 'function');
  const scripts = [
    composerDrop,
    ...['native-client.js', 'native-ui.js'].map(name => readFileSync(join(dir, name), 'utf8'))
  ].join('\n');
  const resolvedFxRate = typeof fxRate === 'number' && Number.isFinite(fxRate) && fxRate >= 3 && fxRate <= 15
    ? fxRate
    : createExchangeRateStore(dataDir).get().rate;
  return `if(location.origin===${JSON.stringify(origin)} && window===window.top && (globalThis.__agyBand?.version!==${JSON.stringify(pluginVersion)}||globalThis.__agyBand?.status?.healthy===false) && !globalThis.__agyBandBootPending){
globalThis.__agyBandDefaultSettings=${JSON.stringify(DEFAULT_SETTINGS)};
globalThis.__agyBandInitialSettings=${JSON.stringify(settingsObj)};
globalThis.__agyBandFxRate=${JSON.stringify(resolvedFxRate)};
globalThis.__agyBandPlatform=${JSON.stringify(process.platform)};
globalThis.__agyBandLiteComposer=true;
(()=>{${dashboard}
${cache}
${accountHelpers}
globalThis.__agyBandDashboard={modelIdentity,timestampToMs,resolveWeeklyQuotaWindow,dateRange,summarizeRequests,subscriptionIdentity,cacheObservation,distributionModels,summarizeDevices,distributionDevices,annotateCacheAnomalies,isBufferedTailFlush,resolveRequestSpeed,robustPeakTps};
globalThis.__agyBandAccounts={quotaGroupMeta,accountBucketStatus,summarizeAccountQuota,formatRelativeTime,formatResetCountdown,formatCompactCountdown,accountInitials,selectAutoSwitchCandidate};})();
${bindings}
${quotaSource}
${codex}
${hostChinese}
function startChineseRuntime() {
  window.__AGY_I18N_DATA__ = ${JSON.stringify(chineseDictionary)};
  ${chineseRuntime}
  return window.__agyBandDisposeChineseRuntime;
}
const desktopQuota = createDesktopQuotaSource();
globalThis.__agyBandBootPending=true;
(function boot(){if(!document.head||!document.body||!globalThis.ReactDOM?.createRoot){setTimeout(boot,100);return;}try{globalThis.__agyBand?.dispose();const resolved=globalThis.__agyBandResolveBindings(${JSON.stringify(declaredNames)});globalThis.__agyBandBindings=resolved.bindings;globalThis.__agyBandBindingNames=resolved.names;delete globalThis.__agyBandCompatibilityError;(function({${aliases.join(',')}}){
${scripts}
})(resolved.bindings);}catch(error){
  globalThis.__agyBandCompatibilityError=error.message;
  if(error.message?.startsWith('Antigravity compatibility:')){
    globalThis.__agyBand=mountCompatibleCodexButton(${JSON.stringify(pluginVersion)}, {...globalThis.__agyBandDefaultSettings,...globalThis.__agyBandInitialSettings});
  }else{console.error(error);}
}finally{
  const band = globalThis.__agyBand;
  if (band && globalThis.__agyBandInitialSettings?.enabled !== false) {
    const detach = attachPrismWeeklyQuota(desktopQuota);
    const localization = mountHostChinese(window, globalThis.__agyBandInitialSettings?.hostLocalization ??
      globalThis.__agyBandDefaultSettings.hostLocalization, startChineseRuntime);
    globalThis.__agyBandHostChinese = localization;
    const dispose = band.dispose.bind(band);
    band.dispose = () => {
      localization.dispose();
      if (globalThis.__agyBandHostChinese === localization) delete globalThis.__agyBandHostChinese;
      detach();
      dispose();
    };
  }
  delete globalThis.__agyBandBootPending;
}})();
}`;
}

const isTransientTimeoutError = error => {
  const name = error?.name || '';
  const code = error?.code || error?.cause?.code || '';
  return name === 'TimeoutError' || name === 'AbortError' || code === 'ABORT_ERR' || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT';
};

function readCodexRuns(dataDir) {
  const dir = join(dataDir, 'codex-runs');
  if (!existsSync(dir)) return { active: false, runs: [] };
  const runs = [];
  const now = Date.now();
  let entries = [];
  try { entries = readdirSync(dir); } catch { return { active: false, runs: [] }; }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    const file = join(dir, name);
    try {
      const info = JSON.parse(readFileSync(file, 'utf8'));
      const pid = Number(info?.pid);
      if (!Number.isInteger(pid) || pid <= 0) { try { unlinkSync(file); } catch {} continue; }
      const lastBeat = Number(info.updatedAt || info.startedAt) || 0;
      const ttlMs = Math.max(Number(info.ttlMs) || 20000, 10000);
      if (!lastBeat || now - lastBeat > ttlMs) { try { unlinkSync(file); } catch {} continue; }
      let alive = true;
      try { process.kill(pid, 0); } catch (err) { if (err?.code === 'ESRCH') alive = false; }
      if (!alive) { try { unlinkSync(file); } catch {} continue; }
      runs.push({
        run_id: String(info.run_id || name.slice(0, -5)),
        sessionId: String(info.sessionId || ''),
        mode: String(info.mode || ''),
        model: String(info.model || ''),
        effort: String(info.effort || ''),
        startedAt: Number(info.startedAt) || 0
      });
    } catch {
      try { unlinkSync(file); } catch {}
    }
  }
  return { active: runs.length > 0, runs };
}

export function startNativeIntegration({
  parseSessionData,
  portFile,
  dataDir = join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-band'),
  onStatus = console.log,
  onMissingDebugPort,
  onDebugPortReady,
  connect = connectCdp,
  discover = nativeDeclarations,
  fxStore,
  home,
  env = process.env
}) {
  const settings = createSettingsStore(dataDir);
  const resolvedHome = home || installationPaths().home;
  const pricing = createPricingStore(dataDir, { home: resolvedHome, env });
  const fx = fxStore || createExchangeRateStore(dataDir, { home: resolvedHome, env });
  const quota = createQuotaTracker(dataDir);

  const clients = new Map();
  let lastPageTargets = [];
  let stopped = false, polling = false, lastStatus = '', debugPortReached = false;
  let lastFxAttemptAt = 0;
  let stateRevSeq = 0;
  const localStateCache = new Map();
  const activePortFile = devToolsPortFile({ portFile });

  const triggerFxRefresh = ({ force = false, forceCooldown = false } = {}) => {
    const cur = settings.get();
    if (!force && cur.currency !== 'CNY') return;
    if (!force && !fx.isStale()) return;
    const nowMs = Date.now();
    if (!force && !forceCooldown && (nowMs - lastFxAttemptAt) < 10 * 60 * 1000) return;
    lastFxAttemptAt = nowMs;
    const prevRate = fx.get().rate;
    void fx.refresh({ force }).then(next => {
      const rate = next?.rate;
      if (typeof rate === 'number' && Number.isFinite(rate) && rate !== prevRate) {
        const expr = `globalThis.__agyBandSetFxRate?.(${JSON.stringify(rate)})`;
        for (const c of clients.values()) {
          void c.send('Runtime.evaluate', { expression: expr }).catch(() => {});
        }
      }
    }).catch(() => {});
  };

  const status = message => { if (message !== lastStatus) { lastStatus = message; onStatus(message); } };

  const attach = async target => {
    const origin = new URL(target.url).origin;
    const client = await connect(target.webSocketDebuggerUrl);
    const frameTree = await client.send('Page.getFrameTree');
    const mainFrame = frameTree.frameTree.frame.id;
    const contexts = new Set();
    clients.set(target.id, client);
    client.socket.addEventListener('close', () => {
      if (clients.get(target.id) === client) clients.delete(target.id);
    });
    client.onEvent(async event => {
      if (event.method === 'Runtime.executionContextCreated') {
        const context = event.params.context;
        if (context.origin === origin && context.auxData?.isDefault && context.auxData.frameId === mainFrame) contexts.add(context.id);
        return;
      }
      if (event.method === 'Runtime.executionContextDestroyed') { contexts.delete(event.params.executionContextId); return; }
      if (event.method === 'Runtime.executionContextsCleared') { contexts.clear(); return; }
      if (event.method !== 'Runtime.bindingCalled' || event.params.name !== '__agyBandHost') return;
      if (!contexts.has(event.params.executionContextId)) return;
      let request;
      try { if (event.params.payload.length > 524288) return; request = JSON.parse(event.params.payload); } catch { return; }
      if (!Number.isInteger(request.id)) return;
      let reply;
      try {
        if (!settings.get().enabled && !['settings.get', 'settings.set', 'settings.reset'].includes(request.method)) {
          throw new Error('AGY-Band 已关闭');
        }
        if (request.method === 'state') {
          const currentSettings = settings.get();
          const pricingMode = currentSettings.pricingMode || 'standard';
          triggerFxRefresh();
          const fxRate = fx.get().rate;
          const cid = typeof request.conversationId === 'string' ? request.conversationId : '';
          const filesStamp = conversationStateFilesStamp(cid);
          const hasRealFiles = Boolean(filesStamp && filesStamp !== '0:0|0:0|0:0|0:0|0:0');
          const ex = request.execution && typeof request.execution === 'object' ? request.execution : null;
          const execStamp = ex ? JSON.stringify(ex) : '';
          const pricingState = pricing.get();
          const pricingStamp = `${pricingState.checkedAt || ''}:${JSON.stringify(pricingState.rates || [])}`;
          const fingerprint = hasRealFiles
            ? `${filesStamp}#${execStamp}#${pricingMode}#${pricingStamp}#${fxRate}#${JSON.stringify(currentSettings)}`
            : '';
          const cached = hasRealFiles ? localStateCache.get(cid) : null;
          if (cached && cached.fingerprint === fingerprint) {
            reply = request.knownRev === cached.rev
              ? { unchanged: true, conversationId: cid, stateRev: cached.rev }
              : { ...cached.payload, stateRev: cached.rev, fxRate };
          } else {
            const parsed = parseSessionData(cid, { includeSessions: false, strict: true, execution: request.execution });
            const payload = { ...pricedSession(parsed, pricingState.rates, currentSettings), fxRate };
            if (payload.progress?.status === 'running' && Number.isFinite(payload.progress.phaseElapsedMs)) {
              payload.progress = { ...payload.progress, phaseStartedAtMs: Date.now() - payload.progress.phaseElapsedMs };
            }
            const rev = ++stateRevSeq;
            if (hasRealFiles) {
              localStateCache.delete(cid);
              localStateCache.set(cid, { fingerprint, rev, payload });
              if (localStateCache.size > 16) localStateCache.delete(localStateCache.keys().next().value);
            }
            reply = { ...payload, stateRev: rev };
          }
        } else if (request.method === 'settings.get') {
          reply = settings.get();
        } else if (request.method === 'settings.set') {
          reply = settings.set(request.settings);
          if (reply.currency === 'CNY') triggerFxRefresh({ forceCooldown: true });
        } else if (request.method === 'settings.reset') {
          reply = settings.reset();
        } else if (request.method === 'pricing.refresh') {
          reply = await pricing.refresh();
          triggerFxRefresh({ force: true });
        } else if (request.method === 'quota.observe') {
          const currentSettings = settings.get();
          const accountKey = typeof request.accountKey === 'string' ? request.accountKey.trim().toLowerCase() : '';
          const dash = usageDashboard([getAppDataDir()], { maxAgeMs: request.force === true ? 0 : 5000 });
          reply = quota.observe(
            request.groups,
            dash.requests || [],
            pricing.get().rates,
            Date.now(),
            accountKey,
            { knownAccountCount: 1, pricingMode: currentSettings.pricingMode || 'standard' }
          );
        } else if (request.method === 'launcher.macStatus') {
          reply = getMacLauncherStatus();
        } else if (request.method === 'launcher.macCreate') {
          reply = createMacLauncher();
        } else if (request.method === 'launcher.macRemove') {
          reply = removeMacLauncher();
        } else if (request.method === 'launcher.macReveal') {
          reply = revealMacLauncher();
        } else if (request.method === 'codex.status') {
          reply = readCodexRuns(dataDir);
        } else {
          throw new Error('不支持的操作');
        }
      } catch (error) {
        reply = { error: error.message, ...(error?.code ? { errorCode: String(error.code) } : {}) };
      }
      try {
        await client.send('Runtime.evaluate', {
          expression: `globalThis.__agyBandReceive?.(${JSON.stringify(request.id)},${JSON.stringify(reply)})`,
          contextId: event.params.executionContextId
        });
      } catch { /* Navigation invalidates the old context. */ }
    });

    await client.send('Runtime.enable');
    await client.send('Runtime.addBinding', { name: '__agyBandHost' });
    const agent = await client.send('Runtime.evaluate', {
      expression: `({ua:navigator.userAgent||'',isHub:Boolean(/Antigravity\\//.test(navigator.userAgent||'')||globalThis.electronNative||globalThis.createFileRoute)})`,
      returnByValue: true
    });
    const probe = agent.result?.value;
    if (probe && typeof probe === 'object' && probe.isHub === false) {
      client.socket.close();
      clients.delete(target.id);
      return;
    }
    const ua = typeof probe === 'string' ? probe : String(probe?.ua || '');
    const version = ua.match(/Antigravity\/([0-9.]+)/)?.[1] || 'unknown';
    const fallbackFetch = async (_origin, reqHeaders = {}) => {
      const fetchInit = reqHeaders && Object.keys(reqHeaders).length ? `,${JSON.stringify({ headers: reqHeaders })}` : '';
      const fetched = await client.send('Runtime.evaluate', {
        expression: `fetch('/main.js'${fetchInit}).then(async r=>({status:r.status,source:r.ok?await r.text():'',headers:{etag:r.headers.get('etag')||undefined,'last-modified':r.headers.get('last-modified')||undefined}}))`,
        awaitPromise: true,
        returnByValue: true
      });
      if (fetched.exceptionDetails || !fetched.result?.value) throw new Error('页面上下文读取原生界面组件失败');
      return fetched.result.value;
    };
    client.declaredNames = await discover(origin, { version, fallbackFetch });
    const source = nativeSource(origin, client.declaredNames, { dataDir, fxRate: fx.get().rate });
    client.origin = origin;
    client.endpoint = target.webSocketDebuggerUrl;
    await client.send('Page.enable');
    const installed = await client.send('Page.addScriptToEvaluateOnNewDocument', { source });
    client.scriptId = installed.identifier;
    const result = await client.send('Runtime.evaluate', { expression: source });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    status('已接入原生输入框');
  };

  const poll = async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      const port = Number(readFileSync(activePortFile, 'utf8').split('\n')[0]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('调试端口不可用');
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) });
      if (res.ok === false) throw new Error(`调试接口返回异常 (${res.status})`);
      const targets = await res.json();
      if (!Array.isArray(targets)) throw new Error('调试接口返回格式异常');
      debugPortReached = true;
      try { onDebugPortReady?.(); } catch {}
      const hubs = targets.filter(t => isHubTarget(t) || (isLoopbackPage(t) && clients.get(t.id)?.origin === new URL(t.url).origin));
      lastPageTargets = targets.filter(isLoopbackPage).map(t => ({ title: String(t.title || ''), matched: hubs.includes(t) }));
      for (const target of hubs) {
        let client = clients.get(target.id);
        try {
          if (client && (client.origin !== new URL(target.url).origin || client.endpoint !== target.webSocketDebuggerUrl)) {
            client.socket.close(); clients.delete(target.id); client = null;
          }
          if (!client) await attach(target);
          else {
            const result = await client.send('Runtime.evaluate', {
              expression: `location.origin===${JSON.stringify(client.origin)} && (!globalThis.__agyBand||globalThis.__agyBand.status?.healthy===false) && !globalThis.__agyBandBootPending && !globalThis.__agyBandPending && document.readyState!=='loading'`,
              returnByValue: true
            });
            if (result.result?.value === true) {
              const restored = await client.send('Runtime.evaluate', { expression: nativeSource(client.origin, client.declaredNames, { dataDir, fxRate: fx.get().rate }) });
              if (restored.exceptionDetails) throw new Error(restored.exceptionDetails.text);
              status('已恢复原生输入框控件');
            }
          }
        } catch (error) {
          clients.get(target.id)?.socket.close();
          clients.delete(target.id);
          status(error.message);
        }
      }
      const ids = new Set(hubs.map(t => t.id));
      for (const [id, client] of clients) if (!ids.has(id)) { client.socket.close(); clients.delete(id); }
      if (!hubs.length) status('等待 Antigravity 窗口');
    } catch (error) {
      status('等待 Antigravity 本地调试接口');
      if (!debugPortReached && !clients.size && !isTransientTimeoutError(error)) {
        try { onMissingDebugPort?.(); } catch {}
      }
    } finally {
      polling = false;
    }
  };

  const timer = setInterval(poll, 4000);
  const initialPoll = poll();

  const stop = async () => {
    stopped = true;
    clearInterval(timer);
    for (const client of clients.values()) {
      try {
        await client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: client.scriptId });
        await client.send('Runtime.evaluate', { expression: 'globalThis.__agyBand?.dispose()' });
      } catch {}
      client.socket.close();
    }
    clients.clear();
  };

  stop.ready = initialPoll;
  stop.check = poll;
  stop.health = async () => {
    await initialPoll;
    let compatibilityError = '', clientVersion = '', anyHealthy = false;
    const windows = [];
    for (const client of clients.values()) {
      try {
        const result = await client.send('Runtime.evaluate', {
          expression: `({version:globalThis.__agyBand?.version,healthy:globalThis.__agyBand?.status?.healthy,mounted:globalThis.__agyBand?.status?.mounted,conversationId:globalThis.__agyBand?.status?.conversationId||'',compatibilityError:globalThis.__agyBandCompatibilityError||'',clientVersion:navigator.userAgent.match(/Antigravity\\/([0-9.]+)/)?.[1]||''})`,
          returnByValue: true
        });
        const v = result.result?.value;
        if (v?.clientVersion && !clientVersion) clientVersion = String(v.clientVersion);
        const winHealthy = Boolean(v?.version === pluginVersion && v?.healthy);
        if (winHealthy) anyHealthy = true;
        else if (v?.compatibilityError && !compatibilityError) compatibilityError = String(v.compatibilityError);
        windows.push({
          healthy: winHealthy,
          mounted: Number(v?.mounted) || 0,
          conversationId: String(v?.conversationId || '')
        });
      } catch {}
    }
    return { healthy: anyHealthy, compatibilityError: anyHealthy ? '' : compatibilityError, clientVersion, connected: clients.size > 0, windows, pageTargets: lastPageTargets };
  };

  return stop;
}
