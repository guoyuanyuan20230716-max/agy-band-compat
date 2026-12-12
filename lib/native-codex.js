const CODEX_BUTTON_LABEL = "呼叫 Codex（触发 /find-codex）";
const CODEX_ICON_PATH = "M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5Z";

function triggerFindCodexFromButton(btn) {
  try {
    const card = btn?.closest?.('.surface-composer-card');
    const ce = card?.querySelector?.('[contenteditable="true"]');
    if (!ce) return;
    const existing = String(ce.innerText || ce.textContent || '').trim();
    ce.focus();
    if (!/^\/find-codex\b/i.test(existing)) {
      try {
        const sel = window.getSelection?.();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(ce);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch {}
      try { document.execCommand('insertText', false, '/find-codex '); } catch {}
    }
    requestAnimationFrame(() => {
      setTimeout(() => {
        const current = String(ce.innerText || ce.textContent || '').trim();
        if (!/^\/find-codex\b/i.test(current)) return;
        const sendBtn = card.querySelector('[data-testid="send-button"],button[aria-label="Send message"],button[aria-label="发送消息"],button[aria-label="傳送訊息"]');
        if (sendBtn && !sendBtn.disabled) {
          sendBtn.click();
        } else {
          ce.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        }
      }, 45);
    });
  } catch {}
}

function mountCompatibleCodexButton(version, settings) {
  const controls = new Map();
  const pending = new Map();
  const options = { ...settings };
  const fields = [
    ['composerCodexButton', 'Codex 快捷按钮'],
    ['contextRing', '上下文用量'],
    ['cacheHitStat', '缓存命中率'],
    ['composerQuota5h', '5 小时额度'],
    ['composerQuota7d', '7 天额度']
  ];
  let frame = 0;
  let sequence = 0;
  let disposed = false;
  let refreshing = false;
  let refreshedAt = 0;
  let route = location.pathname;
  let quota = { groups: [], timestamp: 0 };
  const receive = (id, reply) => {
    const finish = pending.get(id);
    if (finish) finish(reply?.error ? null : reply);
  };
  globalThis.__agyBandReceive = receive;

  function request(method, payload = {}) {
    if (typeof globalThis.__agyBandHost !== 'function') return Promise.resolve(null);
    return new Promise(resolve => {
      const id = --sequence;
      const finish = result => {
        clearTimeout(timeout);
        pending.delete(id);
        resolve(result);
      };
      const timeout = setTimeout(() => finish(null), 3000);
      pending.set(id, finish);
      try { globalThis.__agyBandHost(JSON.stringify({ id, method, ...payload })); }
      catch { finish(null); }
    });
  }

  function quotaService(anchor) {
    const fiberKey = Object.keys(anchor).find(key => key.startsWith('__reactFiber$'));
    for (let node = anchor[fiberKey]; node; node = node.return) {
      const service = node.memoizedProps?.value;
      if (node.tag === 10 && typeof service?.retrieveUserQuotaSummary === 'function') return service;
    }
    return null;
  }

  async function refreshMetrics() {
    if (disposed || refreshing || document.hidden || !controls.size || Date.now() - refreshedAt < 5000) return;
    const conversationId = /^\/c\/([\da-f-]{36})(?:\/|$)/i.exec(location.pathname)?.[1];
    const showUsage = conversationId && (options.contextRing || options.cacheHitStat);
    const showQuota = options.composerQuota5h || options.composerQuota7d;
    if (!showUsage && !showQuota) {
      for (const ui of controls.values()) if (ui.metrics.textContent) ui.metrics.textContent = '';
      return;
    }
    refreshing = true;
    refreshedAt = Date.now();
    try {
      const path = location.pathname;
      const state = showUsage ? await request('state', { conversationId }) : null;
      if (showQuota && Date.now() - quota.timestamp > 60000) {
        const groups = await desktopQuota.read();
        let reply;
        if (!groups.length) {
          const service = quotaService(controls.keys().next().value);
          try { reply = await service?.retrieveUserQuotaSummary({}); } catch {}
        }
        quota = { groups: groups.length ? groups : reply?.response?.groups || [], timestamp: Date.now() };
      }
      if (disposed || path !== location.pathname) return;
      for (const [anchor, ui] of controls) {
        const model = anchor.closest('.surface-composer-card')?.querySelector('[data-testid="model-selector-trigger"]');
        const buckets = showQuota ? composerQuotaBuckets(quota.groups, model?.textContent) : null;
        const cw = state?.contextWindow;
        const count = (cw?.cacheReadTokens || 0) + (cw?.inputTokens || 0);
        const showPercent = bucket => Math.round(100 * (options.composerQuotaMode === 'remaining' ? bucket.fraction : 1 - bucket.fraction));
        const text = [
          options.contextRing && Number.isFinite(cw?.usedPercent) && `上下文 ${Math.round(cw.usedPercent)}%`,
          options.cacheHitStat && count > 0 && `缓存 ${Math.round(100 * (cw.cacheReadTokens || 0) / count)}%`,
          options.composerQuota5h && buckets?.fiveH && `5h ${showPercent(buckets.fiveH)}%`,
          options.composerQuota7d && buckets?.weekly && `7d ${showPercent(buckets.weekly)}%`
        ].filter(Boolean).join(' · ');
        if (ui.metrics.textContent !== text) ui.metrics.textContent = text;
      }
    } finally {
      refreshing = false;
    }
  }

  function control(label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.className = 'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-secondary/60 text-secondary-foreground hover:bg-secondary';
    return button;
  }

  function makeControls() {
    const group = document.createElement('span');
    group.dataset.agyBandRoot = 'codex-compat';
    group.className = 'inline-flex shrink-0 items-center gap-1';
    const prefs = control('AGY Band 设置');
    prefs.dataset.testid = 'agy-lite-settings-trigger';
    prefs.textContent = '⚙';
    const panel = document.createElement('div');
    panel.setAttribute('popover', 'auto');
    panel.setAttribute('aria-label', prefs.title);
    panel.dataset.testid = 'agy-lite-settings-panel';
    panel.className = 'rounded-lg border border-border bg-background p-3 text-sm text-foreground shadow-lg';
    panel.style.cssText = 'position:fixed;inset:auto;margin:0;min-width:160px';
    const error = document.createElement('p');
    error.setAttribute('role', 'status');
    const button = control(CODEX_BUTTON_LABEL);
    button.dataset.testid = 'agy-codex-trigger';
    async function save(input, patch) {
      input.disabled = true;
      const saved = await request('settings.set', { settings: patch });
      if (disposed) return;
      if (saved) {
        Object.assign(options, saved);
        refreshedAt = 0;
        globalThis.__agyBandHostChinese?.setMode(options.hostLocalization);
      }
      error.textContent = saved ? '' : '设置未保存，请重试';
      input.disabled = false;
      update();
    }
    for (const [key, label] of fields) {
      const row = document.createElement('label');
      row.className = 'flex cursor-pointer items-center gap-2 py-1';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(options[key]);
      input.addEventListener('change', () => void save(input, { [key]: input.checked }));
      row.append(input, label);
      panel.append(row);
    }
    const languageRow = document.createElement('label');
    languageRow.className = 'flex items-center justify-between gap-2 py-1';
    const language = document.createElement('select');
    language.dataset.testid = 'agy-host-chinese-mode';
    language.className = 'rounded border border-border bg-background px-1 text-foreground';
    for (const [value, label] of HOST_CHINESE_MODES) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      language.append(option);
    }
    language.addEventListener('change', () => void save(language, { hostLocalization: language.value }));
    languageRow.append('界面汉化', language);
    panel.append(languageRow, error);
    prefs.addEventListener('click', () => {
      if (panel.matches(':popover-open')) {
        panel.hidePopover();
        return;
      }
      const bounds = prefs.getBoundingClientRect();
      panel.style.left = `${Math.min(bounds.left, window.innerWidth - 174)}px`;
      panel.style.bottom = `${window.innerHeight - bounds.top + 6}px`;
      panel.showPopover();
    });
    prefs.setAttribute('aria-haspopup', 'dialog');
    panel.setAttribute('role', 'dialog');

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', CODEX_ICON_PATH);
    path.setAttribute('fill', 'currentColor');
    svg.append(path);
    button.append(svg);
    button.addEventListener('click', event => {
      event.stopPropagation();
      triggerFindCodexFromButton(button);
    });
    const metrics = document.createElement('span');
    metrics.className = 'whitespace-nowrap text-xs tabular-nums text-muted-foreground empty:hidden';
    group.append(prefs, panel, button, metrics);
    return { group, panel, button, metrics, language };
  }

  function update() {
    frame = 0;
    if (route !== location.pathname) {
      route = location.pathname;
      refreshedAt = 0;
      for (const ui of controls.values()) ui.metrics.textContent = '';
    }
    const anchors = new Set(Array.from(document.querySelectorAll('.surface-composer-card .agy-composer-footer'),
      footer => footer.querySelector('[data-testid="permissions-selector-trigger"]')
        || footer.querySelector('[data-testid="voice-start-button"],[data-testid="send-button"]')).filter(Boolean));
    for (const [anchor, ui] of controls) {
      if (anchors.has(anchor) && ui.group.parentElement === anchor.parentElement) continue;
      ui.group.remove();
      controls.delete(anchor);
    }
    for (const anchor of anchors) {
      let ui = controls.get(anchor);
      if (!ui) {
        ui = makeControls();
        anchor.before(ui.group);
        controls.set(anchor, ui);
      }
      ui.button.style.display = options.composerCodexButton ? '' : 'none';
      if (!ui.language.disabled) ui.language.value = options.hostLocalization;
      ui.panel.querySelectorAll('input').forEach((input, index) => {
        if (!input.disabled) input.checked = Boolean(options[fields[index][0]]);
      });
    }
    void refreshMetrics();
  }

  const observer = new MutationObserver(() => {
    if (!frame) frame = requestAnimationFrame(update);
  });
  if (settings.enabled) {
    update();
    observer.observe(document.body, { childList: true, subtree: true });
  }
  const timer = settings.enabled ? setInterval(refreshMetrics, 5000) : null;
  return {
    version,
    get status() { return { healthy: true, mounted: controls.size, compatibilityMode: 'codex' }; },
    dispose() {
      disposed = true;
      observer.disconnect();
      clearInterval(timer);
      if (frame) cancelAnimationFrame(frame);
      for (const finish of pending.values()) finish(null);
      if (globalThis.__agyBandReceive === receive) delete globalThis.__agyBandReceive;
      for (const ui of controls.values()) ui.group.remove();
      controls.clear();
      delete globalThis.__agyBand;
    }
  };
}

