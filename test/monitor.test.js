import test from 'node:test';
import assert from 'node:assert/strict';
import { accountsFromEnv, parseCharges, summarize, buildReport } from '../lib/monitor.js';
import handler from '../api/usage.js';

test('parses JSONL and aggregates numeric usage across projects without treating null as zero', () => {
  const rows = [
    { ChargeCategory: 'Usage', SkuId: 'requests', ServiceName: 'CDN Requests', ConsumedUnit: 'Requests', ConsumedQuantity: '20', Tags: { ProjectId: 'prj_a', ProjectName: 'Alpha' } },
    { ChargeCategory: 'Usage', SkuId: 'requests', ServiceName: 'CDN Requests', ConsumedUnit: 'Requests', ConsumedQuantity: 30, Tags: { ProjectId: 'prj_b', ProjectName: 'Beta' } },
    { ChargeCategory: 'Purchase', ConsumedQuantity: null, ConsumedUnit: null },
    { ChargeCategory: 'Usage', ConsumedQuantity: null, ConsumedUnit: 'Requests' },
    { ChargeCategory: 'Usage', ConsumedQuantity: 'bad', ConsumedUnit: 'Requests' }
  ];
  const parsed = parseCharges(rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const summary = summarize(parsed);
  assert.equal(summary.services[0].quantity, 50);
  assert.equal(summary.projectUsage.length, 2);
  assert.equal(summary.skipped, 3);
  assert.deepEqual(parseCharges(JSON.stringify(rows)), rows);
  assert.deepEqual(parseCharges('  '), []);
});

test('keeps incompatible units separate', () => {
  const rows = ['Bytes', 'GB'].map(unit => ({ ChargeCategory: 'Usage', SkuId: 'transfer', ConsumedQuantity: 10, ConsumedUnit: unit }));
  assert.equal(summarize(rows).services.length, 2);
});

test('404 is unknown usage even when project discovery succeeds; credentials are never returned', async () => {
  const urls = [];
  const fetcher = async (url, options) => {
    urls.push(url);
    assert.equal(options.headers.Authorization, 'Bearer secret-test-token');
    if (url.includes('/projects')) return new Response(JSON.stringify({ projects: [{ id: 'prj_a', name: 'Alpha' }] }));
    return new Response(JSON.stringify({ error: { code: 'costs_not_found', message: 'secret-test-token' } }), { status: 404 });
  };
  const report = await buildReport([{ label: 'Primary', token: 'secret-test-token', teamId: 'team_abc' }], fetcher, new Date('2026-12-02T10:00:00Z'));
  assert.equal(urls.length, 2);
  assert.ok(urls.every(url => url.startsWith('https://api.vercel.com/')));
  const team = report.accounts[0].teams[0];
  assert.equal(team.projects.length, 1);
  assert.equal(team.usage.state, 'unavailable');
  assert.equal(team.usage.status, 404);
  assert.deepEqual(team.usage.services, []);
  assert.match(team.usage.message, /unknown, not zero/);
  assert.ok(!JSON.stringify(report).includes('secret-test-token'));
});

test('successful billing rows are returned as quantities, not claimed quota percentages', async () => {
  const fetcher = async url => {
    if (url.includes('/teams')) return new Response(JSON.stringify({ teams: [{ id: 'team_abc', name: 'Example', slug: 'example' }] }));
    if (url.includes('/projects')) return new Response(JSON.stringify({ projects: [] }));
    return new Response(JSON.stringify({ ChargeCategory: 'Usage', ServiceName: 'Function Invocations', SkuId: 'fn', ConsumedQuantity: '5000', ConsumedUnit: 'Invocations' }) + '\n');
  };
  const report = await buildReport([{ label: 'Example', token: 'secret' }], fetcher);
  const usage = report.accounts[0].teams[0].usage;
  assert.equal(usage.state, 'returned');
  assert.equal(usage.services[0].quantity, 5000);
  assert.equal(usage.percent, undefined);
});

test('invalid successful responses and empty billing do not claim zero', async () => {
  for (const billing of ['', '{"bad-json"']) {
    const report = await buildReport([{ label: 'Example', token: 'secret', teamId: 'team_abc' }], async url => new Response(url.includes('/projects') ? '{"projects":[]}' : billing));
    assert.notEqual(report.accounts[0].teams[0].usage.state, 'returned');
  }
});

test('supports multiple accounts without exposing tokens', () => {
  assert.equal(accountsFromEnv({}).length, 0);
  assert.equal(accountsFromEnv({ VERCEL_MONITOR_TOKEN: ' first ', VERCEL_MONITOR_TEAM_ID: 'team_a' })[0].token, 'first');
  assert.equal(accountsFromEnv({ VERCEL_MONITOR_ACCOUNTS: JSON.stringify([{ label: 'One', token: 'one' }, { label: 'Two', token: 'two' }]) }).length, 2);
  assert.throws(() => accountsFromEnv({ VERCEL_MONITOR_ACCOUNTS: '{}' }));
  assert.throws(() => accountsFromEnv({ VERCEL_MONITOR_TOKEN: 'secret', VERCEL_MONITOR_TEAM_ID: '../invalid' }));
});

test('API fails closed before contacting Vercel when password is missing or wrong', async () => {
  const previous = process.env.MONITOR_PASSWORD;
  function response() { return { headers: {}, setHeader(key, value) { this.headers[key] = value; }, status(status) { this.code = status; return this; }, json(body) { this.body = body; return this; } }; }
  try {
    delete process.env.MONITOR_PASSWORD;
    let res = response(); await handler({ method: 'POST', headers: {} }, res);
    assert.equal(res.code, 503);
    process.env.MONITOR_PASSWORD = 'a-unique-long-password';
    res = response(); await handler({ method: 'POST', headers: { authorization: 'Bearer incorrect' } }, res);
    assert.equal(res.code, 401);
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
    res = response(); await handler({ method: 'GET', headers: {} }, res); assert.equal(res.code, 405);
  } finally { if (previous === undefined) delete process.env.MONITOR_PASSWORD; else process.env.MONITOR_PASSWORD = previous; }
});
