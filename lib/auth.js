import { createHash, timingSafeEqual } from 'node:crypto';
const digest = value => createHash('sha256').update(value).digest();

export function authorize(req, res, env = process.env) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.status(405).json({ error: 'Use POST.' }); return false; }
  if (!env.MONITOR_PASSWORD || env.MONITOR_PASSWORD.length < 16) { res.status(503).json({ error: 'Set MONITOR_PASSWORD to a unique password of at least 16 characters in Vercel environment variables, then redeploy.', code: 'PASSWORD_NOT_CONFIGURED' }); return false; }
  const auth = req.headers.authorization || '';
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ') || auth.length > 1024 || !timingSafeEqual(digest(auth.slice(7)), digest(env.MONITOR_PASSWORD))) { res.status(401).json({ error: 'Incorrect dashboard password.' }); return false; }
  if (req.headers.origin) {
    try { if (new URL(req.headers.origin).host !== req.headers.host) throw new Error(); }
    catch { res.status(403).json({ error: 'Cross-origin requests are not accepted.' }); return false; }
  }
  return true;
}