function composerQuotaBuckets(groups, modelLabel) {
  if (!Array.isArray(groups) || !groups.length) return null;
  const label = String(modelLabel || '');
  const hasArgon = groups.some(g => /argon/i.test(g?.displayName || '') || (g?.buckets || []).some(b => /argon/i.test(b?.bucketId || '')));
  const wantKey = /claude|gpt/i.test(label) ? 'claude' : (hasArgon && /argon/i.test(label)) ? 'argon' : 'gemini';
  const matchGroup = groups.find(g => {
    const text = `${g?.displayName || ''} ${(g?.buckets || []).map(b => b?.bucketId || '').join(' ')}`;
    if (wantKey === 'claude') return /claude|gpt|\b3p\b/i.test(text);
    if (wantKey === 'argon') return /argon/i.test(text);
    return /gemini/i.test(text);
  }) || groups[0];
  if (!matchGroup) return null;
  const readFrac = b => {
    const raw = b?.remaining?.case === 'remainingFraction' ? b.remaining.value : b?.remainingFraction;
    return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : null;
  };
  const buckets = (Array.isArray(matchGroup.buckets) ? matchGroup.buckets : []).filter(b => b && b.disabled !== true).map(b => ({
    window: b?.window === 'weekly' || /weekly/i.test(b?.bucketId || '') ? 'weekly' : '5h',
    fraction: readFrac(b)
  })).filter(b => b.fraction != null);
  if (!buckets.length) return null;
  return {
    fiveH: buckets.find(b => b.window === '5h') || null,
    weekly: buckets.find(b => b.window === 'weekly') || null,
    groupName: matchGroup.displayName || ''
  };
}
