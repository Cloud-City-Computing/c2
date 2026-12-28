```
─── ◆ ─────────────────────────────────────────────────────────────────────
   API · OAuth & GitHub Integration
─── ◆ ─────────────────────────────────────────────────────────────────────
```

# API Reference — OAuth & GitHub Integration

All routes mount under `/api`. Anything that touches the GitHub API requires
both `requireAuth` and an active GitHub OAuth link — these routes return
`401`/`403` if either is missing.

---

## OAuth Providers

### `GET /api/oauth/providers`

Returns which OAuth providers are configured. Public — called by the login
UI before rendering OAuth buttons.

**Response:** `{ success: true, providers: { google: true, github: false, oidc: { enabled: true, name: "SSO" } } }`

`oidc.name` is the label on the sign-in button (`OIDC_PROVIDER_NAME`, default `SSO`). OIDC sign-in
starts at `GET /api/auth/oidc/start?returnTo=<path>` and ends at `GET /api/auth/oidc/callback`, which
is not an API call: it redirects. A refused sign-in lands on `/?oauth_error=<code>&oauth_provider=oidc`.

---

## Google SSO

Google OAuth is used for **login and automatic account creation**. If
`GOOGLE_OAUTH_DOMAIN` is set (e.g. `yourcompany.com`), only users from that
domain are accepted — enabling Google Workspace SSO for a specific
organization.

### `GET /api/oauth/google`

Redirects the user to Google's OAuth consent screen. Generates a short-lived
(10 min) CSRF state token, held in server memory and in an httpOnly cookie,
so only the browser that started the flow can complete it. On an https
instance (`APP_URL` starts with `https://`) the cookie is
`__Host-oauth_state_google` (Secure, `Path=/`), which no other host under the
domain can set; over plain http it is `oauth_state_google` at
`Path=/api/oauth`. The callback reads the state under that exact name only.

### `GET /api/oauth/google/callback`

OAuth callback. Validates the `state` parameter, exchanges the auth code
for tokens, verifies the ID token.

**Account creation behavior** (decided by `resolveIdentity` in
`services/identity.js`):
1. If a Google OAuth account is already linked → log in that user. No local
   2FA code is asked for, even if the user turned 2FA on after linking: a
   linked account signs in through Google's own sign-in, its MFA included.
2. If no linked account but a user with the same email exists → link to
   that user, with two exceptions that link nothing. If that user has 2FA on
   (email or TOTP), redirect to `/?oauth_error=two_factor_enabled`: the
   account signs in with its password and code instead, because a link made
   by email would skip that code on every later Google sign-in. If that user
   already has a different Google account linked, redirect to
   `/?oauth_error=identity_conflict` (a recycled address, or a recreated
   Google account); the account's owner unlinks the old Google account, or an
   operator removes its `oauth_accounts` row, before the new one can link.
3. If the domain matches `GOOGLE_OAUTH_DOMAIN` → auto-create a new account
   (no invitation required). Username derived from the email local part.
4. Otherwise → redirect to `/?oauth_error=no_account` (no invitation flow for
   outside-domain users). An unverified email redirects with
   `email_not_verified`, and an account outside `GOOGLE_OAUTH_DOMAIN` with
   `domain_not_allowed`.

On success, sets the session cookie and redirects to `/`: `__Host-sessionToken` (`Secure`, `Path=/`, `SameSite=Strict`, no `Domain`) when `APP_URL` is `https://`, otherwise `sessionToken` without `Secure`.

### `GET /api/oauth/status` *(requires auth)*

Returns whether the current user has Google linked.

### `POST /api/oauth/google/unlink` *(requires auth)*

Unlink Google. Only allowed if the user has a password set (lockout
prevention).

---

## GitHub OAuth

GitHub OAuth is used for **linking a GitHub account** to enable the GitHub
integration features. It is not used for login.

GitHub access tokens are stored **encrypted** in the `oauth_accounts` table
using AES-256-GCM. The encryption key is derived from `GITHUB_CLIENT_SECRET`
via `scrypt`. Tokens are never returned to the client.

### `GET /api/oauth/github` *(requires auth)*

Redirects to GitHub's OAuth consent screen to link a GitHub account.
Requests the `repo` scope. Binds the flow to this browser the way the Google
flow does, with `__Host-oauth_state_github` on https and `oauth_state_github`
over plain http.

