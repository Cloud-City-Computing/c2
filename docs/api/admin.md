```
─── ◆ ─────────────────────────────────────────────────────────────────────
   API · Admin Panel
─── ◆ ─────────────────────────────────────────────────────────────────────
```

# API Reference — Admin Panel

All endpoints in this section require both authentication (`requireAuth`) and super-admin status (`requireAdmin`). Regular users receive `403 Forbidden`.

The admin panel provides system-level management: user lifecycle, workspace oversight, invitations, permissions, live server telemetry, and outbound webhook subscriptions.

---

## Status Check

### `GET /api/admin/status`

Returns whether the currently authenticated user is an admin. Safe to call for any authenticated user.

**Response:** `{ success: true, isAdmin: boolean }`

---

## Workspace Management

### `GET /api/admin/workspaces`

List all workspaces in the system with aggregate statistics.

**Response**

```json
{
  "success": true,
  "workspaces": [
    {
      "id": 1,
      "name": "Acme Corp",
      "owner": "alice@acme.com",
      "created_at": "...",
      "squad_count": 3,
      "member_count": 12
    }
  ]
}
```

---

### `POST /api/admin/workspaces`

Create a workspace and assign it to any registered user by email.

**Body**

```json
{
  "name": "New Corp",
  "ownerEmail": "bob@example.com",
  "squadName": "Engineering",      // optional
  "archiveName": "API Docs"        // optional, requires squadName
}
```

The specified owner must already have a user account.

**Response:** `{ success: true, workspaceId, squadId, archiveId }`

---

### `DELETE /api/admin/workspaces/:id`

Delete a workspace and all of its contents (squads, archives, documents). **Irreversible.**

---

## User Management

### `GET /api/admin/users`

List all registered users. `has_totp_secret` is derived (`totp_secret IS NOT
NULL`) and never carries the secret itself: it tells the admin console
whether a user has an unconfirmed authenticator-app setup so the Reset 2FA
button is reachable even while `two_factor_method` is still `'none'`.

**Response**

```json
{
  "success": true,
  "users": [
    {
      "id": 2,
      "name": "bob",
      "email": "bob@example.com",
      "avatar_url": "/avatars/bob.jpg",
      "is_admin": false,
      "created_at": "...",
      "two_factor_method": "none",
      "has_totp_secret": false,
      "squad_count": 2
    }
  ]
}
```

---

### `DELETE /api/admin/users/:id`

Delete a user account. Cannot delete your own account or another admin account.

---

### `GET /api/admin/users/:id/permissions`

Get the global permission flags for a user (`create_squad`, `create_archive`, `create_log`).

---

### `PUT /api/admin/users/:id/permissions`

Update global permission flags for a user. A flag left out is saved as false.

**Body:** `{ create_squad?, create_archive?, create_log? }`

`PUT /api/permissions/:userId` is the partial form (admins only too): it changes only the flags sent.

---

### `POST /api/admin/users/:id/2fa/reset`

Clear a user's two-factor enrolment. The recovery path for a locked-out
account: every 2FA code (login for email 2FA, disable-confirmation for
either method) travels by email, so on a mail-less instance a user with
email 2FA cannot log in, disable 2FA, or reset their password. This is the
only self-service-free repair short of editing the database directly.

Clears everything that keeps the account enrolled or mid-flow:
- `users.two_factor_method` back to `'none'` and `users.totp_secret` to `NULL`.
- All `two_factor_codes` rows for the user (login and disable-confirmation codes).
- Unused `password_reset_tokens` rows for the user. `POST /2fa/enable` and
  `POST /2fa/disable` both reuse this table for their short-lived
  `setupToken`/`confirmToken` (there is no dedicated table), so this is
  also where an abandoned setup or disable confirmation lingers.

Always clears state, even if `two_factor_method` is already `'none'`: a
user can have an unconfirmed `totp_secret` written by `/2fa/enable` without
the method ever having changed.

Notifies the affected user in-app (`services/notifications.js`,
type `admin_2fa_reset`) so they know their 2FA was reset if they didn't
expect it; self-suppressed when an admin resets their own account. The
email leg of that notification is a no-op (no `email-templates.js`
builder for the type) by design, since the in-app inbox is the channel
this recovery path exists to not depend on mail for.

**Response:** `{ success: true, message }`; `404` if the user does not exist.

---

## Invitations

New users require an admin-issued invitation to register. Invitations expire after 7 days.

### `GET /api/admin/invitations`

List all invitations (pending and accepted).

**Response:** `{ success: true, invitations: [{ id, email, accepted, created_at, expires_at, invited_by_name }] }`

---

### `POST /api/admin/invitations`

