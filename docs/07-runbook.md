# UMAL Management — Maintainer Runbook

| | |
|---|---|
| **For** | Whoever keeps UMAL Management running: today Mark, later a UMAL adviser or the next student maintainer |
| **Last updated** | 2026-12-12 |
| **Related** | [TRD §13 Environments](02-technical-requirements.md) · [Backend Schema](05-backend-schema.md) |

This page holds what you need to deploy, fix, rotate keys, restore data and hand the system over. It never contains secret values, only where they live.

---

## 0. Fill in before handing over

These are facts only Mark knows. Write them here (locations, not the secrets themselves) before the first handoff trigger in §8.

| Item | Where it is |
|---|---|
| `age` private key that decrypts the weekly backups (§5.2). **Without it the weekly backups are unreadable.** | _TODO_ |
| Google Cloud project name/ID holding the OAuth client and Gemini key | _TODO_ |
| Email that owns the Cloudflare account | _TODO_ |
| Email that owns the Groq account | _TODO_ |
| `BOOTSTRAP_ADVISER_EMAIL` value in production (an email, not a secret) | _TODO_ |
| Domain registrar and login (once the email domain is bought) | _TODO_ |
| Resend account (once email notifications exist) | _TODO_ |

## 1. What runs where

| Piece | Service | Account today |
|---|---|---|
| Code, CI, weekly backups | GitHub repo `MatchanJJ/umal-management-backend` | Mark |
| Website + API | Cloudflare Pages project `umal-management` | Mark |
| Database | Cloudflare D1: `umal-prod` (production), `umal-preview` (preview) | Mark |
| Google sign-in | Google Cloud OAuth client (ID is in `wrangler.toml`) | Mark |
| AssignAI, primary | Gemini API key (Google AI Studio) | Mark |
| AssignAI, fallback | Groq API key | Mark |

URLs:
- Production: `https://umal-management.pages.dev` (deploys from `main`)
- Preview/UAT: `https://uat.umal-management.pages.dev` (every other branch deploys here, on the `umal-preview` database)

Monthly cost: ₱0 (free tiers). If something starts asking for payment, read §7 before paying.

## 2. Secrets and settings

**Cloudflare dashboard → Pages → umal-management → Settings → Variables and Secrets**, set separately for **Production** and **Preview**:

| Name | What it is |
|---|---|
| `BETTER_AUTH_SECRET` | Signs sign-in sessions. Changing it signs everyone out. |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `BOOTSTRAP_ADVISER_EMAIL` | This email always gets in as staff, even if every other adviser is locked out. Keep it pointed at a current adviser. It never grants admin: only an existing admin can make someone an admin (**Members**, then their profile, then **Make admin**). |
| `GEMINI_API_KEY` | AssignAI primary |
| `GROQ_API_KEY` | AssignAI fallback |
| `RESEND_API_KEY` | Assignment emails (§2.1). Leave unset and no email is sent. |
| `EMAIL_FROM` | Sender of those emails, e.g. `UMAL <no-reply@your-domain>`. Must be on the domain verified in Resend. Set it as a variable, not a secret, in the same place. |

### 2.1 Switching on assignment emails

Members get an email with a calendar file when they're assigned to a published event, when a draft they're on is published, and when their assignment or the event is cancelled. Nothing is sent for drafts. Until both values below exist, the app works the same and sends nothing.

1. Buy the domain (or get `umal.umindanao.edu.ph` from UM IT) and add it in **Resend → Domains**. Add the DNS records Resend shows and wait until it says *Verified*.
2. **Resend → API Keys → Create**, with *Sending access* for that domain only.
3. In Cloudflare (Production, and Preview if you want to test there) add `RESEND_API_KEY` as a secret and `EMAIL_FROM` as a variable, then redeploy (§3).
4. Test: publish an event with yourself on it, and check the email and that the file adds the shift to your calendar.

Limits on Resend's free plan: 100 emails a day and 3,000 a month, about 2 a second. The app sends one at a time; a big event (40+ people) takes about half a minute, and an email that fails is only logged (Cloudflare → Pages → Functions → logs). Fill in §0 for the Resend account and the domain.

