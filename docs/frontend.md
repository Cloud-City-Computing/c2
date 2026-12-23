```
╔════════════════════════════════════════════════════════════════════════════╗
║                                                                            ║
║   FRONTEND ARCHITECTURE                                                    ║
║   React 19 + Tiptap + Yjs, served from the same Node process as the API.   ║
║                                                                            ║
╚════════════════════════════════════════════════════════════════════════════╝
```

# Frontend Architecture

Cloud Codex uses **React 19** with **Vite 7** as the build tool. The frontend
is served by the same Node process as the API via
[vite-express](https://github.com/szymmis/vite-express) — no separate frontend
server in development or production.

---

## Tech Stack

| Concern            | Library / Tool                          |
|--------------------|-----------------------------------------|
| UI framework       | React 19                                |
| Routing            | React Router v7                         |
| Rich text editor   | [Tiptap](https://tiptap.dev/) v3        |
| Real-time collab   | Yjs + `@tiptap/extension-collaboration` |
| Build tool         | Vite 7                                  |
| Serving (dev+prod) | vite-express                            |
| Code highlighting  | lowlight (via Tiptap extension)         |
| Markdown import    | marked                                  |
| Markdown export    | Turndown                                |

---

## Routing

Routes are defined in `src/App.jsx`. Heavy pages are **code-split and
lazy-loaded** to keep the initial bundle small (the editor page alone pulls
in Tiptap, Yjs, lowlight, etc.).

```
   /
   ├── /                                       HomePage
   ├── /reset-password                         ResetPasswordPage
   │
   ├── /editor/:logId                          Editor    (mobile-guarded)
   │
   ├── /archives                               ArchivesPage
   ├── /archives/:archiveId                    ArchivesPage
   ├── /archives/:archiveId/doc                ArchiveView
   ├── /archives/:archiveId/doc/:logId         ArchiveView
   │
   ├── /workspaces                             WorkspacesPage
   ├── /workspaces/:workspaceId                WorkspacesPage
   │
   ├── /github                                 GitHubPage
   ├── /github/:owner/:repo                    GitHubPage
   │
   ├── /admin                                  AdminPage
   │
   ├── /notifications                          NotificationsPage
   ├── /notifications/preferences              NotificationPreferences
   │
   ├── /activity                               WorkspaceActivity
   ├── /activity/workspace/:workspaceId        WorkspaceActivity
   │
   ├── /account                                AccountSettings
   ├── /settings                               → /account (redirect)
   │
   ├── /404                                    NotFoundPage (src/pages/NotFoundPage.jsx)
   └── *                                       → /404
```

---

## Pages

### `HomePage`
The initial landing page. Shows the login form (`Login` component) when
unauthenticated, and the browse view (`ExploreBrowser`) when logged in. Search is
the sidebar's "Search or jump to" palette (`SearchPalette`, Ctrl K), on every signed-in page.

### `ArchivesPage`
Displays the user's accessible archives and their document trees
(`ArchiveBrowser`). Documents can be created, deleted, and rearranged here.

### `ArchiveView`
Focused layout for one archive: a page-tree sidebar (`PageTree`) beside an
embedded `Editor` showing the selected document.

### `Editor`
The full collaborative rich text editor. Integrates:
- **Tiptap** with the full extension set (collaboration, images, code
  blocks, tables, text alignment, links, underline)
- **WebSocket** to the collab service for real-time CRDT sync
- **`PublishModal`** triggered by the "Publish Version" button
- **`RemoteCursors`** rendering other users' cursor positions
- **`PresenceAvatars`** showing avatars of users currently in the document
- **`@Mention`** Tiptap node + autocomplete
- **`GitHubCodeEmbed`** / **`GitHubIssueEmbed`** Tiptap nodes
- **`GitHubSyncBanner`** when the doc is linked to a GitHub file
- `CommentSidebar`, `CommentHighlights` and `CommentManager` for comments
- Autosave every 30 seconds while there are unsaved changes, over the WebSocket
  `save` message, falling back to `POST /api/save-document`
- `ExportMenu` for Markdown / DOCX / HTML / text / PDF download

### `WorkspacesPage`
Manages the organizational hierarchy. Lets workspace owners create/delete
squads, manage squad members and permissions, and invite new users to squads.

### `GitHubPage`
Repository browser using the GitHub integration API. Supports navigating a
repo's file tree, reading files, branch and PR management, code/issue
embedding, and linking files to Cloud Codex documents for push/pull sync.

### `AdminPage`
System administration panel. Visible only to admins. Its sections are tabs in the
page header (Overview, Users, Workspaces, Squads, Invitations, Webhooks). Covers user
management, workspace management, invitation sending and revocation (Revoke confirms),
permission flag toggles, and live presence telemetry. It has no emoji (icons only).

### `NotificationsPage`
The unified inbox. Lists notifications newest first with cursor pagination,
unread filter, and "mark all read". The page subscribes to
`/notifications-ws` via `useNotificationChannel` so new alerts appear live
without a refresh.

### `NotificationPreferences`
Per-type email opt-in/out. Loads `GET /api/notifications/preferences` and
saves with `PUT`. The server merges the defaults, so a brand-new user sees
the right initial state.

### `WorkspaceActivity`
Filterable activity stream for a workspace. Combines log/archive/comment/
version events; the server pre-filters by access, so all entries returned
are safe to show. Cursor pagination via the `before` parameter.

### `AccountSettings`
User profile editing (username, email, password), avatar upload, OAuth
connection status, and 2FA configuration.

### `ResetPasswordPage`
Token validation and new-password entry for the password-reset email flow.

---

## Hooks

| Hook                       | What it does                                            |
|----------------------------|---------------------------------------------------------|
| `useCollab`                | Wires a Tiptap editor to the `/collab?logId=<id>` WebSocket; manages Yjs `Y.Doc`, awareness, remote cursors |
| `useNotificationChannel`   | Connects to `/notifications-ws`, surfaces unread count + push events for the sidebar and inbox |
| `useGitHubLink`            | Tracks pull/push/conflict status for a doc linked to a GitHub file |
| `useGitHubStatus`          | Whether the current user has an active GitHub OAuth token |
| `usePresence`              | Subscribes to live presence for a log (active editors with name/avatar/color) |
| `useClickOutside`          | Closes modals/dropdowns on click outside their referenced element |
| `useDialog`                | Shared behavior for modal dialogs |
| `useFirstRun`              | Whether to show the first-run welcome |
| `useSignedOutTarget`       | Where a signed-out visitor goes (login form or the OIDC issuer) |

---

## Key Components

### Editor primitives
| Component                  | Purpose                                                      |
|----------------------------|--------------------------------------------------------------|
| `CommentManager`           | Top-level state owner for inline comments on a doc           |
| `CommentSidebar`           | Sliding panel listing all comments for a document            |
| `CommentForm`              | Inline form for creating/editing comments and replies        |
| `CommentHighlights`        | Overlays color highlighting on selected text anchors         |
| `DrawioBlock`              | Tiptap node for embedded draw.io diagrams                    |
| `CodeBlockWithLanguage`    | Tiptap code block with language selector UI                  |
| `ResizableImage`           | Tiptap image node with drag-to-resize handles                |
| `Mention` (extension)      | `@mention` autocomplete + node renderer                      |
| `GitHubCodeEmbed` (ext)    | Pinned GitHub code-snippet embed                             |
| `GitHubIssueEmbed` (ext)   | Pinned GitHub issue embed                                    |

### Presence & collaboration
| Component                  | Purpose                                                      |
|----------------------------|--------------------------------------------------------------|
| `CollabPresence`           | Higher-order component wiring up the WebSocket and passing presence state to the editor |
| `PresenceAvatars`          | Row of avatar bubbles for currently connected editors        |
| `RemoteCursors`            | Renders Tiptap decorations showing where others are typing   |

### Navigation & browse
| Component                  | Purpose                                                      |
|----------------------------|--------------------------------------------------------------|
| `Std_Layout` (page-layout) | Main page wrapper (sidebar + content area)                   |
| `Sidebar`                  | Primary navigation, unread count, archive list, account footer |
| `ArchiveBrowser`           | Archives page: browse archives and their document trees      |
| `PageTree`                 | Recursive tree view of logs within an archive                |
| `ExploreBrowser`           | Browse and search view with sorting and filters              |
| `SearchPalette`            | "Search or jump to" palette (Ctrl K)                         |
| `SearchResultItem`         | A single search result card with snippet + highlighting      |

### GitHub UI
| Component                  | Purpose                                                      |
|----------------------------|--------------------------------------------------------------|
| `GitHubSyncBanner`         | Pull/push/conflict status indicator for a linked doc         |
| `GitHubMergeDialog`        | PR merge workflow UI backed by `github_pr_sessions`          |
| `CodeEmbedPickerModal`     | (`components/github/`) Pick a code snippet to embed          |
| `IssuePickerModal`         | (`components/github/`) Pick an issue to embed                |
| `CIStatusBadge`            | Renders Actions / check-run status for a SHA                 |

### Notifications & activity
| Component                  | Purpose                                                      |
|----------------------------|--------------------------------------------------------------|
| `NotificationItem`         | A single notification card in the inbox                      |
| `ActivityItem`             | A single activity-stream entry                               |

### Account, modals, utility
| Component                  | Purpose                                                      |
|----------------------------|--------------------------------------------------------------|
| `Login`                    | Login / signup form with invite token detection              |
| `WelcomeSetup`             | First-run welcome that points at what the user already has   |
| `AccountFooter`            | Sidebar footer: account menu and sign-out                    |
| `AccountMenu`              | The Account page's settings panels                           |
| `PublishModal`             | Modal for adding a title/notes when publishing a version     |
| `ExportMenu`               | Dropdown offering the export formats                         |
| `NewLogModal`              | Create-new-document dialog                                   |
| `ImageCropModal`           | Avatar crop tool using canvas                                |
| `ConfirmDialog`            | Generic confirmation modal for destructive actions           |
| `Toast`                    | Global notification toasts                                   |

---

## State Management

There is no global state management library (no Redux or Zustand). State is
managed locally inside components and pages, with data fetched directly via
`apiFetch()` calls (`src/util.jsx`) to the API. The Tiptap editor maintains
its own synchronized document state via Yjs.

Editor mode and font size are persisted to `localStorage` via
`src/userPrefs.js`. The theme and accent belong to
`src/lib/appearance-prefs.js`, which keeps them in cookies and `localStorage`.
Components never write `localStorage` directly; they go through one of those two modules.

---

## Authentication Flow (Frontend)

```
  page load (main.jsx)
     │
     ▼
  https, only a legacy sessionToken cookie, and not refused in this tab?
     │  yes ──► POST /api/validate-session { token, legacyCookie: true }
     │            ├── valid ──► rewrite it as __Host-sessionToken
     │            ├── invalid ──► remember the refusal for this tab
     │            ├── either answer ──► expire the legacy cookie
     │            └── no answer in 5 s ──► render anyway, keep it
     ▼
  first render; Std_Layout reads the session cookie
     │
     ├── token ──► cached user in sessionStorage, else
     │             POST /api/validate-session { token }
     │               ├── valid ──► authenticated, render the app
     │               └── invalid ──► signed out
     │
     └── none  ──► signed out, render the home page

  on login / signup ──► setSessionCookie(token): __Host-sessionToken
                       (Secure) on https, sessionToken on plain http,
                       never a Domain; reload into the app;
                       every apiFetch() sends it as Authorization: Bearer
  on sign-out       ──► POST /api/logout, clearSessionCookie()
```

---

## Code-Splitting

`vite.config.js` configures `manualChunks` to split heavy frontend libs into
vendor chunks loaded only on the pages that need them:

| Chunk                | Contents                                          | Loaded on                |
|----------------------|---------------------------------------------------|--------------------------|
| `vendor-react`       | React, React-DOM, React-Router                    | every page               |
| `vendor-tiptap`      | Tiptap + ProseMirror modules                      | Editor, ArchiveView      |
| `vendor-yjs`         | Yjs, y-protocols                                  | collab pages             |
| `vendor-highlight`   | lowlight + highlight.js languages                 | editor / read view       |
| `vendor-markup`      | marked, turndown, dompurify                       | editor / import-export   |

---

## Build & Development

```bash
cd cloudcodex

# Development (API + Vite HMR together)
npm run dev

# Production build (generates dist/ for vite-express to serve)
npm run build
npm run start

# Tests
npm test
npm run test:coverage
```

The Vitest config (`vitest.config.js`) defines three default projects, a Node
backend project for routes/middleware/services, a jsdom frontend
project for `src/` components, hooks, and utilities, and a Node `design`
project that runs the vendored design gates over `src/`, plus an opt-in
live-MySQL `integration` project. A single `npm test` runs the three default
ones. See [testing.md](./testing.md) for details.
