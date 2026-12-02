const API = 'https://api.vercel.com';
const MAX_BYTES = 8 * 1024 * 1024;

export function accountsFromEnv(env) {
  if (env.VERCEL_MONITOR_ACCOUNTS) {
    const accounts = JSON.parse(env.VERCEL_MONITOR_ACCOUNTS);
    if (!Array.isArray(accounts) || accounts.length > 10) throw new Error('CONFIG');
    return accounts.map((a, index) => {
      if (!a || (a.token != null && typeof a.token !== 'string')) throw new Error('CONFIG');
      if (a.teamId && !/^team_[A-Za-z0-9]+$/.test(a.teamId)) throw new Error('CONFIG');
      return { id: String(a.id || `account_${index}`).slice(0, 80), label: String(a.label || `Account ${index + 1}`).slice(0, 80), token: (a.token || '').trim(), teamId: a.teamId || '', ...(a.projectSnapshot ? { projectSnapshot: a.projectSnapshot } : {}) };
    });
  }
  if (!env.VERCEL_MONITOR_TOKEN?.trim()) return [];
  if (env.VERCEL_MONITOR_TEAM_ID && !/^team_[A-Za-z0-9]+$/.test(env.VERCEL_MONITOR_TEAM_ID)) throw new Error('CONFIG');
  return [{ id: 'primary', label: 'Primary', token: env.VERCEL_MONITOR_TOKEN.trim(), teamId: env.VERCEL_MONITOR_TEAM_ID || '' }];
}

async function boundedText(response) {
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body || []) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error('RESPONSE_TOO_LARGE');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function parseCharges(body) {
  const trimmed = body.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    const rows = JSON.parse(trimmed);
    if (!Array.isArray(rows)) throw new Error('INVALID_RESPONSE');
    return rows;
  }
  return trimmed.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}

export function summarize(rows) {
  const services = new Map();
  const projects = new Map();
  let skipped = 0;
  for (const row of rows) {
    // Null is not zero. Purchase rows are not resource consumption.
    if (row.ChargeCategory !== 'Usage' || row.ConsumedQuantity === null || row.ConsumedQuantity === undefined || row.ConsumedQuantity === '' || !row.ConsumedUnit) { skipped++; continue; }
    const quantity = Number(row.ConsumedQuantity);
    if (!Number.isFinite(quantity) || quantity < 0) { skipped++; continue; }
    const name = String(row.ServiceName || row.ChargeDescription || row.SkuId || 'Unnamed service').slice(0, 120);
    const unit = String(row.ConsumedUnit).slice(0, 60);
    const sku = String(row.SkuId || name);
    const key = `${sku}:${unit}`;
    const current = services.get(key) || { name, sku, unit, quantity: 0 };
    current.quantity += quantity;
    services.set(key, current);
    const tags = row.Tags && typeof row.Tags === 'object' ? row.Tags : {};
    const projectId = tags.ProjectId || tags.projectId || tags.project_id;
    if (projectId) {
      const pk = `${projectId}:${key}`;
      const existing = projects.get(pk) || { projectId: String(projectId).slice(0, 100), project: String(tags.ProjectName || tags.projectName || projectId).slice(0, 120), service: name, unit, quantity: 0 };
      existing.quantity += quantity;
      projects.set(pk, existing);
    }
  }
  return { services: [...services.values()], projectUsage: [...projects.values()], rows: rows.length, skipped };
}

const statusMessage = status => ({
  401: 'Token was rejected or has expired.',
  403: 'Token lacks access to this team or endpoint.',
  404: 'Endpoint is not enabled for this team, or no billing costs exist in this range. Usage is unknown, not zero.',
  429: 'Vercel API rate limit reached. Wait before retrying.',
  503: 'Vercel billing data is temporarily unavailable.'
}[status] || 'Vercel did not return usable data.');

async function request(path, token, fetcher) {
  try {
    const response = await fetcher(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, application/x-ndjson' },
      signal: AbortSignal.timeout(12000), redirect: 'error'
    });
    if (!response.ok) return { ok: false, status: response.status, message: statusMessage(response.status) };
    return { ok: true, status: response.status, body: await boundedText(response) };
  } catch { return { ok: false, status: null, message: 'Request timed out, exceeded the response limit, or could not reach Vercel.' }; }
}

