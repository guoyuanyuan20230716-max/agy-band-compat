import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../lib/desktop-quota.js', import.meta.url), 'utf8');

test('fills only missing Prism weekly windows for the same native quota pool', () => {
  const { addPrismWeeklyQuota } = runInNewContext(source + '\n({ addPrismWeeklyQuota })');
  const fiveHours = { available: true, remaining: 0.96 };
  const existingWeekly = { available: true, remaining: 0.4 };
  const missingWeekly = { available: false };
  const groups = [
    { id: 'gemini', windows: { '5h': fiveHours, weekly: missingWeekly } },
    { id: 'claude', windows: { weekly: existingWeekly } },
    { id: 'gemini-argon', windows: { weekly: missingWeekly } },
    { id: 'orchestrator-neon', windows: { weekly: missingWeekly } }
  ];
  const result = addPrismWeeklyQuota({ groups }, [{ buckets: [
    { bucketId: 'gemini-weekly', window: 'weekly', remaining: { case: 'remainingFraction', value: 0 },
      resetTime: { seconds: 4102444800n } },
    { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.9 },
    { bucketId: 'gemini-argon-weekly', window: 'weekly', remainingFraction: 0.7, disabled: true },
    { bucketId: 'orchestrator-neon-weekly', window: 'weekly', remainingFraction: 0.7,
      resetTime: '2000-01-01T00:00:00Z' }
  ] }]);
  assert.equal(result.groups[0].windows.weekly.available, true);
  assert.equal(result.groups[0].windows.weekly.remaining, 0);
  assert.equal(result.groups[0].windows.weekly.resetAt, '2100-01-01T00:00:00.000Z');
  assert.equal(result.groups[0].windows['5h'], fiveHours);
  assert.equal(result.groups[1].windows.weekly, existingWeekly);
  assert.equal(result.groups[2].windows.weekly, missingWeekly);
  assert.equal(result.groups[3].windows.weekly, missingWeekly);
  assert.equal(groups[0].windows.weekly, missingWeekly);
});

test('refreshes an older native query once for concurrent callers, without forcing refresh', async () => {
  const fallback = [{ buckets: [] }];
  const fresh = [{ buckets: [{ bucketId: 'gemini-weekly' }] }];
  let calls = 0;
  const query = {
    fulfilledTimeStamp: Date.now() - 180000,
    data: { groups: fallback },
    originalArgs: { retrieveUserQuotaSummary: async force => {
      assert.equal(force, false);
      calls++;
      return { response: { groups: fresh } };
    } }
  };
  const store = { getState: () => ({ modelQuotaApi: { queries: { all: query } } }) };
  const anchor = { __reactFiber$test: { memoizedProps: { value: { store } } } };
  const { createDesktopQuotaSource } = runInNewContext(source + '\n({ createDesktopQuotaSource })', {
    document: { hidden: false, querySelectorAll: () => [anchor] }, setTimeout, clearTimeout
  });
  const quota = createDesktopQuotaSource();
  assert.equal(quota.current(), fallback);
  const results = await Promise.all([quota.read(), quota.read()]);
  assert.equal(results[0], fresh);
  assert.equal(results[1], fresh);
  assert.equal(calls, 1);
});
