```
─── ◆ ─────────────────────────────────────────────────────────────────────
   API · Authentication & Accounts
─── ◆ ─────────────────────────────────────────────────────────────────────
```

# API Reference — Authentication & Accounts

All auth endpoints are mounted under `/api`. Rate limiting applies on sensitive routes (20 requests per 15-minute window per IP).

Authentication is carried as a **Bearer token** in the `Authorization` header for API calls, or the session cookie for browser redirects (e.g. OAuth callbacks): `__Host-sessionToken` on https, `sessionToken` over plain http. A lone `sessionToken` on an https instance counts only while `LEGACY_SESSION_COOKIE` is not `0`. The token is a 64-character random string returned on login.

**A write authenticated by the cookie alone needs an `Origin`.** A `POST`, `PUT`, `PATCH` or `DELETE` under `/api` that carries a session cookie and no bearer token is refused with `403` `{ success: false, message: "Cross-origin request refused" }` unless its `Origin` header is the app's own origin, `APP_URL`'s, or `CORS_ORIGIN`. Browsers send `Origin` on every same-origin write; a script should use the bearer header.

---

## Public Endpoints

These endpoints do not require a session token.

---

### `POST /api/create-account`

Create a new user account. Requires a valid invitation token — Cloud Codex does not allow open registration.

**Body**

```json
{
  "username": "alice",
  "password": "Str0ng!Pass",
  "email": "alice@example.com",
  "inviteToken": "<token from invitation email>"
}
```

**Password rules:** Min 8 characters, must include uppercase, lowercase, digit, and special character.

**Responses**

| Status | Meaning |
|--------|---------|
| `201`  | Account created. Returns `{ token, user: { id, name } }` |
| `400`  | Missing fields, invalid username/email/password, or bad/expired invitation token |
| `409`  | Username or email already taken |

On success a session is automatically created and the token is returned.

---

### `GET /api/check-username/:username`

Check whether a username is available (before submitting the full sign-up form).

**Response:** `{ available: boolean, message: string }`

---

### `POST /api/login`

Authenticate with username and password.

**Body:** `{ username, password }`

**Responses**

| Status | Meaning |
|--------|---------|
| `200`  | `{ success: true, token, user }` — login complete |
| `200`  | `{ success: true, requires_2fa: true, method: 'email'\|'totp', twoFactorToken }`, 2FA step required |
| `401`  | Invalid credentials (message is intentionally vague) |
| `503`  | `{ success: false, message }`, the account uses **email** 2FA and mail is disabled on this instance |

When 2FA is required, pass the returned `twoFactorToken` to the appropriate `/api/2fa/*` endpoint.

The `503` case is a deliberate refusal, not a fallback: no `twoFactorToken` is
issued and no code row is written, because a challenge whose code cannot be
delivered is a lockout dressed up as a prompt. The password check still runs
first, so this reveals nothing to a caller without valid credentials, and it
grants nothing: the account stays locked until an administrator restores mail.
TOTP accounts are unaffected and log in normally.

---

### `POST /api/forgot-password`

Request a password reset link. Sends an email to the account address if it exists.

**Body:** `{ email }`

Always returns `200` (success: true) regardless of whether the email matched, to prevent user enumeration.

---

### `POST /api/reset-password`

Consume a reset token and set a new password.

**Body:** `{ token, password }`

**Responses:** `200` on success, `400` for invalid/used/expired token or bad password.

---

### `POST /api/validate-session`

Check a session token and return its user. The web client calls it at startup.

**Body:** `{ token, legacyCookie? }`

**Response:** `{ valid: true, user }` or `{ valid: false }`; `400` without a token.

`legacyCookie: true` says the token came from a lone legacy `sessionToken` cookie that the client wants to move to `__Host-sessionToken`. With `LEGACY_SESSION_COOKIE=0` the answer is then `{ valid: false }` without a lookup, because such a cookie authenticates nobody on that instance.

---

### `GET /api/invite/validate/:token`

Validate an invitation token before showing the sign-up form.

**Response:** `{ valid: boolean, email }` — returns the target email so the form can pre-fill it.

---

## Two-Factor Authentication

Local 2FA guards password sign-in. Google sign-in does not ask for the code:
it refuses to link an account with 2FA on by its email
(`/?oauth_error=two_factor_enabled`), and a Google account that is already
linked signs in through Google's own sign-in, its MFA included, even if 2FA
was turned on after linking. See `GET /api/oauth/google/callback` in
`docs/api/oauth-github.md`.

---

### `POST /api/2fa/verify`

Finish a 2FA login. One route serves both methods: the server reads the account's `two_factor_method` and checks an emailed code or a TOTP code accordingly.

**Body:** `{ twoFactorToken, code }`

**Response:** `{ success: true, token, user }`, a full session.

---

### `POST /api/2fa/enable` *(requires auth)*

Enable two-factor authentication for the current user.

