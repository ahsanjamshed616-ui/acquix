# Acquix client portal

Clients sign in at [acquix.co/crm](https://acquix.co/crm). The existing Vercel project serves the marketing site and private API. Supabase stores accounts, company memberships, activity and RFQs. Each campaign belongs to exactly one workspace. The portal has no public registration.

## Activate the production connection

1. Create or choose the Acquix Supabase project, enable email/password authentication and turn off public signups. In SQL Editor, run [crm.sql](supabase/crm.sql) once, followed by [workspace.sql](supabase/workspace.sql). For an existing CRM with the original tables, run only the workspace upgrade. The migration grants private CRM access to the server role. Supabase Auth remains the password store.
2. In Supabase Authentication → Users, create your owner account with a confirmed email and a private password. Copy its user ID. Run the following in the same SQL Editor, replacing the placeholder with the actual UUID. Sign in with the client ID `ahsan`.

   ```sql
   insert into public.crm_accounts (id,handle,is_admin,must_change)
   values ('YOUR_AUTH_USER_UUID'::uuid,'ahsan',true,false);
   ```

3. In Vercel → Acquix → Settings → Environment Variables, add the production settings below. Keep credentials in the providers' private settings. After saving, redeploy the Acquix project to apply them.

   | Variable | Value |
   | --- | --- |
   | SUPABASE_URL | Project URL from the Supabase Connect panel |
   | SUPABASE_ANON_KEY | Project publishable key or legacy anon key |
   | SUPABASE_SERVICE_ROLE_KEY | Project secret key or legacy service_role key |
   | SMARTLEAD_API_KEY | Private Smartlead API key with access to assigned campaigns |
   | SMARTLEAD_WEBHOOK_SECRET | Signing secret for the Acquix webhook |
   | CRM_SYNC_TOKEN | Random token of at least 32 characters, also saved in Supabase Vault |
   | SMARTLEAD_RFQ_LABEL | Optional. Defaults to Qualified RFQ |
   | SMARTLEAD_RFQ_CATEGORY_ID | Optional. Numeric ID for payloads containing only the category ID |

4. In Smartlead, create the **Qualified RFQ** lead category. Configure a single account-level webhook pointing to `https://acquix.co/api/crm?action=webhook`. Select email sent, email reply, lead category updated, bounce, unsubscribe and campaign status events. Subscribe to all relevant category changes so corrections reach the CRM. Save it, reopen its Security tab, enable signing and copy its secret into Vercel. The handler ignores events from unassigned campaigns. Use one email-sent subscription to avoid duplicate activity entries for the first step. [Smartlead signing instructions](https://helpcenter.smartlead.ai/en/articles/470-secure-your-smartlead-webhooks-with-signing-hmac)
5. Save the same random sync token in Supabase Vault as `crm_sync_token`. Run [schedule.sql](supabase/schedule.sql) in SQL Editor. This creates a reconciliation job every 15 minutes and targets the production Acquix domain. The job checks up to eight campaigns per run and imports one page of 100 history rows per checked campaign. With more campaigns, they rotate oldest check first. Large historical imports span multiple runs.
6. After redeploying, use Smartlead's **Send Test**. A successful signed test receives HTTP 200 and doesn't enter the client activity feed. Verify a real assigned campaign separately by checking that a new reply appears and tagging a real RFQ. The dashboard checks for saved changes every 30 seconds while visible.

## Onboard a client

Sign in with the owner ID, open **Manage client workspaces**, choose **Create client**, and enter the company, client ID, email, campaign launch date and first-30-day RFQ target. Share the temporary password privately. It appears once and the client must replace it on first sign-in. Choose the workspace and enter its Smartlead campaign ID. Each additional campaign can be assigned in the same way.

Open **Leads and opportunities** to search prospects, filter by campaign or status, and open individual emails. Every email page requires an active CRM session for the assigned workspace. The Activity feed displays the ten most recent sends and replies.

## Metric definitions and support

- The three overview cards count prospects per assigned campaign. Sent includes prospects with a recorded send, Replies includes those with a recorded reply, and Qualified follows the Smartlead RFQ category. The cards open matching filters. Status badges show the furthest current stage.
- The 30-day target uses the workspace launch date and 30 UTC calendar days. Historical qualifications without a source timestamp count in Qualified but are excluded from date-based metrics.
- Analytics counts individual emails sent and received in UTC and links each bar to the corresponding prospects. The distribution chart counts prospects by current status.
- Signed webhooks update activity as events arrive. The scheduled import paginates the Smartlead roster and backfills individual email histories, including follow-ups. Each batch saves its cursor. The workspace shows import progress and the last successful synchronization.
- To suspend access, set the client's `crm_accounts.active` to false. To recover a password, suspend the account, set a fresh private temporary password using Supabase's Auth admin API, and then set `active=true`, `must_change=true` and `valid_after=extract(epoch from now())::bigint+1` for that user. Existing sessions are checked against account status on every protected request.
- Run `npm ci && npm test` locally. The production build also runs the API and PostgreSQL regression tests before publishing the static site.

## Warmup workspace

The owner can open the internal **warmup** client from Manage client workspaces. Its inbox assignments are explicit Smartlead account IDs. Daily sends, replies and spam rescues are retained by inbox and UTC date. Received, inbox placement, and spam use the latest source reporting window. Daily records open under Leads and opportunities. Original messages are available in the mailbox using its warmup search phrase.

For new installations apply [warmup.sql](supabase/warmup.sql) after the workspace upgrade. Register only the intended inbox IDs and addresses, and activate [warmup-schedule.sql](supabase/warmup-schedule.sql) after the API deployment. The job uses the existing CRM sync token and runs every 15 minutes.
