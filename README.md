# Allowance — Vercel Hobby usage API test

A small, dependency-free dashboard for multiple Vercel accounts. It lists projects and tests whether the supported billing API returns consumption for each team. **Hobby allowance counters were not returned in the live test on the Primary account; adding accounts does not remove that limitation.**

## Manage accounts in the dashboard

Enter your dashboard password, then select **Load accounts**. Add a connection or edit an existing connection to replace its token, name, or optional team ID. A blank replacement token keeps the saved token. New credentials are checked against Vercel before they are stored. **Save and apply** writes `VERCEL_MONITOR_ACCOUNTS` as a sensitive Production environment variable and redeploys this same dashboard automatically. No secrets are returned by the account-list endpoint or saved in browser storage. Removing a connection removes it from the dashboard configuration only; Vercel projects remain in place.

The server needs a separate `VERCEL_CONFIG_TOKEN` belonging to the hosting team, plus `MONITOR_HOST_PROJECT_ID` and `MONITOR_HOST_TEAM_ID`. This credential can update this project's environment settings and deploy this project. It stays independent of monitored tokens, so replacing a connection does not replace the credential used to save settings. Rotate the hosting credential in Vercel environment settings if it expires. Production credentials are not exposed to Preview deployments.

Wait for each configuration deployment to complete before making another change. The dashboard checks saved revision markers and prevents stale deployments from overwriting newer saved settings. This small personal app is designed for one settings editor at a time, not concurrent administration. If settings save but deployment cannot start, **Apply saved settings** retries deployment without asking for the tokens again.

An account imported without a runtime token can contain a clearly labeled project snapshot. It does not claim live project or usage access. Use **Add token** to enable live refresh for that account. Connected ChatGPT accounts do not grant this deployed app their credentials automatically.

## What it checks

- Team discovery (`GET /v2/teams`) unless a team ID is configured.
- Project access (`GET /v9/projects`), bounded to the first 100 projects per team and clearly marked when more exist.
- Consumption quantities (`GET /v1/billing/charges`) for the last 30 days, parsed as FOCUS JSONL.
- Account-level service totals and project breakdowns when billing rows include project tags.

Project access and consumption access are independent. A 404 `costs_not_found` means the endpoint is not enabled or no billing costs exist in the range. It **does not mean zero requests**. This app never fills missing counters with zero or claims quota percentages from unverified usage. It makes no paid Observability queries and adds no instrumentation to other projects.

## Configure the deployed app

1. Create a short-lived test token at <https://vercel.com/account/settings/tokens>. Select the scope of the team you want to test.
2. Open the test project's **Settings → Environment Variables**.
3. Add `VERCEL_MONITOR_TOKEN` as a sensitive server-side variable for Production. Do not use a `NEXT_PUBLIC_` prefix.
4. Add `MONITOR_PASSWORD`, a unique random password of at least 16 characters. This protects all account and usage results.
5. Optionally add `VERCEL_MONITOR_TEAM_ID` (a `team_...` ID) to test one team without discovery.
6. Redeploy the project. Open the app, enter the dashboard password, and select **Check accounts**.

Keep tokens out of chat, source files, screenshots, build logs, and GitHub. The browser receives only sanitized account/project metadata and consumption summaries, never Vercel tokens or raw upstream error bodies. A token is not needed for deployment if the Vercel GitHub integration is connected.

### Multiple accounts

Instead of the single token settings, use one sensitive server-side variable named `VERCEL_MONITOR_ACCOUNTS`, containing a JSON array:

```json
[
  { "label": "Primary", "token": "REPLACE_IN_VERCEL_SETTINGS", "teamId": "team_REPLACE" },
  { "label": "Second account", "token": "REPLACE_IN_VERCEL_SETTINGS", "teamId": "team_REPLACE" }
]
```

Up to ten accounts are accepted. For this experiment, discovery checks up to three teams per account; use explicit team IDs for predictable checks. A 40-second upstream budget bounds the whole request. Larger setups should use background jobs and persistent snapshots after compatibility is established.

## Interpreting results

| Result | Meaning |
| --- | --- |
| Projects listed, billing 404 | Authentication works; quota consumption remains unknown. |
| Billing 200, no usage rows | No usable resource quantities returned; quota consumption remains unknown. |
| Billing 200, usage rows | Consumption available. Compare quantities, units, reporting periods and project attribution with Vercel Usage before adding allowance percentages. |
| 401 / 403 | Check token expiry, selected team and permissions. |
| 429 / 503 | Retry later. Missing results are not zero. |

The query covers 30 days ending at the check time. Billing data uses daily Pacific-time buckets and can lag; this is not guaranteed to match a rolling Hobby quota window exactly. No official quota thresholds are hard-coded. The dashboard does not claim full Hobby support until returned values are compared with the native Usage page.

## Deployment

Import this repository into Vercel. Framework preset: **Other**. Build command: `npm run build`. Output directory: `public`. Node.js: 22.x. Vercel serves `/api/usage` as a Node.js Function.

The app has no database, paid services, scheduled jobs, analytics script, or third-party runtime dependencies. Checks run only on demand. Results cache for five minutes in a warm function instance; cold starts can refresh earlier. Hosting and API activity still count toward normal Hobby allowances.

## Verification

```sh
npm test
npm run build
```

Tests use simulated upstream responses for correct parsing, partial failures, 404 handling, credentials redaction, and fail-closed dashboard authentication. They do not establish live Hobby usage availability.

## Sources

- <https://vercel.com/docs/rest-api/billing/list-focus-billing-charges>
- <https://vercel.com/docs/cli/usage>
- <https://vercel.com/docs/plans/hobby>

After testing, revoke the test token or remove it from the project environment variables and redeploy.
