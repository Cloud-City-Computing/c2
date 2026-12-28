```
─── ◆ ─────────────────────────────────────────────────────────────────────
   API · Workspaces, Squads & Archives
─── ◆ ─────────────────────────────────────────────────────────────────────
```

# API Reference — Workspaces, Squads & Archives

These endpoints manage the organizational hierarchy: **Workspaces → Squads → Archives**. All require authentication.

---

## Workspaces

Workspaces are top-level containers owned by a single user (`workspaces.owner_id`, a `users` foreign key). Only admins can create workspaces. List responses still return the owner as an email string for display, resolved by joining `users`.

---

### `GET /api/workspaces`

List workspaces the current user has access to. Admins see all workspaces. Regular users see workspaces where they are the owner, a squad creator, a squad member, or have access to an archive.

**Response:** `{ success: true, workspaces: [{ id, name, owner, created_at }] }`

---

### `POST /api/workspaces` *(admin only)*

Create a new workspace.

**Body**

```json
{
  "name": "Acme Corp",
  "squadName": "Engineering",   // optional — creates a squad in one step
  "archiveName": "Platform API" // optional — creates an archive if squadName given
}
```

**Response:** `{ success: true, workspaceId, squadId, archiveId }`

---

### `PUT /api/workspaces/:id`

Rename a workspace. Only the workspace owner (or admin) can do this.

**Body:** `{ name }`

---

### `DELETE /api/workspaces/:id`

Delete a workspace. Cascades to all squads, archives, and documents inside it. Owner or admin only.

---

## Squads

Squads are teams inside a workspace. They own archives and have a member roster.

---

### `GET /api/workspaces/:workspaceId/squads`

List all squads within a workspace. User must have some form of access to the workspace (ownership, membership, or archive access).

**Response:** `{ success: true, squads: [{ id, name, created_at, created_by }] }`

---

### `POST /api/workspaces/:workspaceId/squads`

Create a squad. Requires the `create_squad` permission **and** membership of the
workspace, or workspace ownership, or admin. Membership means owning the
workspace or belonging to one of its squads.

A caller who is neither returns `404` with the same body as a workspace that
does not exist, so the route cannot be used to enumerate workspaces. A workspace
whose owner account was deleted is not a public workspace: membership is still
required.

**Body**

```json
{
  "name": "Backend",
  "archiveName": "API Docs" // optional
}
```

The creator is automatically added as a squad owner. If the workspace is owned by a different user, that owner is also added as a squad owner.

**Response:** `{ success: true, squadId, archiveId }`

---

### `PUT /api/squads/:id`

Rename a squad. Squad creator or workspace owner only.

**Body:** `{ name }`

---

### `DELETE /api/squads/:id`

Delete a squad. Cascades to all associated archives and documents. Squad creator or workspace owner only.

---

> **Removed 2026-08-09:** `GET` and `PUT /api/squads/:id/permissions`. They
> read and wrote a `squad_permissions` table that no permission check ever
> consulted, so the values persisted and changed nothing. Per-member
> `can_create_log` / `can_create_archive` on squad membership are the enforced
> equivalents. See `docs/maps/open-questions.md` A3.

---

## Squad Members

---

### `GET /api/squads/:id/members`

List all members of a squad (their permissions and roles). Accessible to workspace owners, squad creators, and current squad members.

**Response:** `{ success: true, members: [{ id, user_id, name, email, role, can_read, can_write, can_create_log, can_create_archive, can_manage_members, can_delete_version, can_publish, joined_at }] }`

---

### `POST /api/squads/:id/members/invite`

Invite a user to the squad by their user ID. Creates a `squad_invitations` record and sends a notification email.

**Body**

```json
{
  "userId": 42,
  "role": "member",
  "can_read": true,
  "can_write": true,
  "can_create_log": false,
  "can_create_archive": false,
  "can_manage_members": false,
  "can_delete_version": false,
  "can_publish": false
}
```

Only workspace owners and squad creators can grant `can_manage_members` or invite as `admin`.

---

### `GET /api/squads/:id/invitations`

List pending invitations for a squad. Requires squad management access.

**Response:** `{ success: true, invitations }`

---

### `GET /api/invitations`

The caller's own pending squad invitations.

**Response:** `{ success: true, invitations }`

---

### `POST /api/invitations/:id/accept` and `POST /api/invitations/:id/decline`

Answer a squad invitation. Only the invited user can. On accept, the user is added to `squad_members` with the role and permissions in the invitation.

---

### `DELETE /api/invitations/:id`

Cancel a pending invitation. Requires squad management access.

---

### `PUT /api/squads/:id/members/:userId`

Update a member's permission flags or role. `:userId` is the member's user id, not the membership row id. Requires squad management access. A squad owner cannot be modified, and you cannot modify yourself.

**Body:** Any combination of the boolean permission flags or `role`.

---