Plain (non-secret) values such as `GOOGLE_CLIENT_ID` and `BETTER_AUTH_URL` live in `wrangler.toml` under `[env.preview.vars]` and `[env.production.vars]`. The dashboard ignores plain-text variables while `wrangler.toml` exists, so change them in the file and merge.

**GitHub → repo → Settings → Secrets and variables → Actions:**

| Name | Used by |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Deploy + migrations (ci.yml), backup export (backup.yml). It belongs to a Cloudflare **user**, not the account (see §8). |
| `CLOUDFLARE_ACCOUNT_ID` | Same |
| `BACKUP_PUBKEY` | `age` public key the weekly backup is encrypted to |

**In-app settings** (Settings page, advisers only): allowed email domain, whether a schedule is required, scoring weights, AI turns per hour, school-year start month. These are stored in the database, not in env vars.

## 3. Deploying

- **Normal deploy:** merge a PR into `main`. CI (`.github/workflows/ci.yml`) runs lint, typecheck, unit/API tests and the Playwright e2e suite. If all pass, it applies new D1 migrations to `umal-prod`, then deploys. Pushing any other branch deploys to preview the same way.
- **A failed deploy changes nothing in production.** Open the run in GitHub Actions. If the e2e job failed, download the `playwright-traces` artifact and open it with `pnpm exec playwright show-trace <file>`.
- **Roll back bad code:** Cloudflare dashboard → Pages → umal-management → Deployments → pick the last good production deployment → **Rollback**. This rolls back code only. Database migrations are not undone, so a migration that dropped or changed data needs a restore (§5).
- **Migrations that rebuild a table** (e.g. `0007_admin_role.sql`, which rebuilds `members` and `access_requests`): note the time before you merge. If the deploy goes wrong, restore to that minute with Time Travel (§5.1).
- **Make a secret change take effect:** Pages only picks up changed secrets on the next deployment. Re-run the latest `ci` workflow on `main` (Actions → ci → latest `main` run → Re-run all jobs).

## 4. Rotating keys

Do these when a key leaks, when someone with access leaves, or at handoff. Each one: make the new key, update it in **both** Production and Preview (§2), redeploy (§3), check sign-in and AssignAI on production, **then** revoke the old key.

| Key | Make a new one at | Notes |
|---|---|---|
| `GOOGLE_CLIENT_SECRET` | Google Cloud → APIs & Services → Credentials → the OAuth client → Add secret | Disable the old secret once sign-in works. |
| `GEMINI_API_KEY` | Google AI Studio → API keys | Delete the old key afterwards. |
| `GROQ_API_KEY` | console.groq.com → API Keys | Delete the old key afterwards. |
| `BETTER_AUTH_SECRET` | Any random 32+ byte string, e.g. `openssl rand -hex 32` | Signs **everyone** out. Do it at a quiet time. |
| `CLOUDFLARE_API_TOKEN` | Cloudflare → My Profile → API Tokens (needs Pages edit + D1 edit) | Update the GitHub secret, then re-run CI to check. |

After changing an AI model or key, run the eval suite locally with real keys: `pnpm evals`. It must print `SHIP GATE: PASS`.

If both AI providers fail, AssignAI still works: advisers edit the constraint card by hand and recommendations still run. Nothing is lost.

**Redirect URIs** registered on the Google OAuth client (must match exactly):
- `https://umal-management.pages.dev/api/auth/callback/google`
- `https://uat.umal-management.pages.dev/api/auth/callback/google`
- `http://localhost:8788/api/auth/callback/google` (local dev)

Adding a custom domain later means adding its callback URL here **and** changing `BETTER_AUTH_URL` in `wrangler.toml`.

## 5. Backups and restoring

Two independent safety nets:

### 5.1 D1 Time Travel: last 7 days, any minute

Use this first for "something went wrong this week". It rewinds the whole production database in place.

```sh
pnpm exec wrangler d1 time-travel info umal-prod --env production
pnpm exec wrangler d1 time-travel restore umal-prod --env production --timestamp=2026-12-01T10:00:00+08:00
```

The restore command prints a bookmark for the state just before the restore, so a mistaken restore can itself be undone with `--bookmark=<that value>`. Everything written after the chosen time is lost, so tell advisers first.

### 5.2 Weekly encrypted export: 30 days

