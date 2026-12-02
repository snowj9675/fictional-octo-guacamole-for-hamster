import { createHash, timingSafeEqual } from 'node:crypto';
import { accountsFromEnv, buildReport } from '../lib/monitor.js';

let cached, pending;
const digest = value => createHash('sha256').update(value).digest();

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ error: 'Use POST.' }); }
  if (!process.env.MONITOR_PASSWORD || process.env.MONITOR_PASSWORD.length < 16) return res.status(503).json({ error: 'Set MONITOR_PASSWORD to a unique password of at least 16 characters in Vercel environment variables, then redeploy.', code: 'PASSWORD_NOT_CONFIGURED' });
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ') || auth.length > 1024 || !timingSafeEqual(digest(auth.slice(7)), digest(process.env.MONITOR_PASSWORD))) return res.status(401).json({ error: 'Incorrect dashboard password.' });
  let accounts;
  try { accounts = accountsFromEnv(process.env); }
  catch { return res.status(503).json({ error: 'Monitor configuration is invalid. Check the server environment variables without sharing their values.' }); }
  if (!accounts.length) return res.status(503).json({ error: 'Add VERCEL_MONITOR_TOKEN to Vercel environment variables, then redeploy.', code: 'TOKEN_NOT_CONFIGURED' });
  // Caches only in process memory. Cold starts may refresh earlier; no durable storage required.
  if (cached && Date.now() - cached.savedAt < 300000) return res.status(200).json({ ...cached.report, cached: true });
  try {
    pending ||= buildReport(accounts).finally(() => { pending = null; });
    const report = await pending;
    cached = { savedAt: Date.now(), report };
    return res.status(200).json({ ...report, cached: false });
  } catch { return res.status(502).json({ error: 'The check could not finish. Retry later or test a single team.' }); }
}
