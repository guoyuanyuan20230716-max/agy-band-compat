import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteJson } from './atomic-fs.mjs';

export const PRICING_MODES = Object.freeze(['standard', 'promo']);
export const TOKEN_UNITS = Object.freeze(['compact', 'zh']);
export const CURRENCIES = Object.freeze(['USD', 'CNY']);
export const COMPOSER_QUOTA_MODES = Object.freeze(['used', 'remaining']);
export const COMPOSER_THEMES = Object.freeze(['spectrum', 'mono']);
export const WORKING_BEAM_PALETTES = Object.freeze(['gemini', 'aurora', 'colorful', 'neon', 'accent', 'quota']);

const PASTE_COLLAPSE_MIN_THRESHOLD = 200;
const PASTE_COLLAPSE_MAX_THRESHOLD = 100000;

function clampPasteCollapseThreshold(value) {
  return Math.min(PASTE_COLLAPSE_MAX_THRESHOLD, Math.max(PASTE_COLLAPSE_MIN_THRESHOLD, Math.round(value)));
}

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  macAutoRelaunch: true,
  hostLocalization: 'auto',
  // 1. Composer context, cache, and 5h/7d quota rings
  contextRing: false,
  cacheHitStat: false,
  composerQuota5h: false,
  composerQuota7d: false,
  composerQuotaMode: 'used',
  composerTheme: 'spectrum',
  composerCodexButton: true,
  speedStats: false,
  pricingMode: 'standard',
  tokenUnit: 'compact',
  currency: 'USD',
  contextLimit: 0,
  // 2. Composer input efficiency (always on by default)
  pasteCollapse: true,
  pasteCollapseThreshold: 2000,
  // 3. Composer working border beam
  composerWorkingBeam: false,
  composerWorkingBeamPalette: 'gemini',
  composerWorkingBeamSpeed: 100
});

function validSetting(key, value) {
  if (key === 'hostLocalization') return ['auto', 'on', 'off'].includes(value);
  if (key === 'pasteCollapseThreshold') return typeof value === 'number' && Number.isFinite(value);
  if (key === 'pricingMode') return PRICING_MODES.includes(value);
  if (key === 'tokenUnit') return TOKEN_UNITS.includes(value);
  if (key === 'currency') return CURRENCIES.includes(value);
  if (key === 'composerQuotaMode') return COMPOSER_QUOTA_MODES.includes(value);
  if (key === 'composerTheme') return COMPOSER_THEMES.includes(value);
  if (key === 'composerWorkingBeamPalette') return WORKING_BEAM_PALETTES.includes(value);
  if (key === 'composerWorkingBeamSpeed') return Number.isInteger(value) && value >= 25 && value <= 200;
  if (key === 'contextLimit') return [0, 256000, 500000, 1000000].includes(value);
  return typeof value === 'boolean';
}

function coerceSetting(key, value) {
  if (key === 'pasteCollapseThreshold') return clampPasteCollapseThreshold(value);
  return value;
}

export function normalizeSettings(value = {}) {
  return Object.fromEntries(
    Object.entries(DEFAULT_SETTINGS).map(([key, fallback]) => [
      key,
      validSetting(key, value[key]) ? coerceSetting(key, value[key]) : fallback
    ])
  );
}

export function createSettingsStore(directory = join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-band')) {
  const path = join(directory, 'settings.json');
  return {
    get() {
      try {
        return normalizeSettings(existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {});
      } catch {
        return { ...DEFAULT_SETTINGS };
      }
    },
    set(patch) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('设置格式无效');
      for (const [key, value] of Object.entries(patch)) {
        if (!Object.hasOwn(DEFAULT_SETTINGS, key) || !validSetting(key, value)) throw new Error('设置选项无效');
      }
      const value = normalizeSettings({ ...this.get(), ...patch });
      atomicWriteJson(path, value);
      return value;
    },
    reset() {
      return this.set({ ...DEFAULT_SETTINGS });
    }
  };
}
