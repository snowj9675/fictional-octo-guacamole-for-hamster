import { authorize } from '../lib/auth.js';
import { accountsFromEnv, buildReport } from '../lib/monitor.js';

let cached, pending;

export default async function handler(req, res) {
  if (!authorize(req, res)) return;
  let accounts;
  try { accounts = accountsFromEnv(process.env); }
  catch { return res.status(503).json({ error: 'Monitor configuration is invalid. Check the server environment variables without sharing their values.' }); }
  // Caches only in process memory. Cold starts may refresh earlier; no durable storage required.
  if (cached && Date.now() - cached.savedAt < 300000) return res.status(200).json({ ...cached.report, cached: true });
  try {
    pending ||= buildReport(accounts).finally(() => { pending = null; });
    const report = await pending;
    cached = { savedAt: Date.now(), report };
    return res.status(200).json({ ...report, cached: false });
  } catch { return res.status(502).json({ error: 'The check could not finish. Retry later or test a single team.' }); }
}