### `GET /api/oauth/github/callback`

Exchanges the code for an access token, encrypts it, stores it. If the user
already has a GitHub link, it is replaced by this account and its token,
unless another user holds this account (`already_linked_other`).
Redirects to `/account?github_linked=1`, or to `/account?github_error=<code>`
on a refusal, which the account page's Linked Accounts panel shows as its
status line:

| Code | Meaning |
|---|---|
| `access_denied` | the user cancelled on GitHub |
| `missing_params` | GitHub sent back no `code` or `state` |
| `invalid_state` | the state is unknown, expired, or was not started in this browser |
| `session_expired` | the link flow outlived the user it was started for |
| `token_exchange_failed` | GitHub did not exchange the code for a token |
| `user_fetch_failed` | the GitHub profile could not be read |
| `already_linked_other` | this GitHub account is linked to another Cloud Codex user |
| `link_conflict` | another GitHub account linked this user at the same instant, and won (`UNIQUE (user_id, provider)`) |

### `GET /api/github/status` *(requires auth)*

Returns whether the current user has GitHub linked + their GitHub username.

### `POST /api/oauth/github/unlink` *(requires auth)*

Unlinks and deletes the stored token.

---

## Repository browsing

All routes below require auth + active GitHub link.

### `GET /api/github/repos`

List the user's repositories (owned + collaborator + org member).

**Query params:** `?page=1&per_page=30&sort=updated&q=<search>`

When `q` is provided, uses the GitHub Search API.

### `GET /api/github/repos/:owner/:repo`

Repository metadata (default branch, description, stars, etc.).

### `GET /api/github/repos/:owner/:repo/branches`

List branches.

### `POST /api/github/repos/:owner/:repo/branches`

Create a branch from a ref.

**Body:** `{ name, from_ref }`

### `GET /api/github/repos/:owner/:repo/tree`

Recursive file tree at a ref.

**Query params:** `?ref=main`

---

## File contents

### `GET /api/github/repos/:owner/:repo/contents/:filePath`

Fetch a file's content. Returns the decoded content and SHA. Markdown files
are also parsed to HTML for preview/import.

### `PUT /api/github/repos/:owner/:repo/contents/:filePath`

Create or update a file.

**Body:** `{ content, message, branch, sha? }` — `sha` is required for
updates (GitHub's optimistic-concurrency check).

### `DELETE /api/github/repos/:owner/:repo/contents/:filePath`

Delete a file via the Contents API.

**Body:** `{ message, branch, sha }`

### `POST /api/github/repos/:owner/:repo/rename`

Rename a file (move within the same repo).

**Body:** `{ oldPath, newPath, message, branch }`

---

## Pull requests

### `GET /api/github/repos/:owner/:repo/pulls`

List pull requests.

**Query params:** `?state=open|closed|all`

### `POST /api/github/repos/:owner/:repo/pulls`

Create a pull request.

**Body:** `{ title, body, head, base }`

### `GET /api/github/repos/:owner/:repo/pulls/:number`

Single PR details.

### `GET /api/github/repos/:owner/:repo/pulls/:number/commits`

Commits in a PR.

### `GET /api/github/repos/:owner/:repo/pulls/:number/files`

Changed files in a PR.

### `GET /api/github/repos/:owner/:repo/pulls/:number/session`

Cloud Codex's PR-session record from `github_pr_sessions` (used by the
merge dialog UI to attach state across visits).

### `GET /api/github/repos/:owner/:repo/pulls/:number/comments`

PR review-thread comments.

### `POST /api/github/repos/:owner/:repo/pulls/:number/comments`

Post a PR review-thread comment. It is mirrored into the PR session's comments.

**Body:** a new thread takes `{ body, commit_id, path, line, side? }` (`commit_id`, `path` and `line` are required; `side` defaults to `RIGHT`). A reply takes `{ body, in_reply_to }`.

### `POST /api/github/repos/:owner/:repo/pulls/:number/reviews`

Submit a PR review.

**Body:** `{ event: 'APPROVE'|'REQUEST_CHANGES'|'COMMENT', body?, comments? }`

---

## Commits, search, CI

### `GET /api/github/repos/:owner/:repo/commits`

