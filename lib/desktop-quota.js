// Read the quota query used by Antigravity's own Models settings.
function desktopQuotaQuery() {
  const anchors = document.querySelectorAll(
    '[data-testid="permissions-selector-trigger"],[data-testid="model-selector-trigger"],[data-testid="settings-button"]'
  );
  for (const anchor of anchors) {
    const key = Object.keys(anchor).find(name => name.startsWith('__reactFiber$'));
    for (let node = anchor[key]; node; node = node.return) {
      const value = node.memoizedProps?.value;
      const store = value?.store || value;
      if (typeof store?.getState !== 'function') continue;
      const query = store.getState()?.modelQuotaApi?.queries?.all;
      if (query) return query;
    }
  }
  return null;
}

function createDesktopQuotaSource() {
  const refreshInterval = 120000;
  let client;
  let snapshot;
  let attemptedAt = 0;
  let pending;

  function current() {
    const query = desktopQuotaQuery();
    const args = query?.originalArgs;
    if (args?.retrieveUserQuotaSummary !== client) {
      client = args?.retrieveUserQuotaSummary;
      snapshot = null;
      pending = null;
      attemptedAt = 0;
    }
    if (Array.isArray(query?.data?.groups) && !query.data.readFailed &&
        query.fulfilledTimeStamp >= (snapshot?.at || 0)) {
      snapshot = { at: query.fulfilledTimeStamp, groups: query.data.groups };
    }
    return snapshot?.groups || [];
  }

  async function read() {
    const fallback = current();
    if (typeof client !== 'function' || document.hidden || Date.now() - (snapshot?.at || 0) < refreshInterval) {
      return fallback;
    }
    if (pending) return pending;
    if (Date.now() - attemptedAt < refreshInterval) return fallback;
    attemptedAt = Date.now();
    const fetchQuota = client;
    const result = new Promise(resolve => {
      const timer = setTimeout(() => resolve(null), 4000);
      Promise.resolve().then(() => fetchQuota(false)).then(resolve, () => resolve(null))
        .finally(() => clearTimeout(timer));
    });
    const work = result.then(reply => {
      if (client !== fetchQuota) return current();
      const groups = reply?.response?.groups;
      if (Array.isArray(groups)) snapshot = { at: Date.now(), groups };
      return current();
    }).finally(() => {
      if (pending === work) pending = null;
    });
    pending = work;
    return work;
  }

  return { current, read };
}

function prismWeeklyWindows(groups, now = Date.now()) {
  const windows = new Map();
  const ids = {
    'gemini-weekly': 'gemini',
    '3p-weekly': 'claude',
    'gemini-argon-weekly': 'gemini-argon',
    'orchestrator-neon-weekly': 'orchestrator-neon'
  };
  for (const group of groups) {
    for (const bucket of group.buckets || []) {
      const id = ids[bucket.bucketId];
      const remaining = bucket.remaining?.case === 'remainingFraction' ?
        bucket.remaining.value : bucket.remainingFraction;
      if (bucket.window !== 'weekly' || !id || bucket.disabled || !Number.isFinite(remaining) || remaining < 0 || remaining > 1) continue;
      const reset = bucket.resetTime;
      const resetMs = typeof reset === 'string' ? Date.parse(reset) :
        reset?.seconds == null ? NaN : Number(reset.seconds) * 1000;
      if (Number.isFinite(resetMs) && resetMs <= now) continue;
      windows.set(id, {
        available: true, id: bucket.bucketId, remaining,
        resetAt: Number.isFinite(resetMs) ? new Date(resetMs).toISOString() : null
      });
    }
  }
  return windows;
}

const suppliedPrismWindows = new WeakSet();

function addPrismWeeklyQuota(snapshot, nativeGroups) {
  if (!Array.isArray(snapshot?.groups)) return snapshot;
  const weekly = prismWeeklyWindows(nativeGroups);
  let changed = false;
  const groups = snapshot.groups.map(group => {
    const window = weekly.get(group.id);
    const displayed = group.windows?.weekly;
    if (displayed?.available && Number.isFinite(displayed.remaining)) {
      if (!suppliedPrismWindows.has(displayed)) return group;
      if (window?.remaining === displayed.remaining && window.resetAt === displayed.resetAt) return group;
    }
    if (!window && !suppliedPrismWindows.has(displayed)) return group;
    if (window) suppliedPrismWindows.add(window);
    changed = true;
    return { ...group, windows: { ...group.windows, weekly: window || { available: false } } };
  });
  return changed ? { ...snapshot, groups } : snapshot;
}

function attachPrismWeeklyQuota(source) {
  const attached = new Map();
  let prismCache;
  let restoreCache;

  function syncCache() {
    const cache = window.__agPrismMetricsBridge?.__prismOwned && window.__agPrismMetricsLast;
    if (cache === prismCache) return;
    restoreCache?.();
    prismCache = cache;
    restoreCache = null;
    if (!(cache instanceof Map) || !Object.isExtensible(cache) || Object.hasOwn(cache, 'set')) return;
    // Prism's own refresh loop renders the same snapshot it places in this cache.
    const set = function (key, entry) {
      const snapshot = entry?.snap;
      if (Object.getOwnPropertyDescriptor(snapshot || {}, 'groups')?.writable) {
        const augmented = addPrismWeeklyQuota(snapshot, source.current());
        if (augmented !== snapshot) snapshot.groups = augmented.groups;
      }
      return Map.prototype.set.call(this, key, entry);
    };
    Object.defineProperty(cache, 'set', { value: set, configurable: true, writable: true });
    restoreCache = () => { if (cache.set === set) delete cache.set; };
  }

  function sync() {
    syncCache();
    const owners = new Set([
      window.agPulseHost?.__prismFallback && window.agPulseHost,
      window.__agPrismMetricsBridge?.__prismOwned && window.__agPrismMetricsBridge
    ].filter(Boolean));
    for (const [owner, restore] of attached) {
      if (!owners.has(owner)) {
        restore();
        attached.delete(owner);
      }
    }
    for (const owner of owners) {
      if (attached.has(owner) || typeof owner.getMetrics !== 'function' ||
          !Object.getOwnPropertyDescriptor(owner, 'getMetrics')?.writable) continue;
      const getMetrics = owner.getMetrics;
      const getLatestSnapshot = typeof owner.getLatestSnapshot === 'function' ? owner.getLatestSnapshot : null;
      const wrapLatest = getLatestSnapshot && Object.getOwnPropertyDescriptor(owner, 'getLatestSnapshot')?.writable;
      const current = function (...args) {
        return addPrismWeeklyQuota(getLatestSnapshot?.apply(this, args), source.current());
      };
      const metrics = async function (...args) {
        const result = await getMetrics.apply(this, args);
        const snapshot = result?.unchanged ? getLatestSnapshot?.call(this) : result;
        if (!snapshot?.groups?.some(group => !group.windows?.weekly?.available ||
            suppliedPrismWindows.has(group.windows.weekly))) return result;
        const augmented = addPrismWeeklyQuota(snapshot, await source.read());
        return augmented === snapshot ? result : augmented;
      };
      owner.getMetrics = metrics;
      if (wrapLatest) owner.getLatestSnapshot = current;
      attached.set(owner, () => {
        if (owner.getMetrics === metrics) owner.getMetrics = getMetrics;
        if (owner.getLatestSnapshot === current) owner.getLatestSnapshot = getLatestSnapshot;
      });
    }
  }
  sync();
  const interval = setInterval(sync, 4000);
  return () => {
    clearInterval(interval);
    restoreCache?.();
    for (const restore of attached.values()) restore();
  };
}