async function inspectTeam(account, team, range, fetcher) {
  const teamId = team.id;
  const qs = new URLSearchParams({ teamId });
  const billingQs = new URLSearchParams({ teamId, from: range.from, to: range.to });
  const [projectsResult, billingResult] = await Promise.all([
    request(`/v9/projects?${qs}&limit=100`, account.token, fetcher),
    request(`/v1/billing/charges?${billingQs}`, account.token, fetcher)
  ]);
  let projectList = [], projectsTruncated = false;
  let projectsCheck = { ok: projectsResult.ok, status: projectsResult.status, message: projectsResult.message };
  if (projectsResult.ok) {
    try {
      const parsed = JSON.parse(projectsResult.body);
      if (!Array.isArray(parsed.projects)) throw new Error('INVALID_RESPONSE');
      projectList = parsed.projects.map(p => ({ id: p.id, name: p.name }));
      projectsTruncated = Boolean(parsed.pagination?.next);
    } catch { projectsCheck = { ok: false, status: projectsResult.status, message: 'Project response could not be parsed.' }; }
  }
  let usage = { state: 'unavailable', status: billingResult.status, message: billingResult.message, services: [], projectUsage: [] };
  if (billingResult.ok) {
    try {
      const summary = summarize(parseCharges(billingResult.body));
      usage = { ...summary, state: summary.services.length ? 'returned' : 'empty', status: billingResult.status, message: summary.services.length ? 'Usage quantities returned. Compare them with Vercel Usage before trusting quota calculations.' : 'No usable consumption rows returned. Usage is unknown, not zero.' };
    } catch { usage = { ...usage, message: 'Billing response could not be parsed. Usage is unknown.' }; }
  }
  return { id: teamId, name: team.name || team.slug || teamId, slug: team.slug || null, projects: projectList, projectsTruncated, projectsCheck, usage };
}

export async function buildReport(accounts, fetcher = fetch, now = new Date()) {
  const upstreamFetch = fetcher;
  const budget = AbortSignal.timeout(40000);
  fetcher = (url, options) => upstreamFetch(url, { ...options, signal: AbortSignal.any([budget, options.signal]) });
  const range = { from: new Date(now.getTime() - 30 * 86400000).toISOString(), to: now.toISOString() };
  const results = [];
  // Sequential accounts bound burst load; every team has only two read requests.
  for (const account of accounts) {
    if (!account.token) {
      const snapshot = account.projectSnapshot;
      results.push({ id: account.id, label: account.label, needsToken: true, snapshotAt: snapshot?.checkedAt || null, error: 'Save this account’s access token in Manage accounts to enable live refresh.', teams: (snapshot?.teams || []).map(team => ({ ...team, snapshot: true, projectsCheck: { ok: true, message: 'Imported project snapshot; not a live token check.' }, usage: { state: 'unavailable', status: null, message: 'Usage unavailable: live token not configured.', services: [], projectUsage: [] } })) });
      continue;
    }
    let teams, discovery = null;
    if (account.teamId) teams = [{ id: account.teamId, name: account.teamId }];
    else {
      const result = await request('/v2/teams?limit=10', account.token, fetcher);
      if (!result.ok) { results.push({ id: account.id, label: account.label, error: result.message, status: result.status, teams: [] }); continue; }
      try {
        const parsed = JSON.parse(result.body);
        if (!Array.isArray(parsed.teams)) throw new Error('INVALID_RESPONSE');
        teams = parsed.teams.slice(0, 3);
        if (parsed.teams.length > 3 || parsed.pagination?.next) discovery = 'Discovery is bounded. Set a specific teamId in environment configuration to test other teams.';
      } catch { results.push({ label: account.label, error: 'Team response could not be parsed.', teams: [] }); continue; }
    }
    const inspected = [];
    for (const team of teams) inspected.push(await inspectTeam(account, team, range, fetcher));
    results.push({ id: account.id, label: account.label, teams: inspected, discovery });
  }
  return { checkedAt: now.toISOString(), range, source: '/v1/billing/charges', accounts: results, note: '30-day query window; daily billing buckets and ingestion lag can differ from the dashboard rolling quota window. Missing rows never prove zero usage. No paid Observability endpoints are called.' };
}
