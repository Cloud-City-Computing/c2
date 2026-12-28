# Cloud Codex — Testing Guide

Vitest 4 + Supertest for backend, Vitest 4 + jsdom + Testing Library for frontend.
The suites run as separate Vitest **projects** so a single `npm test` (or
`npm run test:coverage`) runs each with the right environment: `backend`,
`frontend` and `design` (the vendored design gates). A fourth, opt-in project,
`integration`, runs `tests/integration/` against a live MySQL
server (see [Live-MySQL integration tests](#live-mysql-integration-tests)).

## Running tests

```bash
npm test                 # the three default projects, no coverage
npm run test:watch       # watch mode (the same three)
npm run test:backend     # node project only — routes / middleware / services / helpers
npm run test:frontend    # jsdom project only — src/* utilities, hooks, components
npm run test:coverage    # full suite with v8 coverage and threshold check
npm run test:integration # opt-in: tests/integration/ against a live MySQL
```

CI runs `npm audit --omit=dev --audit-level=moderate && npm run lint && shellcheck -x scripts/*.sh && npm test && npm run test:integration && npm run test:coverage && npm run build` (ShellCheck from the repository root).
Threshold violations fail the build.

`test`, `test:watch` and `test:coverage` name `--project backend --project frontend
--project design` explicitly; a bare `vitest run` would run the integration project too.
`tests/test-projects.test.js` pins that split for all three.

## Layout

```
tests/
├── helpers.js              ← TEST_USER, mockAuthenticated, resetMocks, ...
├── setup.js                ← backend project setup: c2_query / email / sharp mocks
├── setup.frontend.js       ← frontend project setup: jest-dom, DOM/storage cleanup
├── setup.integration.js    ← integration project setup: a throwaway schema, NO mocks
├── test-projects.test.js   ← pins which projects the default run names
├── design/                 ← the design project: the vendored cloud-city-design gates over src/
│   ├── buckets.js          ← groups findings by file and index.css banner (report.mjs prints them)
│   ├── ledger.json         ← exact per-bucket counts; lower it by what a change fixes
│   ├── dangling-ledger.json, pairs.json ← the one dangling false positive; the contrast matrix
│   └── *.test.js           ← vendored checksum, token discipline, dangling var(), contrast, codex.css wiring
├── integration/            ← live-MySQL tests (opt-in, npm run test:integration)
│   ├── admin-sync.test.js  ← the boot admin sync never promotes a member, in either row order
│   ├── app-process.js      ← (not a test file) the backup drill's child processes and sign-in
│   ├── backup-restore.test.js ← scripts/backup.sh and restore.sh for real: every refusal, and a byte-identical restore
│   ├── global-setup.js     ← teardown: fails the run if a c2_it_ or c2itrecipe<hex> schema, or a c2_it_ account, leaked
│   ├── grants-sufficient.test.js ← server.js runs on the shared-server recipe's DML-only account
│   ├── instance-recipe.js  ← (not a test file) runs docs/deployment.md's shared-server SQL block as written
│   ├── lifecycle.test.js   ← one writer per schema, and a SIGTERM that flushes a live edit
│   ├── lock-holder.js      ← (not a test file) a child that takes the instance lock and holds it
│   ├── mysql-admin.js      ← admin connection, build-from-init.sql, drop helpers, row holder, lock-wait poller
│   ├── pre-runner-state.js ← per post-baseline migration: the SQL that undoes it on init.sql
│   ├── migrate.test.js     ← the migration runner on a real database
│   ├── permissions-one-row.test.js ← one permissions row per user: the writers, and the dedupe migration over duplicates
│   ├── oauth-one-link-per-provider.test.js ← a migration's refusal over real rows, and the race it closes
│   ├── oauth-google-two-factor.test.js ← Google never links a two-factor account by email; linked ones still sign in
│   ├── oauth-google-two-factor-read-committed.test.js ← the same link interleaves with the app pool on READ COMMITTED
│   ├── google-link-races.js ← (not a test file) the lookup-then-INSERT interleaves both files above run
│   ├── server-child.js     ← (not a test file) fork server.js or the lock holder, sign in, open /collab
│   ├── tenancy.test.js     ← two instances on one server: every cross-schema statement is denied
│   ├── update-account-sessions.test.js ← an email or password change leaves one session, the caller's new one
│   ├── remove-sibling-connection.test.js ← the 0.15.0 removal migration: applied, undone, adopted on a fresh build, refused on the old schema
│   ├── upgrade-path.test.js ← every post-baseline migration's SQL, run for real
│   ├── webhooks-emit.test.js ← the outbound-event emit hook, driven through the HTTP routes, read from the outbox tables
│   ├── webhooks-schema.test.js ← the webhook tables' CHECKs, unique keys and cascade, written directly
│   ├── webhooks-worker.test.js ← the delivery worker against a real receiver: order, leases, outcomes, the send-time guard
│   ├── webhooks-order.test.js ← outbox ids allocated in commit order: an emit waits for the order lock
│   ├── webhooks-cap.test.js ← the 50-subscription cap, at the limit, through the admin API
│   └── …                   ← more files (sessions, sign-out, identities, OIDC, ...); list the directory
├── routes/                 ← per-route HTTP integration tests (Supertest)
├── middleware/             ← middleware unit tests
├── services/               ← service-layer tests (email, notifications, collab)
├── helpers/                ← routes/helpers/* unit tests (shared, ownership, images)
└── src/                    ← frontend tests (jsdom)
    ├── editorUtils.test.js
    ├── userPrefs.test.js
    ├── util.test.js
    ├── lib/githubDiff.test.js
    ├── hooks/*.test.jsx
    └── components/*.test.jsx
```

## Backend patterns

### Route tests

Use Supertest against the real `app.js`. The global setup mocks `c2_query`,
`generateSessionToken`, `validateAndAutoLogin`, `touchSession`, `sendEmail`, and
`sharp` — no real DB or email is touched.

```js
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { c2_query } from '../../mysql_connect.js';
import { mockAuthenticated, mockUnauthenticated, resetMocks } from '../helpers.js';

describe('GET /api/foo/:id', () => {
  beforeEach(() => resetMocks());

  it('returns the foo when the user has access', async () => {
    mockAuthenticated();                          // TEST_USER, id=1
    c2_query.mockResolvedValueOnce([{ id: 7 }]);  // canned DB result

    const res = await request(app)
      .get('/api/foo/7')
      .set('Authorization', 'Bearer t');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, foo: { id: 7 } });
  });
});
```

Use `c2_query.mockResolvedValueOnce(...)` chained per query the route makes.
Inspect SQL with `c2_query.mock.calls[N][0]` and params with `[N][1]`.

### Service / helper tests that need the *real* module

The global setup mocks `mysql_connect.js` and `services/email.js` for route
tests — but if you're testing the helper itself, use `vi.unmock` and re-mock
its boundary (e.g. `nodemailer`):

```js
vi.unmock('../../services/email.js');
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail: ... }) } }));
const { sendEmail } = await import('../../services/email.js');
```

### Async helper functions

Wrap every async route handler in `asyncHandler(...)` and remember:
`expect(...).rejects.toThrow(...)` only matches **Promise** rejections. If the
function throws synchronously (e.g. `sanitizeHeaderValue`), use
`expect(() => fn()).toThrow(...)`.

## Frontend patterns

### Pure logic

Put tests next to siblings under `tests/src/`. The frontend project uses jsdom
and auto-cleans the DOM and localStorage / sessionStorage between tests
(see `tests/setup.frontend.js`).

```js
import { describe, it, expect } from 'vitest';
import { timeAgo } from '../../src/util.jsx';

it('returns "5m ago" for under-an-hour timestamps', () => {
  const t = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  expect(timeAgo(t)).toBe('5m ago');
});
```

### Hooks — `renderHook`

```js
import { renderHook, waitFor, act } from '@testing-library/react';
import useThing from '../../../src/hooks/useThing.js';

vi.mock('../../../src/util.jsx', () => ({
  fetchSomething: vi.fn(async () => ({ ok: true })),
}));

it('loads on mount', async () => {
  const { result } = renderHook(() => useThing());
  await waitFor(() => expect(result.current.loaded).toBe(true));
});
```

When a hook reads from `localStorage`, `document.cookie`, etc., assume jsdom
provides it — there's no extra setup. Use `act(() => ...)` to wrap state
updates triggered outside React's event handlers (timers, fake WS messages).

### Components — `render` + Testing Library queries

Default to **role queries** over selectors. Wrap in `MemoryRouter` if the
component uses `<Link>` or `useNavigate`.

```js
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const wrap = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>);

it('clicking confirm calls onConfirm', async () => {
  const user = userEvent.setup();
  const onConfirm = vi.fn(() => Promise.resolve());
  wrap(<ConfirmDialog title="t" message="m" onConfirm={onConfirm} />);

  await user.click(screen.getByRole('button', { name: /delete/i }));
  // Assertions about loading state, etc.
});
```

### WebSockets

The pattern in `tests/services/collab.test.js` uses a **real** `http.createServer()`
with a real `ws` client. For frontend hooks that consume a WebSocket
(`useNotificationChannel`, `useCollab`), stub the global with a fake class:

```js
class FakeWebSocket {
  static instances = [];
  constructor(url) { this.url = url; FakeWebSocket.instances.push(this); /* ... */ }
  addEventListener(name, fn) { /* ... */ }
  send(data) { this.sent.push(data); }
  close() { /* dispatch close */ }
  dispatch(name, payload) { /* manually fire events */ }
}
vi.stubGlobal('WebSocket', FakeWebSocket);
```

## Coverage thresholds

`vitest.config.js` sets per-glob thresholds (e.g. `routes/helpers/**`,
`services/email.js`, `src/userPrefs.js`). The numbers are calibrated to
**actually-achieved coverage minus a small buffer**, so:

- a few uncovered lines in routine churn won't block CI
- a meaningful regression (e.g. a test deleted, a whole branch removed) **will**

When you add tests that significantly raise coverage in one of these areas,
ratchet the threshold up too — that locks the gain in.

When you add a brand-new file under a directory that isn't thresholded, no
new threshold is required; the global floor still applies.

## Required tests for changes

- New or modified **route** in `routes/*.js` → update `tests/routes/<name>.test.js`.
- New or modified **service** in `services/*.js` → update or create the matching
  test file.
- New **helper** in `routes/helpers/*.js` → matching `tests/helpers/*.test.js`.
- New **hook** in `src/hooks/*.js` → matching `tests/src/hooks/*.test.jsx`.
- New **reusable component** in `src/components/*.jsx` → matching test file.
  Pages (`src/pages/*.jsx`) are still out of scope by default.

## Live-MySQL integration tests

`tests/integration/` is the one place tests reach a real database. Use it for
anything a mocked `c2_query` cannot prove: that `init.sql` builds, that a
migration file's SQL runs and converges on `init.sql`, and SQL whose behaviour
depends on MySQL itself.

**Running it.** Any MySQL 8.4 answering on **3306** (`mysql_connect.js` reads no
`DB_PORT`). A scratch container is simplest:

```bash
docker run -d --rm --name c2-it-mysql -p 127.0.0.1:3306:3306 -e MYSQL_ROOT_PASSWORD=<pw> mysql:8.4.11
IT_DB_ROOT_PASSWORD=<pw> npm run test:integration
docker stop c2-it-mysql
```

| Variable | Default | Meaning |
|---|---|---|
| `IT_DB_ROOT_PASSWORD` | none, required | admin password; the setup throws without it |
| `IT_DB_ROOT_USER` | `root` | an account that can `CREATE DATABASE` and `DROP DATABASE` |
| `IT_DB_HOST` | `127.0.0.1` | the server; it must listen on 3306 |

These are read from the shell environment only, never from `.env`.

**What the setup gives each file.** `tests/setup.integration.js` runs before the
file is imported. It creates a throwaway `c2_it_<random>` schema, builds
`init.sql` into it, adopts it with `runMigrations({ adoptFreshInstall: true })`,
and points `DB_HOST`/`DB_USER`/`DB_PASS`/`DB_NAME` at it, so importing
`mysql_connect.js` (or `app.js`) gives you a real pool on a real, fully migrated
schema. Nothing is mocked. The schema is dropped in `afterAll`, and the global
teardown fails the run if any `c2_it_` schema survives.

**What it does not run.** Adoption records every migration file and executes
none, so the setup never runs a migration's SQL. `upgrade-path.test.js` is what
does: it builds `init.sql`, undoes every post-baseline file with the statements
in `pre-runner-state.js` (newest first), records the pre-runner baseline, lets
the runner apply every newer file for real, and compares the result with a
fresh `init.sql` build. **A new migration file needs an entry in
`pre-runner-state.js`**, the statement that removes its change from an
`init.sql` build; the test names any file that lacks one. The upgrade runs on
empty tables, so if a migration transforms or refuses on existing rows, write
a test that seeds them; `oauth-one-link-per-provider.test.js` shows how to
build the install from the release before a migration and run just that file.

**Writing one.** Name it `tests/integration/<area>.test.js`. Import app modules
normally; they bind to the file's schema. If a test needs a second schema (for
example one deliberately missing a column), build it with
`buildSchemaFromInitSql` from `tests/integration/mysql-admin.js` and drop it in
the test's own `finally`. A test that needs an instance with its own accounts,
as the shared-server recipe makes them, uses `newInstance`, `provision` and
`buildFresh` from `tests/integration/instance-recipe.js` and `unprovision` in
`afterAll`; any account a test creates is named with the `c2_it_` prefix so
the teardown can find it if the test does not drop it. Hand the migration runner a `queryVia(connection)`
executor over one connection, never a pool: its advisory lock is per
connection. Tests in one file share a schema, so clean up rows you rely on
being absent.
