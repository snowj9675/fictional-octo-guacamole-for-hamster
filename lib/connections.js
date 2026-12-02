import { createHash, randomUUID } from 'node:crypto';
import { accountsFromEnv } from './monitor.js';

export class ConfigError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
export const revision = accounts => createHash('sha256').update(JSON.stringify(accounts.map(a => ({ id: a.id, label: a.label, teamId: a.teamId || '', token: a.token || '', projectSnapshot: a.projectSnapshot || null })))).digest('hex');
export const publicAccounts = accounts => accounts.map(a => ({ id: a.id, label: a.label, teamId: a.teamId || '', hasToken: Boolean(a.token), hasSnapshot: Boolean(a.projectSnapshot) }));

export function applyChange(accounts, input) {
  if (input.op === 'remove') {
    if (!accounts.some(a => a.id === input.id)) throw new ConfigError('Connection no longer exists. Reload accounts.');
    return accounts.filter(a => a.id !== input.id);
  }
  if (input.op !== 'save') throw new ConfigError('Unknown operation.');
  const current = input.id ? accounts.find(a => a.id === input.id) : undefined;
  if (input.id && !current) throw new ConfigError('Connection no longer exists. Reload accounts.');
  const label = typeof input.label === 'string' ? input.label.trim() : '';
  const teamId = typeof input.teamId === 'string' ? input.teamId.trim() : '';
  const token = typeof input.token === 'string' ? input.token.trim() : '';
  if (!label || label.length > 80) throw new ConfigError('Use an account name between 1 and 80 characters.');
  if (teamId && !/^team_[A-Za-z0-9]+$/.test(teamId)) throw new ConfigError('Team ID must start with team_. Leave it blank to discover teams.');
  if (token && !/^[A-Za-z0-9_.-]{20,500}$/.test(token)) throw new ConfigError('The token format is invalid.');
  if (!current && !token) throw new ConfigError('A token is required for a new account.');
  if (!current && accounts.length >= 10) throw new ConfigError('This dashboard supports up to ten connections.');
  const next = { ...(current || {}), id: current?.id || randomUUID(), label, teamId, token: token || current?.token || '' };
  if (token) delete next.projectSnapshot;
  if (accounts.some(a => a.id !== next.id && a.token && a.token === next.token && a.teamId === next.teamId)) throw new ConfigError('That token and team are already connected. Edit the existing connection.');
  return current ? accounts.map(a => a.id === current.id ? next : a) : [...accounts, next];
}

function managerConfig(env) {
  if (!env.VERCEL_CONFIG_TOKEN || !/^prj_[A-Za-z0-9]+$/.test(env.MONITOR_HOST_PROJECT_ID || '') || !/^team_[A-Za-z0-9]+$/.test(env.MONITOR_HOST_TEAM_ID || '')) throw new ConfigError('Account management is not configured on the server.', 503);
  return { token: env.VERCEL_CONFIG_TOKEN, project: env.MONITOR_HOST_PROJECT_ID, team: env.MONITOR_HOST_TEAM_ID };
}

async function api(path, config, fetcher, method = 'GET', body) {
  let response;
  try {
    response = await fetcher(`https://api.vercel.com${path}`, { method, headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), redirect: 'error', signal: AbortSignal.timeout(12000) });
  } catch { throw new ConfigError('Vercel did not finish the configuration request. Reload accounts to check whether it saved before retrying.', 502); }
  if (!response.ok) throw new ConfigError(`Vercel configuration request failed (HTTP ${response.status}). Check the hosting account’s configuration token permissions.`, 502);
  try { return await response.json(); } catch { throw new ConfigError('Vercel returned an unreadable configuration response. Reload accounts before retrying.', 502); }
}

async function configurationState(accounts, config, fetcher) {
  const qs = new URLSearchParams({ teamId: config.team, decrypt: 'false' });
  const result = await api(`/v10/projects/${config.project}/env?${qs}`, config, fetcher);
  if (!Array.isArray(result.envs)) throw new ConfigError('Unable to check the saved environment configuration.', 502);
  const variable = result.envs.find(v => v.key === 'VERCEL_MONITOR_ACCOUNTS' && v.target?.includes('production'));
  const runningRevision = revision(accounts);
  const savedRevision = variable?.comment?.match(/^Allowance config ([a-f0-9]{64})$/)?.[1];
  // An existing manually managed variable without our marker may be adopted on the next save.
  return { revision: runningRevision, pending: Boolean(savedRevision && savedRevision !== runningRevision) };
}

