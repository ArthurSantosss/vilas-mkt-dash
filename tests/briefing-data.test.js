import test from 'node:test';
import assert from 'node:assert/strict';
import { collectBriefingData } from '../api/_briefing-data.js';
const now = new Date('2026-10-12T10:00:00Z');
function memoryStore() {
  const values = new Map();
  return { values, async get(k) { return values.get(k) ?? null; }, async set(k, v) { values.set(k, v); }, async agencies() { return {}; } };
}
test('coleta respeita contas desativadas e não transforma falha de insights em zero', async () => {
  const store = memoryStore(); await store.set('disabled_ad_accounts', ['act_2']);
  const paths = [];
  const fetchImpl = async input => {
    const url = new URL(input); paths.push(url.pathname);
    if (url.pathname.endsWith('/me/adaccounts')) return { ok: true, json: async () => ({ data: [{ id: 'act_1', name: 'A', account_status: 1 }, { id: 'act_2', name: 'B' }] }) };
    return { ok: false, status: 503, json: async () => ({ error: { message: 'Unavailable' } }) };
  };
  const snapshot = await collectBriefingData({ store, now, env: { META_ACCESS_TOKEN: 'fixture' }, fetchImpl, metaConnections: [], googleConnections: [] });
  assert.equal(snapshot.accounts.length, 1); assert.equal(snapshot.accounts[0].insightsComplete, false); assert.equal(snapshot.issues.length, 1);
  assert.ok(!paths.some(p => p.includes('act_2/insights')));
});
test('Google preserva frações e solicita janela completa sem dias de hoje', async () => {
  const store = memoryStore();
  const googleConnections = [{ id: 'profile', accounts: [{ accountId: '1234567890', name: 'G', currency: 'USD', timeZone: 'America/Bahia' }] }];
  const snapshot = await collectBriefingData({ store, now, env: {}, metaConnections: [], googleConnections, googleRead: async () => ({ results: [{ segments: { date: '2026-10-09' }, metrics: { costMicros: '15000000', conversions: '2.5' } }] }) });
  const account = snapshot.accounts[0];
  assert.equal(account.coverage.since, '2026-09-26'); assert.equal(account.coverage.until, '2026-10-11'); assert.equal(account.dailyMetrics[0].results, 2.5); assert.equal(account.dailyMetrics[0].spend, 15);
});
