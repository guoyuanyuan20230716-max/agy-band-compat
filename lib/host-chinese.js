const HOST_CHINESE_MODES = [
  ['auto', '跟随系统'], ['on', '简体中文'], ['off', '关闭']
];

function mountHostChinese(win, initialMode, startRuntime) {
  let mode = initialMode;
  let stopRuntime;

  function sync() {
    const systemUsesChinese = /^zh(?:-(?:cn|sg|hans)(?:-|$)|$)/i.test(win.navigator.language);
    const requested = mode === 'on' || (mode === 'auto' && systemUsesChinese);
    const prism = win.__agPrismHostI18n?.getStatus?.();
    const existing = !stopRuntime && (win.__AGY_I18N_INITIALIZED__ || win.__antigravityZhPatchInstalled ||
      win.__antigravity_i18n_runner_active || win.__agyLocalization);
    const prismControlsLanguage = ['active', 'off-enforced', 'off-blocked'].includes(prism?.status);
    if (!requested || prismControlsLanguage || existing) {
      stopRuntime?.();
      stopRuntime = null;
    } else if (!stopRuntime) {
      stopRuntime = startRuntime();
    }
  }

  // On cold start give Prism time to attach first when both plugins are installed.
  const firstCheck = win.setTimeout(sync, 800);
  const timer = win.setInterval(sync, 2000);
  return {
    setMode(value) {
      mode = value;
      sync();
    },
    get active() { return Boolean(stopRuntime); },
    dispose() {
      win.clearTimeout(firstCheck);
      win.clearInterval(timer);
      stopRuntime?.();
      stopRuntime = null;
    }
  };
}
