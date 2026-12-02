import test from 'node:test';
import assert from 'node:assert/strict';
import { accountsFromEnv, buildReport } from '../lib/monitor.js';
import { applyChange, publicAccounts, revision, manageConnections } from '../lib/connections.js';
import { authorize } from '../lib/auth.js';

const first = { id: 'primary', label: 'Primary', teamId: 'team_primary', token: 'primary-test-token-123456789' };
const second = { id: 'second', label: 'Second account', teamId: 'team_second', token: '', projectSnapshot: { checkedAt: '2026-12-02T00:00:00Z', teams: [{ id: 'team_second', name: 'Second team', projects: [{ id: 'prj_second', name: 'Second project' }] }] } };
const environment = accounts => ({ VERCEL_MONITOR_ACCOUNTS: JSON.stringify(accounts), VERCEL_CONFIG_TOKEN: 'host-only-test-token', MONITOR_HOST_PROJECT_ID: 'prj_host', MONITOR_HOST_TEAM_ID: 'team_host', VERCEL_GIT_COMMIT_SHA: 'a'.repeat(40) });

test('editing a label preserves the hidden token; replacing it clears an imported snapshot', () => {
  const edited = applyChange([first], { op: 'save', id: 'primary', label: 'Renamed', teamId: 'team_primary', token: '' });
  assert.equal(edited[0].token, first.token);
  assert.equal(edited[0].label, 'Renamed');
  assert.ok(!JSON.stringify(publicAccounts(edited)).includes(first.token));
  const linked = applyChange([second], { op: 'save', id: 'second', label: 'Second', teamId: 'team_second', token: 'second-test-token-123456789' });
  assert.equal(linked[0].projectSnapshot, undefined);
});

test('revision survives environment serialization and normalization, including newly added accounts', () => {
  const added = applyChange([first], { op: 'save', label: 'New', teamId: '', token: 'new-account-test-token-123456789' });
  assert.equal(revision(added), revision(accountsFromEnv(environment(added))));
  assert.equal(revision([second]), revision(accountsFromEnv(environment([second]))));
  assert.equal(accountsFromEnv(environment([])).length, 0);
});

test('snapshot projects are clearly separated from a live credential check', async () => {
  const report = await buildReport([second], () => { throw new Error('Snapshot must make no requests'); });
  assert.equal(report.accounts[0].needsToken, true);
  assert.equal(report.accounts[0].teams[0].snapshot, true);
  assert.equal(report.accounts[0].teams[0].projects.length, 1);
  assert.equal(report.accounts[0].teams[0].usage.state, 'unavailable');
});

test('rejects invalid team IDs, empty new tokens, and duplicate token/team connections', () => {
  assert.throws(() => applyChange([], { op: 'save', label: 'New', token: '' }));
  assert.throws(() => applyChange([], { op: 'save', label: 'New', token: 'test-token-123456789012345', teamId: '../unsafe' }));
  assert.throws(() => applyChange([first], { op: 'save', label: 'Duplicate', token: first.token, teamId: first.teamId }));
});

test('list returns account metadata only, even if upstream environment metadata contains secrets', async () => {
  const env = environment([first, second]);
  const result = await manageConnections({ op: 'list' }, env, async () => new Response(JSON.stringify({ envs: [{ key: 'OTHER_SECRET', value: 'DO_NOT_LEAK' }] })));
  const serialized = JSON.stringify(result);
  assert.equal(result.accounts.length, 2);
  assert.equal(result.accounts[0].hasToken, true);
  assert.equal(result.accounts[1].hasToken, false);
  assert.ok(!serialized.includes(first.token));
  assert.ok(!serialized.includes('DO_NOT_LEAK'));
});

test('save updates only the monitoring secret and redeploys the fixed host project at its current commit', async () => {
  const env = environment([first]);
  const requests = [];
  const result = await manageConnections({ op: 'save', id: 'primary', label: 'Renamed', teamId: 'team_primary', token: '', revision: revision([first]) }, env, async (url, options) => {
    requests.push({ url, options });
    if (options.method === 'GET') return new Response('{"envs":[]}');
    if (url.includes('/env?')) return new Response('{"created":{"key":"VERCEL_MONITOR_ACCOUNTS"},"failed":[]}');
    return new Response('{"id":"dpl_new","readyState":"BUILDING"}');
  });
  assert.equal(result.saved, true);
  assert.equal(requests.length, 3);
  const variable = JSON.parse(requests[1].options.body);
  assert.equal(variable.key, 'VERCEL_MONITOR_ACCOUNTS');
  assert.equal(variable.type, 'sensitive');
  assert.deepEqual(variable.target, ['production']);
  const deployment = JSON.parse(requests[2].options.body);
  assert.equal(deployment.project, 'prj_host');
  assert.equal(deployment.gitSource.ref, env.VERCEL_GIT_COMMIT_SHA);
  assert.equal(deployment.gitSource.repoId, 1480215346);
  assert.ok(!JSON.stringify(result).includes(first.token));
});

test('rejects invalid tokens before any environment write and never repeats an upstream token error', async () => {
  const requests = [];
  await assert.rejects(manageConnections({ op: 'save', label: 'Bad', token: 'invalid-test-token-123456789', teamId: 'team_bad', revision: revision([first]) }, environment([first]), async (url, options) => {
    requests.push(options.method);
    if (url.includes('/env?')) return new Response('{"envs":[]}');
    return new Response('{"error":"invalid-test-token-123456789"}', { status: 401 });
  }), error => error.message.includes('401') && !error.message.includes('invalid-test-token'));
  assert.ok(requests.every(method => method !== 'POST'));
});

test('prevents overwriting a newer saved configuration from an old deployment', async () => {
  let calls = 0;
  await assert.rejects(manageConnections({ op: 'remove', id: first.id, revision: revision([first]) }, environment([first]), async () => {
    calls++;
    return new Response(JSON.stringify({ envs: [{ key: 'VERCEL_MONITOR_ACCOUNTS', target: ['production'], comment: `Allowance config ${revision([first, second])}` }] }));
  }), error => error.status === 409 && error.extra.pending);
  assert.equal(calls, 1);
});

test('a deploy failure after saving reports saved status so the UI can retry without re-entering tokens', async () => {
  await assert.rejects(manageConnections({ op: 'remove', id: 'primary', revision: revision([first]) }, environment([first]), async (url, options) => {
    if (options.method === 'GET') return new Response('{"envs":[]}');
    if (url.includes('/env?')) return new Response('{"created":{"key":"VERCEL_MONITOR_ACCOUNTS"},"failed":[]}');
    return new Response('unavailable', { status: 503 });
  }), error => error.extra.saved && error.extra.pending);
});

test('rejects cross-origin account-management requests before processing credentials', () => {
  const res = { setHeader() {}, status(code) { this.code = code; return this; }, json() {} };
  const allowed = authorize({ method: 'POST', headers: { authorization: 'Bearer correct-password-12345', origin: 'https://other.example', host: 'monitor.example' } }, res, { MONITOR_PASSWORD: 'correct-password-12345' });
  assert.equal(allowed, false);
  assert.equal(res.code, 403);
});