Invite a new user. The email must not belong to an existing account or an existing pending invitation.

**Body:** `{ email, squadId?, role?, permissions? }`

`squadId`, `role` and `permissions` are all optional; omitting them behaves
exactly as a plain email-only invitation always has. When `squadId` is set,
the invited user joins that squad automatically the moment they create their
account, no separate squad invitation to accept. `role` defaults to
`member` (`member` | `admin` | `owner`). `permissions` is an object keyed by
the same seven flags as squad membership
(`can_read`, `can_write`, `can_create_log`, `can_create_archive`,
`can_manage_members`, `can_delete_version`, `can_publish`); `can_read`
defaults to `true` and every other flag defaults to `false`, matching
`squad_invitations`.

The invitation is always created and its signup link (a `?invite=<token>` query
parameter the sign-up form reads) is always returned in the response, so the
link is usable even when no mail is sent. Email delivery is best-effort:
if the instance has no mail server configured, sending is skipped; if
sending fails, the failure is logged and does not fail the request.

**Response:** `201` with
`{ success: true, message, signup_url, emailed }` on success (`emailed` is
`true` only if the invitation email was actually sent); `409` if already
invited/registered.

---

### `DELETE /api/admin/invitations/:id`

Revoke/cancel an invitation.

---

## Server Telemetry

### `GET /api/admin/presence`

Returns who is connected to the collaborative editing service and what they are editing.

**Response**

```json
{
  "success": true,
  "activeDocCount": 1,
  "onlineUsers": [
    {
      "id": 1,
      "name": "alice",
      "avatar_url": "/avatars/1.webp",
      "editing": [{ "logId": 42, "title": "Incident Runbook", "archive_name": "Ops Runbooks" }]
    }
  ],
  "sessions": {
    "42": {
      "title": "Incident Runbook",
      "archive_name": "Ops Runbooks",
      "archive_id": 7,
      "users": [{ "id": 1, "name": "alice", "color": "#4a90e2", "avatar_url": "/avatars/1.webp" }]
    }
  }
}
```

### `GET /api/admin/stats`

`{ success: true, stats }` with `userCount`, `workspaceCount`, `squadCount`, `archiveCount`, `logCount`, `pendingInviteCount`, `onlineUserCount` and `activeDocCount`.

---

## Admin Flag and Squads

### `PUT /api/admin/users/:id/admin`

**Body:** `{ is_admin }`. Grants or revokes the admin flag. `400` for your own account.

### `GET /api/admin/squads`

Every squad with its workspace, creator, `member_count` and `archive_count`.

### `GET /api/admin/squads/:id/members`

**Response:** `{ success: true, squad, members }`, where `squad` is the squad's name.

### `PUT /api/admin/squads/:id/members/:userId`

**Body:** any of `role` (`member`, `admin`, `owner`) and the seven permission flags.

### `DELETE /api/admin/squads/:id/members/:userId`

Remove a member from a squad.

---

## Webhooks

Outbound webhook subscriptions: which receivers are told about document and archive changes. The events, their envelope and their signature are in [webhooks.md](webhooks.md). A subscription's secret is generated by the server and returned **once**, on creation or rotation; no list, response or error carries it again, only `secret_fingerprint`, the first 8 hex characters of its SHA-256. Every write refreshes the in-process subscription cache at once.

Every subscription here is an admin subscription (`"source": "admin"`). The subscription that the server environment used to declare (`WEBHOOK_URL`, `WEBHOOK_SECRET`, `WEBHOOK_WORKSPACE_ID`) was removed in 0.15.0; an admin recreates it here. Routes that take a subscription id answer `404` for an id that is not an admin subscription.

**Stored secrets.** An admin-created subscription's secret is stored in the database in plaintext, so whoever holds a database dump can sign events to that one receiver.

**The console.** Admin, then Webhooks, is a panel over these routes (`src/components/WebhooksPanel.jsx`). A subscription whose receiver keeps failing is labelled Stalled, with the failed attempts in a row, the receiver's last answer and the next try. A `401` or `403` from the receiver means it rejected the signature: a stalled subscription stays stalled until its secret is fixed or its head expires at 72 hours. Rotating a secret shows the new one once, and the list never carries it.

### `GET /api/admin/webhooks`

**Response**

```json
{
  "success": true,
  "webhooks": [
    {
      "id": 4,
      "url": "https://receiver.example.com/codex/events",
      "source": "admin",
      "managed": false,
      "enabled": true,
      "event_types": ["log.rename", "log.delete"],
      "workspace_id": 3,
      "disabled_reason": null,
      "consecutive_failures": 0,
      "paused_until": null,
      "created_by": 1,
      "created_at": "...",
      "secret_fingerprint": "1a2b3c4d"
    }
  ]
}
```