**Body:** `{ method: 'email' | 'totp' }`

- `method: 'email'` — enables email-based 2FA immediately.
  **Response:** `{ success: true, message }`.
  If mail is disabled on this instance, returns `400 { success: false, message }`
  instead (email 2FA would be a lockout with no inbox to receive the login code).
- `method: 'totp'` — generates a TOTP secret and QR code, stores the secret
  pending confirmation, and creates a setup token. The user must then call
  `POST /api/2fa/totp/confirm` with that token and a code from their app.
  - If mail is enabled, the QR code is emailed to the user's address.
    **Response:** `{ success: true, message, setupToken }`.
  - If mail is disabled, the setup material is returned inline instead of
    emailed. **Response:** `{ success: true, message, setupToken, qr_data_url, secret }`,
    where `qr_data_url` is the QR code as a base64 PNG data URL and `secret` is
    the base32 TOTP secret for manual entry.

---

### `POST /api/2fa/totp/confirm` *(requires auth)*

Confirm a TOTP code to complete TOTP setup. Activates TOTP 2FA on the account.

**Body:** `{ setupToken, code }`

---

### `POST /api/2fa/disable` *(requires auth)*

Begin disabling two-factor authentication. Emails a 6-digit verification code
and returns a `confirmToken`; the caller completes the change with
`POST /api/2fa/disable/confirm`. This is a two-step flow for **both** methods:
the confirmation code travels by email whether the account uses email 2FA or
TOTP.

**Body:** none

**Responses**

| Status | Meaning |
|--------|---------|
| `200`  | `{ success: true, confirmToken, message }`, code sent, confirm next |
| `200`  | `{ success: true, message }` (no `confirmToken`), 2FA was already off, nothing to do |
| `401`  | Not authenticated |
| `503`  | `{ success: false, message }`, mail is disabled on this instance |

The `503` applies to email and TOTP accounts alike, since neither can receive
the confirmation code. Nothing is minted on that path: no `confirmToken` and no
code row, so the API never claims a code was sent when none was. An
administrator clears a resulting lockout with
`POST /api/admin/users/:id/2fa/reset` (see `docs/api/admin.md`); restoring mail
also works, but is not required.

---

### `POST /api/2fa/disable/confirm` *(requires auth)*

Complete the disable started by `POST /api/2fa/disable`. Validates the
`confirmToken` and the emailed code, then sets `two_factor_method = 'none'` and
clears any stored TOTP secret.

**Body:** `{ confirmToken, code }`

**Responses**

| Status | Meaning |
|--------|---------|
| `200`  | `{ success: true, message }`, 2FA disabled |
| `400`  | `confirmToken` or `code` missing |
| `401`  | Token expired, already used, belongs to another user, or the code is invalid/expired |

---

## Authenticated Account Endpoints

---

### `GET /api/2fa/status` *(requires auth)*

**Response:** `{ success: true, method, enabled, managed_by }`. `managed_by` is `'oidc'` for a session that signed in through OIDC (the issuer owns the second factor) and `null` otherwise.

---

### `POST /api/get-user`

The current user's profile. Authenticated by the `token` and `userId` in the body, which must belong together.

**Body:** `{ token, userId }`

**Response:** `{ success: true, user: { id, name, email, avatar_url, is_admin }, permissions: { create_squad, create_archive, create_log } }`

---

### `GET /api/permissions` *(requires auth)*

The caller's global permission flags: `{ success: true, permissions }`. `GET /api/permissions/:userId` reads a user's flags: yourself, admins, or the owner of a workspace holding a squad that user belongs to. `PUT /api/permissions/:userId` sets them and is admins only, because the flags apply across the whole instance.

---

### `POST /api/update-account`

Update the current user's username, email, and/or password. Authenticated by
the session `token` and `userId` in the body, which must belong together.
Rate-limited with the sign-in endpoints (20 requests per 15 minutes per IP).

**Body:** `{ token, userId, name?, email?, password?, currentPassword? }`

Only the fields sent are considered, and an `email` equal to the address on
file is not a change. A **name** change needs nothing more. An **email or
password** change also needs `currentPassword`, the account's current password,
checked the way `POST /api/login` checks it. Nothing is written unless every
check passes.

After an email or password change **every session of the user is deleted,
including the caller's**, and the response carries a freshly generated session
token. Store it the way a sign-in token is stored (the web client writes the
session cookie); the old token is dead. An email change also sends a
notice to the old address when mail is enabled.

An account with **no password** (created by an external sign-in) cannot supply
`currentPassword`. Its email change is confirmed by a 6-digit code sent to the
account's **current** address, completed with
`POST /api/update-account/confirm-email`; it can set a first password only
through `POST /api/forgot-password`.

**Responses**

