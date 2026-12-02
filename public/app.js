const $ = id => document.getElementById(id);
const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };
function table(headers, rows) {
  const wrap = el('div', undefined, 'table-wrap'), t = el('table'), head = el('thead'), hr = el('tr'), body = el('tbody');
  headers.forEach(h => hr.append(el('th', h))); head.append(hr);
  rows.forEach(row => { const tr = el('tr'); row.forEach(cell => tr.append(el('td', String(cell)))); body.append(tr); });
  t.append(head, body); wrap.append(t); return wrap;
}
function render(report) {
  $('results').replaceChildren(); let projectCount = 0, usageCount = 0;
  for (const account of report.accounts) {
    const panel = el('article', undefined, 'panel account'); panel.append(el('h2', account.label));
    if (account.error) panel.append(el('p', account.error, 'warning'));
    if (account.snapshotAt) panel.append(el('p', `Project snapshot imported ${new Date(account.snapshotAt).toLocaleString()}. Save a token to refresh this account.`, 'hint'));
    if (!account.teams.length && !account.error) panel.append(el('p', 'No teams returned. Check the token scope or set VERCEL_MONITOR_TEAM_ID.', 'warning'));
    if (account.discovery) panel.append(el('p', account.discovery, 'hint'));
    for (const team of account.teams) {
      projectCount += team.projects.length;
      const block = el('div', undefined, 'team');
      const heading = el('div', undefined, 'section-head'); heading.append(el('h3', team.name), el('span', team.usage.state === 'returned' ? 'USAGE ROWS RETURNED' : 'QUOTA UNKNOWN', 'pill ' + (team.usage.state === 'returned' ? 'good' : 'unknown'))); block.append(heading);
      block.append(el('p', `${team.snapshot ? 'Imported project snapshot' : team.projectsCheck.ok ? 'Live project access works' : 'Project access failed'} · ${team.projects.length}${team.projectsTruncated ? '+' : ''} projects · Billing HTTP ${team.usage.status ?? 'unavailable'}`, 'hint'));
      if (!team.projectsCheck.ok) block.append(el('p', team.projectsCheck.message, 'warning'));
      block.append(el('p', team.usage.message, team.usage.state === 'returned' ? 'notice' : 'warning'));
      if (team.usage.state === 'returned') {
        usageCount++;
        block.append(table(['Resource', 'Quantity returned', 'Unit'], team.usage.services.map(s => [s.name, new Intl.NumberFormat(undefined, { maximumFractionDigits: 5 }).format(s.quantity), s.unit])));
        block.append(el('p', `${team.usage.rows} billing rows read; ${team.usage.skipped} non-consumption or invalid rows excluded. Percent of allowance: unverified.`, 'hint'));
        if (team.usage.projectUsage.length) { block.append(el('h3', 'Usage by project')); block.append(table(['Project', 'Resource', 'Quantity', 'Unit'], team.usage.projectUsage.map(p => [p.project, p.service, new Intl.NumberFormat().format(p.quantity), p.unit]))); }
      }
      if (team.projects.length) { const details = el('details'); details.open = true; details.append(el('summary', 'Projects')); details.append(table(['Project', 'ID'], team.projects.map(p => [p.name, p.id]))); block.append(details); }
      if (team.slug) { const link = el('a', 'Compare with Vercel Usage'); link.href = `https://vercel.com/${encodeURIComponent(team.slug)}/~/usage`; link.target = '_blank'; link.rel = 'noreferrer'; block.append(link); }
      panel.append(block);
    }
    $('results').append(panel);
  }
  $('account-count').textContent = report.accounts.length; $('project-count').textContent = projectCount; $('usage-count').textContent = usageCount;
  $('checked').textContent = `Checked ${new Date(report.checkedAt).toLocaleString()}`;
  $('status').textContent = `${report.cached ? 'Cached result. ' : 'Check complete. '}${report.note}`;
}
$('test-form').addEventListener('submit', async event => {
  event.preventDefault(); $('run').disabled = true; $('run').textContent = 'Checking…'; $('status').textContent = 'Checking token scope, projects, and the billing usage endpoint…';
  try {
    const response = await fetch('/api/usage', { method: 'POST', headers: { Authorization: `Bearer ${$('password').value}` }, cache: 'no-store', credentials: 'same-origin' });
    const report = await response.json();
    if (!response.ok) throw new Error(report.error || 'The check failed.');
    render(report);
    window.dispatchEvent(new Event('monitor-authenticated'));
  } catch (error) { $('results').replaceChildren(); ['account-count', 'project-count', 'usage-count'].forEach(id => $(id).textContent = '—'); $('status').textContent = error.message || 'Unable to reach the monitoring function.'; }
  finally { $('run').disabled = false; $('run').textContent = 'Check accounts'; }
});