Recent commits on a branch.

**Query params:** `?sha=main&path=docs/` (also `author`, `since`, `until`, `per_page`, `page`). The branch parameter is `sha`.

### `GET /api/github/repos/:owner/:repo/commits/:sha`

Single commit details.

### `GET /api/github/repos/:owner/:repo/commits/:sha/check-runs`

CI / check-run status for a commit (powers the `CIStatusBadge`).

### `GET /api/github/repos/:owner/:repo/search`

Code search inside a repo. Wraps the GitHub Search API.

**Query params:** `?q=<expr>&page=1`

### `GET /api/github/repos/:owner/:repo/actions/runs`

Recent Actions runs for the repo.

### `GET /api/github/repos/:owner/:repo/releases`

List releases.

### `POST /api/github/repos/:owner/:repo/releases`

Create a release.

**Body:** `{ tag_name, target_commitish?, name?, body?, draft?, prerelease? }`

---

## Issues & user search

### `GET /api/github/issues/search`

Cross-repo issue search.

**Query params:** `?q=<expr>`

### `GET /api/github/repos/:owner/:repo/issues/:number`

Single issue details.

### `POST /api/github/repos/:owner/:repo/issues`

Create an issue.

**Body:** `{ title, body, labels?, assignees? }`

### `GET /api/github/users/search`

Search GitHub users (powers `@`-mention pickers in PR reviews).

**Query params:** `?q=<expr>`

---

## Document ↔ GitHub-file linking

These routes link a single document to a GitHub file for two-way sync.

### `GET /api/github/link/:logId`

Link metadata for a document, or `null` if unlinked.

### `PUT /api/github/link/:logId`

Create or replace the link.

**Body:** `{ repo_owner, repo_name, file_path, branch, file_sha? }`

### `DELETE /api/github/link/:logId`

Remove the link.

### `GET /api/github/link/:logId/status`

Live sync state: `clean | remote_ahead | local_ahead | diverged | conflict`,
plus the last pull/push timestamps.

### `POST /api/github/link/:logId/pull`

Pull the linked file's current content into the document. Markdown is
converted to sanitized HTML.

### `POST /api/github/link/:logId/push`

Push the document's current Markdown to the linked file, either as a commit on
the link's configured branch or as a pull request.

**Body:** `{ commit_message, branch_strategy?, pr_title?, pr_body? }`. `branch_strategy` is `direct` (default) or `pr`; `pr` requires `pr_title`.

### `POST /api/github/link/:logId/resolve`

Mark a `conflict` state resolved after a manual merge.

**Body:** `{ resolved_markdown, base_sha? }`

### `GET /api/logs/by-github-ref`

Look up documents the current user can read by the GitHub embeds recorded for
them in `github_embed_refs`.

**Query params:** `?repo=owner/name&kind=code|issue|pr|file&ref=<value>`, all required.

Nothing writes `github_embed_refs` today, so this returns an empty `logs` list.

---

## Embeds

### `GET /api/github/embed/code`

Resolve an embedded code snippet to current content (used by the
`GitHubCodeEmbed` Tiptap extension).

**Query params:** `?owner=&repo=&path=&ref=&start=&end=` (`owner`, `repo` and `path` are required; `ref` defaults to `HEAD`)

---

## Archive ↔ Repository linking

Archives have their own bulk-import workflow tied to a repo `docs/` tree.

### `POST /api/github/archives/:archiveId/repos/:repoId/import`

Bulk-imports all supported files from the linked repo path as logs.
Preserves folder structure as the log tree. Each imported log is linked
back to its source file.

### `POST /api/github/archives/:archiveId/repos/:repoId/refresh`

Re-runs the import; new files become new logs, existing linked files are
left alone.

### `POST /api/github/import-to-codex`

One-shot single-file import — creates a fresh log from a GitHub file with
the link pre-populated.

**Body:** `{ owner, repo, path, ref?, archive_id, title? }`

---

## Squad ↔ GitHub team sync

### `GET /api/squads/:squadId/github-team/preview` *(requires auth + GitHub)*

Preview the membership of a GitHub team without applying changes.

### `POST /api/squads/:squadId/github-team/sync` *(requires auth + GitHub)*

Sync squad membership against a GitHub team's members.
