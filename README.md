# Allowance — Vercel Hobby usage API test

A small, dependency-free test dashboard. It answers one question before building a full monitoring system: **does the supported Vercel billing API return resource consumption for this Hobby team?**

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
