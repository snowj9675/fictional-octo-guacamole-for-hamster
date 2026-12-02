(() => {
  const get = id => document.getElementById(id);
  const element = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };
  let accounts = [], revision = '', pending = false, loading = false, polling = false;
  const message = text => { get('connections-status').textContent = text; };
  async function call(input) {
    const password = get('password').value;
    if (!password) throw new Error('Enter your dashboard password above first.');
    const response = await fetch('/api/accounts', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { Authorization: `Bearer ${password}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const data = await response.json();
    if (!response.ok) { const error = new Error(data.error || 'Account request failed.'); error.saved = data.saved; error.pending = data.pending; throw error; }
    return data;
  }
  function controls() {
    get('new-account').hidden = !revision; get('new-account').disabled = pending || loading || accounts.length >= 10;
    get('save-account').disabled = pending || loading; get('load-accounts').disabled = loading;
    get('apply-config').hidden = !pending; get('apply-config').disabled = loading || polling;
    document.querySelectorAll('#connection-list button').forEach(button => button.disabled = pending || loading);
  }
  function edit(account) {
    get('account-form').hidden = false;
    get('account-form-title').textContent = account ? `Edit ${account.label}` : 'Add account';
    get('account-id').value = account?.id || ''; get('account-label').value = account?.label || ''; get('account-team').value = account?.teamId || ''; get('account-token').value = '';
    get('account-token').required = !account || !account.hasToken;
    get('token-help').textContent = account?.hasToken ? 'Leave the token blank to keep the saved credential, or paste a replacement. Saving starts a deployment.' : 'Paste this account’s token. The server validates access before saving it as a Vercel secret.';
    get('account-label').focus();
  }
  function renderAccounts() {
    get('connection-list').replaceChildren();
    for (const account of accounts) {
      const row = element('article', undefined, 'connection-row'), info = element('div');
      info.append(element('strong', account.label), element('p', account.teamId || 'Discover teams automatically', 'hint'), element('span', account.hasToken ? 'Token saved · hidden' : account.hasSnapshot ? 'Projects imported · token needed for refresh' : 'Token needed', 'connection-state'));
      const actions = element('div', undefined, 'account-actions');
      const update = element('button', account.hasToken ? 'Edit connection' : 'Add token', 'secondary'); update.type = 'button'; update.addEventListener('click', () => edit(account));
      const remove = element('button', 'Remove connection', 'quiet'); remove.type = 'button'; remove.addEventListener('click', async () => {
        if (!window.confirm(`Remove “${account.label}” from this dashboard? Its Vercel projects will stay in place.`)) return;
        await mutate({ op: 'remove', id: account.id, revision });
      });
      actions.append(update, remove); row.append(info, actions); get('connection-list').append(row);
    }
    if (!accounts.length) get('connection-list').append(element('p', 'No accounts connected. Add your first account below.', 'hint'));
    controls();
  }
  async function loadAccounts(quiet = false) {
    if (loading) return;
    loading = true; controls();
    try {
      const data = await call({ op: 'list' }); accounts = data.accounts; revision = data.revision; pending = data.pending; renderAccounts();
      if (!quiet) message(pending ? 'Saved settings are waiting for deployment. Apply them or wait for the deployment to finish, then load accounts again.' : 'Accounts loaded. You can add an account or edit a connection.');
    } catch (error) { message(error.message); }
    finally { loading = false; controls(); }
  }
  async function watchDeployment(id) {
    polling = true; controls();
    try {
      for (let attempt = 0; attempt < 18; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        const result = await call({ op: 'deployment', id });
        if (result.deployment.state === 'READY') {
          await loadAccounts(true);
          if (!pending) { message('Saved and applied. All accounts are ready to check.'); get('test-form').requestSubmit(); return; }
        }
        if (['ERROR', 'CANCELED'].includes(result.deployment.state)) throw new Error(result.deployment.error || 'Deployment did not finish. Use Apply saved settings to retry.');
        message(`Settings saved securely. Applying deployment: ${result.deployment.state.toLowerCase()}…`);
      }
      message('Settings are saved. Deployment is still pending. Load accounts again shortly to check whether they are active.');
    } catch (error) { message(error.message); }
    finally { polling = false; controls(); }
  }
  async function mutate(input) {
    if (loading || polling) return;
    loading = true; controls(); message('Validating and saving the connection…');
    try {
      const data = await call(input); pending = Boolean(data.pending); get('account-form').hidden = true; get('account-token').value = '';
      message('Connections saved as Vercel secrets. Applying the updated settings…');
      if (data.deployment?.id) { loading = false; controls(); await watchDeployment(data.deployment.id); }
    } catch (error) { if (error.saved || error.pending) pending = true; message(error.message); }
    finally { get('account-token').value = ''; loading = false; controls(); }
  }
  get('load-accounts').addEventListener('click', () => loadAccounts());
  get('new-account').addEventListener('click', () => edit());
  get('cancel-account').addEventListener('click', () => { get('account-form').hidden = true; get('account-token').value = ''; });
  get('apply-config').addEventListener('click', () => mutate({ op: 'apply' }));
  get('account-form').addEventListener('submit', async event => {
    event.preventDefault();
    await mutate({ op: 'save', revision, id: get('account-id').value || undefined, label: get('account-label').value, teamId: get('account-team').value, token: get('account-token').value });
  });
  window.addEventListener('monitor-authenticated', () => loadAccounts(true));
})();