`.github/workflows/backup.yml` runs every Monday at 03:00 Manila time (you can also start it from Actions → d1-backup → Run workflow). It exports `umal-prod`, compresses it, encrypts it to `BACKUP_PUBKEY` with [`age`](https://age-encryption.org), and stores it as a workflow artifact for 30 days.

Restore into a **new** database, check it, then switch production to it:

```sh
# 1. Download the artifact from the d1-backup run, then decrypt (needs the private key from §0)
age -d -i path/to/backup-key.txt umal-prod-<stamp>.sql.gz.age | gunzip > restore.sql

# 2. Load it into a fresh database
pnpm exec wrangler d1 create umal-restore
pnpm exec wrangler d1 execute umal-restore --remote --file restore.sql
```

3. Spot-check it in the Cloudflare dashboard (D1 → umal-restore → Console), for example `SELECT COUNT(*) FROM members;`.
4. In `wrangler.toml` under `[env.production]`, set `database_name = "umal-restore"` and its new `database_id`. Merge to `main`. The next deploy points production at the restored data. The export includes the migrations table, so CI only applies migrations newer than the backup.

Never run a backup file against the live `umal-prod`: the tables already exist and the import fails halfway.

### 5.3 Checking backups still work

Once a term:
- Confirm the last four `d1-backup` runs are green.
- Download one and decrypt it with the private key.

A backup nobody has decrypted is a guess, not a backup.

## 6. Checking assignments against the hard rules

Success metric G1 is **0 hard-rule violations**: nobody assigned while unavailable, double-booked, or inactive. The **Fairness report** (Reports page) shows the result for the selected term, with names and links. To query it directly, sign in as an adviser and open this in the same browser:

```
https://umal-management.pages.dev/api/reports/hard-rule-audit
```

You get JSON: `violations` (each with `assignmentId`, `eventId`, `shiftId`, `memberId` and `reasons`), `checkedEvents`, and `nextAfter`. Each request only checks 4 events, to stay under the free plan's 50-queries-per-request limit. While `nextAfter` isn't `null`, open the URL again with `?after=<nextAfter>` until it is. Add `&termId=<id>` to check one term only (that's what the Fairness report does for the selected term).

An empty `violations` on every page means healthy. Otherwise, open `/events/view/?id=<eventId>`, check the member's schedule and blocked time, and remove them from the shift if needed. A violation usually means a member changed their availability after being assigned. Class conflicts are soft rules and never appear here; the dashboard's "New conflicts" list shows those.

Run it before the end-of-term review, and after any manual database repair.

## 7. When a free tier changes

| Symptom | What to do |
|---|---|
| AssignAI says the AI is unavailable for days | Check Gemini and Groq quotas and terms. Advisers can keep working with manual constraint editing (§4). Paying is only worth considering if this lasts a whole term (agreed 2026-12-10). |
| Cloudflare reports Pages/D1 limits | Check the D1 size and request counts in the dashboard. At UMAL's scale (≤ 300 members) the free plan should hold for years. |
| GitHub Actions minutes run out (private repo) | e2e takes about 6 minutes per push. Merge fewer, larger PRs, or make the repo public. |

## 8. Handing over the accounts

**When:** at whichever comes first (agreed 2026-12-10):
- Mark steps down as maintainer
- the start of Mark's final semester
- three months with no commits from Mark

Until then everything stays in Mark's name.

Do the steps in this order, so nothing breaks midway. The new owner is called "the adviser" below.

1. **Fill in §0** and share the `age` private key with the adviser through a password manager, never by email or chat. (Or: the adviser generates a new key pair, you update `BACKUP_PUBKEY`, and old backups age out after 30 days.)
2. **GitHub:** have the adviser create a GitHub organization (free). Repo → Settings → Danger Zone → Transfer → to that organization. Keep Mark as a member with maintainer access if he's still helping. Afterwards, check that Settings → Secrets still lists the three secrets and that both environments (`preview`, `production`) exist. Re-add anything missing.
3. **Cloudflare:** Manage Account → Members → invite the adviser as **Super Administrator**. Once they accept, the adviser creates a **new API token** under their own profile (§4) and replaces `CLOUDFLARE_API_TOKEN` in GitHub. This matters: the current token belongs to Mark's user and stops working when Mark is removed. Re-run CI and `d1-backup` to confirm both still work. Only then remove Mark or lower his role.
4. **Google Cloud:** IAM & Admin → grant the adviser **Owner** on the project from §0. The OAuth client and consent screen stay as they are. The adviser then creates a new Gemini key in AI Studio under their account and rotates it (§4).
5. **Groq:** the adviser creates their own account and key, and rotates it (§4). Groq accounts can't be transferred.
6. **Domain and Resend** (once they exist): transfer the domain at the registrar to the adviser's account. In Resend, invite the adviser to the team as admin, or have them create a new API key and rotate it.
7. **App access:** set `BOOTSTRAP_ADVISER_EMAIL` to the adviser's UM email (Production and Preview), redeploy, and confirm they can sign in as an adviser.
8. **Admin role:** only an admin can change an admin account, and nobody can change their own role, so Mark can't demote himself. While Mark is still an admin, he opens **Members**, then the adviser's profile, and chooses **Make admin**.
9. **Test the whole thing** as the adviser: sign in, open an event, run one AssignAI turn, start `d1-backup` by hand and decrypt the result.
10. **Last step:** the adviser, now an admin, opens Mark's profile and chooses **Make adviser** or **Deactivate**. If step 8 was skipped, Mark's admin account can only be changed in the D1 console with `UPDATE members SET role = 'adviser' WHERE email = '<Mark's email>';`. That needs Cloudflare access (step 3).

## 9. Erasing a member's data on request

The privacy notice lets members ask for their data to be deleted. To do it:

1. Make sure the request really comes from them, for example from their UM email. If they're an adviser, change them to a member first.
2. Open **Members**, then their profile. Choose **Erase personal data** and type their email to confirm.

What happens:

- They're deactivated, which frees their upcoming shifts, and they're signed out.
- Their name, email, student number, profile, class schedules, unavailability, teams, lead roles, access requests and the reasons they gave for cancelling are removed. This includes those reasons in the audit log.
- Past assignments, hours and attendance stay, under "Erased member", so term reports still add up.
- If they sign in with Google again later, they arrive as a new access request.

**Once a term, clear out old data.** The privacy notice keeps data for one school year after a member leaves. On **Members**, set Status to **Due for erasure**. The list shows members deactivated more than 365 days ago. Erase each one as above. Advisers aren't listed; change them to members first if they've left.

What it doesn't reach:

- **Weekly backups** keep the old data until the 30-day artifact expires (§5). Don't restore a backup from before an erasure without erasing that member again.
- **AssignAI chat text** an adviser typed, if it named the member, is kept with the event.

## 10. Setting up a lead role

A lead role lets a member run part of the work without being an adviser, for example a Production Lead who staffs their own team. Leads get a **Manage** page listing the events they can edit or have a shift to staff, drafts included. There they add and remove people and, if the role allows, mark attendance, use AssignAI, and create, edit, publish and cancel events.

1. **Settings → Teams:** check the team exists (Production is there from the start) and that its members are in it (each member's profile → Teams).
2. **Settings → Tags:** add the tags the lead should cover, like *Video shoot* and *Photoshoot*. Put them on events in the event form.
3. **Settings → Roles → New role:**
   - **Can staff:** add a rule per team. *Production · Any event* lets them staff Production shifts everywhere; *Ambassadors · Video shoot* lets them staff ambassador shifts only on events tagged Video shoot.
   - **Mark attendance** and **Use AssignAI** apply only to the shifts they can staff.
   - A lead's AssignAI turns share the free AI quota (§7) and count toward the same limits as an adviser's: the hourly limit in Settings → AI (40 by default), 150 a day per person, and 600 a day for the whole app. If leads crowd advisers out, lower the hourly limit or turn **Use AssignAI** off for the role. Editing the constraints card by hand doesn't count.
   - **Create and edit events:** tick the tags they may use. They can only edit an event when every one of its tags is ticked, so tagging your own event *Video shoot* doesn't hand it over.
4. **Members → their profile → Lead roles:** tick the role and save. Only members can hold roles; advisers and admins can already do everything.

Turning a role off in Settings → Roles takes its powers away from everyone who has it. Approving "can't make it" requests, members, access, settings, reports and the audit log always stay with advisers and admins.

## 11. Known gaps

- **Data retention:** nothing erases old data automatically. An adviser has to work through the Due for erasure list (§9) each term.