### `DELETE /api/squads/:id/members/:userId`

Remove a member from the squad. `:userId` is the user id. Requires management access; cannot remove squad owners.

---

## Archives

Archives are document collections inside a squad. Access is controlled by layered JSON arrays on the archive itself (see [Access Control](../access-control.md)).

---

### `GET /api/archives`

List all archives the current user has read access to (across all workspaces and squads).

**Response:** `{ success: true, archives: [{ id, name, created_at, created_by, squad_name, squad_id, workspace_id, workspace_name }] }`

---

### `GET /api/archives/:archiveId/logs`

Get the full document tree for an archive (nested by `parent_id`).

**Response:** `{ success: true, logs: [ /* nested tree */ ] }`

Each node has: `{ id, title, parent_id, version, created_at, updated_at, created_by, archive_id, gh_owner, gh_repo, gh_path, gh_branch, children: [] }`

---

### `POST /api/archives`

Create a new archive. Requires the `create_archive` permission, and when
`squad_id` is supplied the caller must also be inside that squad's workspace.
The permission means "may create an archive", not "may create one in any squad".
A squad that belongs to no workspace has no tenant to check against and is
refused for everyone but an admin.

**Body:** `{ name, squad_id? }`

The creator is automatically added to `read_access` and `write_access`.

**Response:** `{ success: true, archiveId }`

---

### `PUT /api/archives/:id`

Rename an archive. Requires write access to the archive.

**Body:** `{ name }`

---

### `DELETE /api/archives/:id`

Delete an archive and all its documents. Requires archive ownership (creator, squad owner, or workspace owner).

Records an `archive.delete` activity event in the archive's workspace and
squad, read before the row is deleted. An archive with no owning squad has no
workspace, so its delete is not recorded.

---

### `GET /api/archives/:id/access`

Get the current access configuration: which users and squads have read/write access, and whether workspace-level access is enabled.

Requires read access to view. Returns explicit user grants, squad grants, workspace flags, and the inherited squad member list.

---

### `POST /api/archives/:id/access`

Add or remove an access grant. Requires archive ownership.

On `add`, the grantee must be inside the archive's workspace: for a `userId`,
the workspace owner or a member of one of its squads; for a `squadId`, a squad
of that same workspace. Otherwise `403`. An archive with no owning squad at all
has no workspace, so no boundary is applied. An archive whose squad exists but
has no workspace (an orphaned squad) fails closed: the check runs and every
grantee is refused, because an orphaned squad has no tenant to be inside of.

`remove` is deliberately not gated this way, so grants that predate the check
can still be revoked. The Manage Archive Access UI reaches it from the grant
rows returned by `GET /api/archives/:id/access`, not from the workspace-scoped
user search, which cannot return a grantee outside the tenant.

**`remove` clears the explicit grant, which is not the same as clearing the
user's access.** The explicit ACL entry is one of seven clauses in
`readAccessWhere` / `writeAccessWhere`. If the grantee is also in the owning
squad, in a granted squad, or covered by the workspace-wide flag, they keep the
archive after the removal. `GET /api/archives/:id/access` returns
`owner_squad_members`, `granted_squad_user_ids` and `read_workspace` /
`write_workspace` so a caller can tell the two cases apart; the UI uses them to
label such a row **Remove Grant** rather than Revoke.

**Body (user grant):**
```json
{ "userId": 5, "accessType": "read", "action": "add" }
```

**Body (squad grant):**
```json
{ "squadId": 2, "accessType": "write", "action": "remove" }
```

**Body (workspace-wide):**
```json
{ "workspace": true, "accessType": "read", "action": "add" }
```

Exactly one of `userId`, `squadId`, or `workspace: true` must be provided.

---

## Archive ↔ GitHub Repository Links

Archives can be linked to one or more GitHub repositories. The links are
used by the GitHub bulk-import workflow (see
[oauth-github.md](./oauth-github.md)) and by the document-link UI to scope
which repos the user picks from when linking a single doc.

### `GET /api/archives/:archiveId/repos` *(read access required)*

List repos linked to an archive.

**Response:** `{ success: true, repos: [{ id, repo_full_name, repo_owner, repo_name, default_branch, docs_path, auto_link_imports, linked_at, linked_by_name }] }`

### `POST /api/archives/:archiveId/repos` *(archive ownership required)*

Link a GitHub repository to the archive.

**Body:** `{ repoFullName: "owner/repo-name", repoOwner: "owner", repoName: "repo-name", defaultBranch?, docsPath?, autoLinkImports? }`

The first three are all required. `defaultBranch` defaults to `main`, `docsPath` to `docs`, and `autoLinkImports` to `true`.

**Response:** `201` with `{ success: true, repoLinkId }`; `409` if the repo is already linked.

### `DELETE /api/archives/:archiveId/repos/:repoId` *(archive ownership required)*

Remove a repository link.
