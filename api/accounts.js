import { authorize } from '../lib/auth.js';
import { ConfigError, manageConnections } from '../lib/connections.js';

export default async function handler(req, res) {
  if (!authorize(req, res)) return;
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) return res.status(415).json({ error: 'Use application/json.' });
  try {
    const encoded = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    if (Buffer.byteLength(encoded) > 16000) return res.status(413).json({ error: 'Request is too large.' });
    let input;
    try { input = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
    catch { return res.status(400).json({ error: 'Invalid JSON.' }); }
    return res.status(200).json(await manageConnections(input));
  } catch (error) {
    if (error instanceof ConfigError) return res.status(error.status).json({ error: error.message, ...error.extra });
    return res.status(500).json({ error: 'Account settings could not be processed. No credential values are returned. Reload accounts before retrying.' });
  }
}