| Status | Meaning |
|--------|---------|
| `200`  | `{ success: true }`, a name-only change (or nothing that differs from what is on file) |
| `200`  | `{ success: true, token }`, an email or password change; `token` replaces the caller's session |
| `200`  | `{ success: true, requires_email_code: true, confirmToken, message }`, an email change on an account with no password: a code went to the current address and nothing has changed yet (a name change sent alongside has been applied) |
| `400`  | `token` or `userId` missing or invalid; no field sent; an invalid username, email or password (`failures` lists the password rules missed); `currentPassword` missing for an email or password change; a password change on an account with no password |
| `401`  | the session does not belong to `userId`, or `currentPassword` is wrong |
| `409`  | the username or email belongs to another account |
| `500`  | the confirmation code email could not be sent (nothing changed) |
| `503`  | an email change on an account with no password while mail is disabled: `This account has no password, so an email change is confirmed with a code sent to your current address, and this instance cannot send email. Ask your administrator to change it.` |

The `401` for a wrong current password is `{ success: false, message: "Your current password is incorrect." }`; the `400` for a missing one is `Enter your current password to change your email or password.`

---

### `POST /api/update-account/confirm-email` *(requires auth)*

Completes an email change that `POST /api/update-account` started with a code.
Applies the address the `confirmToken` was minted for (the body cannot choose
another), then deletes every session of the user and returns a fresh token, as
update-account does, and sends a notice to the old address when mail is
enabled. Shares the sign-in rate limit.

**Body:** `{ confirmToken, code }`

**Responses**

| Status | Meaning |
|--------|---------|
| `200`  | `{ success: true, token, email, message }`; `token` replaces the caller's session |
| `400`  | `confirmToken` or `code` missing |
| `401`  | not signed in; the token is unknown, used, expired, minted by another flow or for another user (`This email change has expired. Start it again.`); or the code is wrong or expired |
| `409`  | another account took the address after the code was sent |

Codes and tokens last 10 minutes. Starting a new email change invalidates any
earlier unused code and email-change token for the account.

---

### `POST /api/logout`

Invalidate the current session, deleting its `sessions` row.

The token is read from the `Authorization: Bearer` header, then the
session cookie, then `req.body.token`. A cookie-only logout needs an accepted
`Origin` (see the top of this page). A request carrying none of those
gets a 400, and so does a `req.body.token` that is not a string; an unknown
token succeeds and deletes nothing.

Every sign-in is its own session, so this signs out only the device that sent
it; the account's other devices stay signed in.

---

## First-Run / Onboarding

### `GET /api/first-run` *(requires auth)*

Whether the current user still needs the first-run welcome, and what it
should point at. Costs exactly one query once a user has completed it.

**Response**, if already onboarded (`users.onboarded_at` set):
`{ success: true, needsOnboarding: false, isAdmin }`.

**Response**, if not yet onboarded:

```json
{
  "success": true,
  "needsOnboarding": true,
  "isAdmin": false,
  "squad": { "id": 1, "name": "Engineering" },
  "archive": { "id": 4, "name": "Getting Started" },
  "log": { "id": 9, "title": "Welcome" },
  "pendingSquadInvites": 0
}
```

`squad`, `archive` and `log` are each `null` when the user has none reachable
yet (for example, an invitation with no squad attached). `archive` is
resolved through the shared read-access fragment, preferring the user's own
squad but not restricted to it, and explicitly excludes `system` archives so
the hidden GitHub PR-session archive can never surface here. See
[`../maps/access-control.md`](../maps/access-control.md).

---

### `POST /api/first-run/complete` *(requires auth)*

Marks the welcome as seen. Idempotent: stamps `users.onboarded_at = NOW()`
only if it is still `NULL`, so a second call from another open tab succeeds
without changing anything.

**Response:** `{ success: true }`

---

## User Search

### `GET /api/users/search?q=<query>`

Search for users by name or email (for invite and mention dialogs). Minimum two
characters. Rate-limited to 60 requests per 15 minutes per IP.

**Scoped to the caller's workspaces.** An admin sees every account. Every other
caller sees four sets unioned: themselves; users who share a workspace with them
(a workspace the caller owns, or one holding a squad the caller belongs to); the
owners of those workspaces; and, only if the caller can actually invite anyone,
every account that holds no `squad_members` row at all.

That fourth disjunct is the invite flow's escape hatch and a signed-off
trade-off, not an oversight. Every account starts with no squad membership:
Google SSO auto-provisioning and an admin invitation with no squad both write
the `users` row and nothing else, so scoping on shared membership alone left
such an account unaddable by anyone but a platform admin, with an empty invite
picker as the only symptom. Stated plainly, the cost is that **any account
holding `role IN ('owner','admin')` or `can_manage_members` on any squad, in
any workspace, or owning any workspace of its own, can retrieve the name and
email of every account on the install that has no `squad_members` row**,
including accounts that share no workspace with them at all. A caller who owns
no workspace, belongs to no squad and can invite nobody still finds only
themselves.

**Response:** `{ success: true, users: [{ id, name, email, avatar_url }] }`