`event_types: null` means every emitted type; `workspace_id: null` means every workspace.

---

### `POST /api/admin/webhooks`

An instance holds at most **50** webhook subscriptions. A create past that answers `409`, and the count check is part of the insert, so two creates cannot both pass it.

**Body**

```json
{
  "url": "https://receiver.example.com/codex/events",
  "event_types": ["log.rename", "log.delete"],   // optional, a non-empty list of emitted types
  "workspace_id": 3                               // optional, an existing workspace
}
```

The URL passes the SSRF guard first: `https` (plain `http` only outside production), no user name or password in it, and every address its host resolves to must be public. Loopback and private addresses are refused unless the instance sets `WEBHOOK_ALLOW_PRIVATE_TARGETS=1`; link-local and cloud-metadata addresses (`169.254.0.0/16`, `fe80::/10`) and the IPv6 transition prefixes 6to4, Teredo and local-use NAT64 are refused always. A URL longer than 2,048 characters once normalised is refused too. A refusal is `400` with a sentence saying why.

**Response** `201`: `{ success: true, webhook: { ...as listed }, secret: "<64 hex characters>" }`. Store the secret now: it is not shown again. `400` for a missing or refused URL, an unknown event type, or a `workspace_id` that names no workspace.

---

### `POST /api/admin/webhooks/:id/rotate`

A new secret replaces the old one at once, so the receiver must switch to it.

**Response:** `{ success: true, secret: "<64 hex characters>", secret_fingerprint }`. `404` for no such admin subscription.

---

### `PATCH /api/admin/webhooks/:id`

**Body:** `{ "enabled": true }` or `{ "enabled": false }`. Re-enabling clears `consecutive_failures`, `paused_until` and `disabled_reason`; disabling sets `disabled_reason` to `Disabled by an administrator`.

**Response:** `{ success: true, webhook: { ...as listed } }`. `400` unless `enabled` is a boolean, `404` for no such admin subscription.

---

### `DELETE /api/admin/webhooks/:id`

Deletes the subscription and every delivery queued for it.

**Response:** `{ success: true }`. `404` for no such admin subscription.

### `GET /api/admin/webhooks/:id/deliveries`

The last 50 deliveries of one subscription, newest first. Each has `id`, `event_id`, `type`, `status` (`pending`, `delivered` or `dead`), `attempts` (failed sends so far), `last_status`, `last_error`, `delivered_at`, `created_at`, `occurred_at` (the event's time) and `expired`. The times are ISO 8601 in UTC, with milliseconds. `expired` is `true` when the event is older than 72 hours, the same test the redeliver route applies. The event body is never returned.

**Response:** `{ success: true, deliveries: [...] }`. `404` for no such admin subscription, `400` for a bad id.

### `POST /api/admin/webhooks/deliveries/:id/redeliver`

Returns a dead-lettered delivery to `pending` with its attempts reset to 0. The delivery is then sent in order, so a redelivered older event goes ahead of newer ones for its subscription.

**Response:** `{ success: true, id }`. `409` if the delivery is not dead, `409` with a reason if its event is older than 72 hours (redelivering it would expire it again at once), `404` for no such delivery, or one of a subscription that is not an admin subscription, `400` for a bad id.

---

## Admin Super User Bootstrap

On server startup, `ensureAdminUser()` reads `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and `ADMIN_EMAIL` from environment variables. When no account has that name or that email it creates the admin. When the matching account is already an admin it syncs it: the admin's email and password are always controlled by the `.env` file and are re-applied on every restart. When a matching account is **not** an admin it refuses and changes nothing: the sync never promotes (GHSA-w8q3-r34w-3pjh), it logs one line naming the account, and it returns `null`. Each boot logs one `admin sync:` line saying which of the three happened, never the password. What an operator does about a refusal is in [deployment.md, The boot admin](../deployment.md#the-boot-admin).

Right after, `bootstrapInstance(adminId)` (a no-op when the sync refused) seeds a starter workspace: a workspace owned by the admin's user id, a "General" squad with the admin as its owner member, a "Getting Started" archive, and a "Welcome to Cloud Codex" document. All five writes share one transaction, so a failure partway leaves nothing behind.

It runs only when the database holds **no workspaces, archives or logs at all**. Workspaces alone are not a safe guard: deleting the last workspace leaves orphaned archives and logs behind (`archives.squad_id` is `ON DELETE SET NULL`), and seeding alongside those would drop a second "Getting Started" onto a populated install. So it no-ops on every later boot, and an install with any content is never touched. A failed seed is logged, not fatal: the instance comes up empty and the next restart retries.
