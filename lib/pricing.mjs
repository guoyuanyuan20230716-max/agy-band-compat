import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson } from './atomic-fs.mjs';
const SOURCE = 'https://aistudio.google.com/docs/pricing';
const verifiedAt = '2026-11-19';
// Official Standard API prices, USD per million tokens. Output includes thinking.
const baseline = [
  { model: 'gemini-4-carbon', input:2, cache:.1, output:10, until:'2026-12-01', next:{input:4,cache:.2,output:20} },
  { model: 'gemini-4-argon', input:2, cache:.1, output:10, until:'2026-12-01', next:{input:4,cache:.2,output:20} },
  { model: 'gemini-4-neon', input:3, cache:.15, output:15 },
  { model: 'gemini-4-hydrogen', input:1.5, cache:.075, output:7.5 }
].map(r=>({...r,source:SOURCE,verifiedAt}));
const PARTNER_SOURCE='https://cloud.google.com/model-garden/partner-models/pricing';
const partnerBaseline=[{model:'claude-opus-5-5',input:4,output:20,cache:.2,cacheWrite:5,cacheWriteTtl:'5m'},{model:'claude-sonnet-5-5',input:2,output:10,cache:.1,cacheWrite:2.5,cacheWriteTtl:'5m'}].map(r=>({...r,source:PARTNER_SOURCE,verifiedAt}));
export function modelKey(label) { return String(label||'').toLowerCase().replace(/\([^)]*\)/g,'').trim().replace(/\s+/g,'-').replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/,'$1-$2'); }
function pricingKey(request) {
  const raw = String(request?.model || '').trim();
  if (/orchestrator/i.test(raw)) {
    if (request?.role === 'execution' && /^orchestrator\b/i.test(raw)) return 'gemini-4-hydrogen';
    const claude = raw.match(/claude[\s-]*(opus|sonnet|haiku)[\s-]*(\d+)[.-](\d+)/i);
    if (claude) return `claude-${claude[1].toLowerCase()}-${claude[2]}-${claude[3]}`;
    const gFlash = raw.match(/gemini[\s-]*(\d+(?:\.\d+)?)[\s-]*flash/i);
    if (gFlash) return `gemini-${gFlash[1]}-flash`;
    if (/hydrogen/i.test(raw)) return 'gemini-4-hydrogen';
    if (/neon/i.test(raw)) return 'gemini-4-neon';
    if (/argon/i.test(raw)) return 'gemini-4-argon';
    if (/carbon/i.test(raw)) return 'gemini-4-carbon';
    if (request?.role === 'execution') return 'gemini-4-hydrogen';
    return 'gemini-4-carbon';
  }
  return modelKey(raw);
}
export function resolveRate(rate, { pricingMode = 'promo', date } = {}) {
  if (!rate) return null;
  const day = date || new Date().toISOString().slice(0, 10);
  const hasScheduled = Boolean(rate.until && rate.next);
  const standard = hasScheduled ? rate.next : rate;
  const promoActive = Boolean(hasScheduled && day < rate.until);
  const active = pricingMode === 'standard' ? standard : (hasScheduled && day >= rate.until ? rate.next : rate);
  return { active, standard, promo: hasScheduled ? rate : null, hasScheduled, promoActive, until: rate.until || null };
}
export function estimateCost(request, rates, options = {}) {
  const key=pricingKey(request);
  const rate=rates.find(r=>key===r.model||key.startsWith(r.model+'-'));
  if (!rate) return null;
  const date=request.timestampMs ? new Date(request.timestampMs).toISOString().slice(0,10) : new Date().toISOString().slice(0,10);
  const pricingMode = options?.pricingMode === 'standard' ? 'standard' : 'promo';
  const resolved = resolveRate(rate, { pricingMode, date });
  const active = resolved?.active;
  if (!active) return null;
  return (request.inputTokens*active.input+request.cacheReadTokens*active.cache+request.outputTokens*active.output)/1e6;
}
export function parseOfficialPricing(markdown, date=new Date().toISOString().slice(0,10)) {
  const rates=[];
  for (const section of markdown.split(/^## /m).slice(1)) {
    const id=section.match(/id="(gemini-[^"]+)"/i)?.[1];
    if (!id || /image|live|tts|embedding|robotics/.test(id)) continue;
    const standard=section.split(/tab title="Standard"/)[1]?.split(/\{% \/tab %\}/)[0];
    if (!standard) continue;
    const price=label=>{const chunk=standard.split(new RegExp(`\\* ${label}[^\\n]*\\n`,'i'))[1]?.split(/\n\s*---/)[0];return chunk?.match(/\$([\d.]+)/g)?.map(s=>Number(s.slice(1)))||[];};
    const input=price('Input price'), output=price('Output price'), cache=price('Context caching price');
    if (!input.length||!output.length||!cache.length) continue;
    const r={model:id,input:input[0],output:output[0],cache:cache[0],source:SOURCE,verifiedAt:date};
    const future=standard.match(/starting ([A-Z][a-z]+ \d{1,2}, \d{4})/i);
    if(future&&input[1]!=null&&output[1]!=null&&cache[1]!=null){r.until=new Date(future[1]+' 00:00:00 UTC').toISOString().slice(0,10);r.next={input:input[1],output:output[1],cache:cache[1]};}
    // Multi-tier and modality prices need a richer usage breakdown. Leave them unpriced.
    if(!r.until&&[input,output,cache].some(values=>values.length>1))continue;
    rates.push(r);
  }
  return rates;
}
export function parsePartnerPricing(html, date=new Date().toISOString().slice(0,10)) {
  if (typeof html !== 'string' || !html) return [];
  const matches=[];
  const re=/>\s*(?:Claude\s+)?(Opus|Sonnet|Haiku)\s+(\d+(?:\.\d+)?)\s*</gi;
  let m;
  while((m=re.exec(html))!==null){
    matches.push({family:m[1].toLowerCase(),version:m[2].replace(/\./g,'-'),index:m.index});
  }
  const seen=new Set(),rates=[];
  for(let i=0;i<matches.length;i++){
    const cur=matches[i],id=`claude-${cur.family}-${cur.version}`;
    if(seen.has(id))continue;
    const end=Math.min(i+1<matches.length?matches[i+1].index:html.length,cur.index+6500);
    const text=html.slice(cur.index,end).replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
    const input=Number(text.match(/\bInput\s*\$([\d.]+)/i)?.[1]);
    const output=Number(text.match(/\bOutput\s*\$([\d.]+)/i)?.[1]);
    const cache=Number(text.match(/\bCache\s+(?:Hit|Read)\s*\$([\d.]+)/i)?.[1]);
    const cacheWrite=Number(text.match(/\b5m\s+Cache\s+Write\s*\$([\d.]+)/i)?.[1]);
    if([input,output,cache].every(Number.isFinite)){
      seen.add(id);
      rates.push({model:id,input,output,cache,...(Number.isFinite(cacheWrite)?{cacheWrite,cacheWriteTtl:'5m'}:{}),source:PARTNER_SOURCE,verifiedAt:date});
    }
  }
  return rates;
}
export function createPricingStore(directory, { home, env, fetcher } = {}) {
  const path=join(directory,'pricing.json');
  const defaults=[...baseline,...partnerBaseline];
  const get=()=>{try{const data=JSON.parse(readFileSync(path,'utf8'));if(Array.isArray(data.rates))return {...data,rates:[...data.rates,...defaults.filter(r=>!data.rates.some(p=>p.model===r.model))]};}catch{}return{rates:defaults,checkedAt:verifiedAt,source:SOURCE,status:'snapshot'};};
  return {get,async refresh(){
    const doFetch=fetcher||globalThis.fetch;
    const [mainRes,partnerRes]=await Promise.allSettled([
      doFetch(SOURCE,{headers:{Accept:'text/markdown'},signal:AbortSignal.timeout(10000),timeoutMs:10000}),
      doFetch(PARTNER_SOURCE,{signal:AbortSignal.timeout(8000),timeoutMs:8000})
    ]);
    if(mainRes.status!=='fulfilled'||!mainRes.value.ok)throw Error(`价格查询失败 (${mainRes.status==='fulfilled'?mainRes.value.status:'network'})`);
    const rates=parseOfficialPricing(await mainRes.value.text());
    if(!rates.length)throw Error('官方价格页面格式已变化');
    let partnerRates=[];
    try{
      if(partnerRes.status==='fulfilled'&&partnerRes.value.ok){
        partnerRates=parsePartnerPricing(await partnerRes.value.text());
      }
    }catch{}
    const merged=[...rates,...(partnerRates.length?partnerRates:get().rates.filter(r=>r.model.startsWith('claude-')))];
    const data={rates:[...merged,...defaults.filter(r=>!merged.some(p=>p.model===r.model))],checkedAt:new Date().toISOString(),source:SOURCE,status:'live'};
    atomicWriteJson(path,data);return data;
  }};
}
export const DEFAULT_CNY_RATE = 6.7;
const FX_SOURCES = Object.freeze([
  'https://open.er-api.com/v6/latest/USD',
  'https://api.frankfurter.app/latest?from=USD&to=CNY'
]);
const FX_TIMEOUT_MS = 5000;
const isValidFxRate = val => typeof val === 'number' && Number.isFinite(val) && val >= 3 && val <= 15;
export function parseExchangeRate(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  if (json.result != null && json.result !== 'success') return null;
  const val = json.rates?.CNY;
  return isValidFxRate(val) ? val : null;
}
export function createExchangeRateStore(directory, { home, env, fetcher, ttlMs = 24 * 60 * 60 * 1000 } = {}) {
  const path = join(directory, 'fx-rate.json');
  let inFlight = null;
  let memoryFallback = null;
  const fallbackResult = () => ({ rate: DEFAULT_CNY_RATE, source: 'fallback', updatedAt: null });
  const get = () => {
    if (existsSync(path)) {
      try {
        const data = JSON.parse(readFileSync(path, 'utf8'));
        if (data && typeof data === 'object' && isValidFxRate(data.usdToCny)) {
          const updatedAt = typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt) && data.updatedAt > 0
            ? data.updatedAt
            : null;
          const source = typeof data.source === 'string' && data.source ? data.source : 'cache';
          return { rate: data.usdToCny, source, updatedAt };
        }
      } catch {}
      return fallbackResult();
    }
    if (memoryFallback && isValidFxRate(memoryFallback.rate)) return { ...memoryFallback };
    return fallbackResult();
  };
  const isFresh = entry => typeof entry?.updatedAt === 'number' && Number.isFinite(entry.updatedAt) && (Date.now() - entry.updatedAt) < ttlMs;
  const isStale = () => !isFresh(get());
  const save = record => {
    try {
      atomicWriteJson(path, record);
      memoryFallback = null;
    } catch {
      memoryFallback = { rate: record.usdToCny, source: record.source, updatedAt: record.updatedAt };
    }
  };
  const refresh = ({ force = false } = {}) => {
    const cached = get();
    if (!force && isFresh(cached)) return Promise.resolve(cached);
    if (inFlight) return inFlight;
    const run = (async () => {
      try {
        const doFetch = fetcher || globalThis.fetch;
        for (const url of FX_SOURCES) {
          try {
            const res = await doFetch(url, {
              headers: { Accept: 'application/json' },
              signal: AbortSignal.timeout(FX_TIMEOUT_MS),
              timeoutMs: FX_TIMEOUT_MS
            });
            if (!res?.ok) continue;
            const json = typeof res.text === 'function'
              ? JSON.parse(await res.text())
              : (typeof res.json === 'function' ? await res.json() : null);
            const rate = parseExchangeRate(json);
            if (rate == null) continue;
            const updatedAt = Date.now();
            save({ usdToCny: rate, updatedAt, source: url });
            return { rate, source: url, updatedAt };
          } catch {}
        }
      } catch {}
      return get();
    })().finally(() => {
      if (inFlight === run) inFlight = null;
    });
    inFlight = run;
    return run;
  };
  return { get, refresh, isStale };
}