async function redeploy(config, env, fetcher) {
  const sourceRef = env.VERCEL_GIT_COMMIT_SHA;
  if (!/^[a-f0-9]{40}$/.test(sourceRef || '')) throw new ConfigError('Accounts are saved, but the deployed source commit is unavailable. Redeploy this project in Vercel.', 502, { saved: true });
  const result = await api(`/v13/deployments?teamId=${encodeURIComponent(config.team)}`, config, fetcher, 'POST', {
    name: 'hobby-usage-test', project: config.project, target: 'production',
    gitSource: { type: 'github', repoId: 1480215346, ref: sourceRef }
  });
  if (!result.id || !String(result.id).startsWith('dpl_')) throw new ConfigError('Accounts are saved, but the deployment result was incomplete. Reload accounts and use Apply saved settings.', 502, { saved: true });
  return { id: result.id, state: result.readyState || result.status || 'QUEUED' };
}

let busy = false;
export async function manageConnections(input, env = process.env, fetcher = fetch) {
  if (!input || typeof input !== 'object' || !['list', 'save', 'remove', 'apply', 'deployment'].includes(input.op)) throw new ConfigError('Unknown operation.');
  const accounts = accountsFromEnv(env);
  const config = managerConfig(env);
  if (input.op === 'deployment') {
    if (!/^dpl_[A-Za-z0-9]+$/.test(input.id || '')) throw new ConfigError('Invalid deployment ID.');
    const deployment = await api(`/v13/deployments/${input.id}?teamId=${encodeURIComponent(config.team)}`, config, fetcher);
    if ((deployment.projectId || deployment.project?.id) !== config.project) throw new ConfigError('Deployment belongs to another project.', 403);
    return { deployment: { id: deployment.id, state: deployment.readyState || deployment.status || 'UNKNOWN', error: ['ERROR', 'CANCELED'].includes(deployment.readyState) ? 'Deployment did not complete. Review the build in Vercel and retry applying saved settings.' : undefined } };
  }
  const state = await configurationState(accounts, config, fetcher);
  if (input.op === 'list') return { accounts: publicAccounts(accounts), ...state };
  if (busy) throw new ConfigError('Another save is in progress. Reload accounts shortly.', 409);
  if (input.op !== 'apply' && (state.pending || input.revision !== state.revision)) throw new ConfigError('Saved settings are newer than this page. Wait for deployment, then reload before editing.', 409, { pending: state.pending });
  busy = true;
  try {
    if (input.op === 'apply') {
      if (!state.pending) throw new ConfigError('No saved changes are waiting to be applied.');
      return { saved: true, pending: true, deployment: await redeploy(config, env, fetcher) };
    }
    const next = applyChange(accounts, input);
    if (input.op === 'save' && input.token?.trim()) {
      const changed = next.find(a => !accounts.some(old => old.id === a.id && old.token === a.token));
      const account = changed || next.find(a => a.id === input.id);
      if (account) {
        const qs = new URLSearchParams({ limit: '1', ...(account.teamId ? { teamId: account.teamId } : {}) });
        try {
          const result = await fetcher(`https://api.vercel.com${account.teamId ? '/v9/projects' : '/v2/teams'}?${qs}`, { headers: { Authorization: `Bearer ${account.token}` }, redirect: 'error', signal: AbortSignal.timeout(10000) });
          if (!result.ok) throw new ConfigError(`Token check failed (HTTP ${result.status}). Nothing was saved.`, 400);
        } catch (error) { if (error instanceof ConfigError) throw error; throw new ConfigError('Token check could not reach Vercel. Nothing was saved.', 502); }
      }
    }
    const value = JSON.stringify(next);
    if (Buffer.byteLength(value) > 48000) throw new ConfigError('Connection configuration is too large.');
    const qs = new URLSearchParams({ teamId: config.team, upsert: 'true' });
    const saved = await api(`/v10/projects/${config.project}/env?${qs}`, config, fetcher, 'POST', {
      key: 'VERCEL_MONITOR_ACCOUNTS', value, type: 'sensitive', target: ['production'], comment: `Allowance config ${revision(next)}`
    });
    const created = Array.isArray(saved.created) ? saved.created : [saved.created || saved];
    if (saved.failed?.length || !created.some(v => v?.key === 'VERCEL_MONITOR_ACCOUNTS')) throw new ConfigError('Vercel could not confirm saved connection settings. Reload accounts before retrying.', 502);
    try { return { saved: true, pending: true, deployment: await redeploy(config, env, fetcher) }; }
    catch { throw new ConfigError('Connections were saved securely, but redeployment could not be started. Reload accounts and use Apply saved settings.', 502, { saved: true, pending: true }); }
  } finally { busy = false; }
}
