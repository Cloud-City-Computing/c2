import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcrypt';
import app from '../../app.js';
import { c2_query, validateAndAutoLogin, generateSessionToken, withTransaction } from '../../mysql_connect.js';
import { sendEmail, isMailEnabled } from '../../services/email.js';
import { hashSessionToken } from '../../services/session-token.js';
import { mockAuthenticated, mockUnauthenticated, resetMocks, TEST_USER, expectOwnerPredicatesBindIds } from '../helpers.js';

// Pre-compute a bcrypt hash for login tests (low rounds for speed)
const TEST_PASSWORD = 'password123';
const TEST_HASH = bcrypt.hashSync(TEST_PASSWORD, 1);

describe('Auth Routes', () => {
  // Guards every query this suite drives: a workspace-ownership predicate
  // must never bind an email. See expectOwnerPredicatesBindIds.
  afterEach(() => expectOwnerPredicatesBindIds());

  beforeEach(() => {
    resetMocks();
    isMailEnabled.mockReturnValue(true);
  });

  // ── POST /api/create-account ──────────────────────────────

  describe('POST /api/create-account', () => {
    it('creates account with valid input', async () => {
      // SELECT invitation by token
      c2_query.mockResolvedValueOnce([{ id: 1, invite_email: 'new@test.com', accepted: false, expires_at: new Date(Date.now() + 60000) }]);
      c2_query.mockResolvedValueOnce([]);             // SELECT duplicate username check
      c2_query.mockResolvedValueOnce([]);             // SELECT duplicate email check
      c2_query.mockResolvedValueOnce({ insertId: 10 }); // INSERT user
      generateSessionToken.mockResolvedValueOnce('new-token');
      c2_query.mockResolvedValueOnce([]); // INSERT permissions
      c2_query.mockResolvedValueOnce({ affectedRows: 1 }); // UPDATE invitation accepted

      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'newuser', password: 'Password1!', email: 'new@test.com', inviteToken: 'valid-token' });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.token).toBe('new-token');
      expect(res.body.user.name).toBe('newuser');
    });

    it('rejects missing fields', async () => {
      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'user' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it('rejects missing invite token', async () => {
      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'newuser', password: 'Password1!', email: 'new@test.com' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/invitation/i);
    });

    it('rejects invalid username format', async () => {
      // SELECT invitation by token
      c2_query.mockResolvedValueOnce([{ id: 1, invite_email: 'ok@test.com', accepted: false, expires_at: new Date(Date.now() + 60000) }]);

      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'bad user!', password: 'Password1!', email: 'ok@test.com', inviteToken: 'valid-token' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/username/i);
    });

    it('rejects invalid email', async () => {
      // SELECT invitation by token
      c2_query.mockResolvedValueOnce([{ id: 1, invite_email: 'not-an-email', accepted: false, expires_at: new Date(Date.now() + 60000) }]);

      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'user123', password: 'Password1!', email: 'not-an-email', inviteToken: 'valid-token' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/email/i);
    });

    it('rejects weak password', async () => {
      // SELECT invitation by token
      c2_query.mockResolvedValueOnce([{ id: 1, invite_email: 'ok@test.com', accepted: false, expires_at: new Date(Date.now() + 60000) }]);

      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'user123', password: 'short', email: 'ok@test.com', inviteToken: 'valid-token' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/password/i);
    });

    it('rejects duplicate username', async () => {
      // SELECT invitation by token
      c2_query.mockResolvedValueOnce([{ id: 1, invite_email: 'new@test.com', accepted: false, expires_at: new Date(Date.now() + 60000) }]);
      c2_query.mockResolvedValueOnce([{ id: 3 }]); // SELECT duplicate username check — found existing

      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'newuser', password: 'Password1!', email: 'new@test.com', inviteToken: 'valid-token' });

      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/username.*taken/i);
    });

    it('rejects duplicate email', async () => {
      // SELECT invitation by token
      c2_query.mockResolvedValueOnce([{ id: 1, invite_email: 'existing@test.com', accepted: false, expires_at: new Date(Date.now() + 60000) }]);
      c2_query.mockResolvedValueOnce([]);           // SELECT duplicate username check — not found
      c2_query.mockResolvedValueOnce([{ id: 5 }]); // SELECT duplicate email check — found existing

      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'newuser', password: 'Password1!', email: 'existing@test.com', inviteToken: 'valid-token' });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/already exists/i);
    });

    it('joins the squad the invitation carries', async () => {
      c2_query.mockResolvedValueOnce([{                    // invitation lookup
        id: 3, invite_email: 'new@test.com', accepted: 0,
        expires_at: new Date(Date.now() + 86400000),
        squad_id: 7, role: 'member',
        can_read: 1, can_write: 1, can_create_log: 0, can_create_archive: 0,
        can_manage_members: 0, can_delete_version: 0, can_publish: 0,
      }]);
      c2_query.mockResolvedValueOnce([]);                  // username free
      c2_query.mockResolvedValueOnce([]);                  // email free
      c2_query.mockResolvedValueOnce({ insertId: 42 });    // insert user
      c2_query.mockResolvedValueOnce({});                  // permissions row
      c2_query.mockResolvedValueOnce({ affectedRows: 1 }); // invitation accepted
      c2_query.mockResolvedValueOnce({});                  // squad_members insert

      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'newuser', email: 'new@test.com', password: 'Str0ng!Passw0rd', inviteToken: 'tok' });

      expect(res.status).toBe(201);
      const memberInsert = c2_query.mock.calls.find(c => c[0].includes('INSERT INTO squad_members'));
      expect(memberInsert).toBeDefined();
      // Full array, not a slice: pins both the column ordering and the
      // MySQL 1/0-to-boolean conversion against the invitation fixture above,
      // since a silent flag mismap here grants or withholds real access.
      expect(memberInsert[1]).toEqual([7, 42, 'member', true, true, false, false, false, false, false]);
    });

    it('creates the account normally when the invitation carries no squad', async () => {
      c2_query.mockResolvedValueOnce([{
        id: 3, invite_email: 'new@test.com', accepted: 0,
        expires_at: new Date(Date.now() + 86400000),
        squad_id: null, role: 'member',
        can_read: 1, can_write: 0, can_create_log: 0, can_create_archive: 0,
        can_manage_members: 0, can_delete_version: 0, can_publish: 0,
      }]);
      c2_query.mockResolvedValueOnce([]);
      c2_query.mockResolvedValueOnce([]);
      c2_query.mockResolvedValueOnce({ insertId: 42 });
      c2_query.mockResolvedValueOnce({});
      c2_query.mockResolvedValueOnce({ affectedRows: 1 });

      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'newuser', email: 'new@test.com', password: 'Str0ng!Passw0rd', inviteToken: 'tok' });

      expect(res.status).toBe(201);
      expect(c2_query.mock.calls.some(c => c[0].includes('INSERT INTO squad_members'))).toBe(false);
    });

    it('issues no session token when the invitation was revoked during the bcrypt window', async () => {
      // Mirrors the real invariant: the invitation passed its pre-transaction
      // check, but a concurrent admin revoke (hard DELETE) or a duplicate
      // accept means the conditional UPDATE affects zero rows once the
      // transaction actually runs.
      c2_query.mockResolvedValueOnce([{
        id: 3, invite_email: 'new@test.com', accepted: 0,
        expires_at: new Date(Date.now() + 86400000),
        squad_id: null, role: 'member',
        can_read: 1, can_write: 0, can_create_log: 0, can_create_archive: 0,
        can_manage_members: 0, can_delete_version: 0, can_publish: 0,
      }]);
      c2_query.mockResolvedValueOnce([]);                  // username free
      c2_query.mockResolvedValueOnce([]);                  // email free
      c2_query.mockResolvedValueOnce({ insertId: 42 });    // insert user
      c2_query.mockResolvedValueOnce({});                  // permissions row
      c2_query.mockResolvedValueOnce({ affectedRows: 0 }); // invitation gone or already accepted

      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'newuser', email: 'new@test.com', password: 'Str0ng!Passw0rd', inviteToken: 'tok' });

      expect(res.status).not.toBe(201);
      expect(generateSessionToken).not.toHaveBeenCalled();
    });

    it('issues no session token when the squad join fails', async () => {
      // The real withTransaction rolls back and rethrows; the global mock
      // forwards to c2_query, so drive the failure through it directly.
      withTransaction.mockImplementationOnce(async () => { throw new Error('squad insert failed'); });
      c2_query.mockResolvedValueOnce([{
        id: 3, invite_email: 'new@test.com', accepted: 0,
        expires_at: new Date(Date.now() + 86400000),
        squad_id: 7, role: 'member',
        can_read: 1, can_write: 0, can_create_log: 0, can_create_archive: 0,
        can_manage_members: 0, can_delete_version: 0, can_publish: 0,
      }]);
      c2_query.mockResolvedValueOnce([]);
      c2_query.mockResolvedValueOnce([]);

      const res = await request(app)
        .post('/api/create-account')
        .send({ username: 'newuser', email: 'new@test.com', password: 'Str0ng!Passw0rd', inviteToken: 'tok' });

      expect(res.status).toBe(500);
      expect(generateSessionToken).not.toHaveBeenCalled();
    });
  });

  // ── POST /api/login ───────────────────────────────────────

  describe('POST /api/login', () => {
    it('rejects missing credentials', async () => {
      const res = await request(app)
        .post('/api/login')
        .send({});

      expect(res.status).toBe(400);
    });

    it('rejects invalid credentials', async () => {
      // No user found
      c2_query.mockResolvedValueOnce([]);

      const res = await request(app)
        .post('/api/login')
        .send({ username: 'noone', password: 'badpassword1' });

      expect(res.status).toBe(401);
      expect(res.body.message).toMatch(/invalid credentials/i);
    });
  });

  // ── POST /api/logout ──────────────────────────────────────

  describe('POST /api/logout', () => {
    it('logs out with valid token', async () => {
      c2_query.mockResolvedValueOnce([]); // DELETE session

      const res = await request(app)
        .post('/api/logout')
        .send({ token: 'some-token' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('deletes the session for a bearer-header token with an empty body', async () => {
      // apiFetch in src/util.jsx sends the session token as a bearer header and
      // never in the body. Reading only req.body.token made every real logout a
      // 400 that the caller swallowed, so no session row was ever deleted.
      c2_query.mockResolvedValueOnce([]); // DELETE session

      const res = await request(app)
        .post('/api/logout')
        .set('Authorization', 'Bearer header-token')
        .send({});

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      const del = c2_query.mock.calls.find(([sql]) => /DELETE FROM sessions/i.test(sql));
      expect(del).toBeDefined();
      // sessions.id holds the digest, so logout deletes by the digest.
      expect(del[1]).toEqual([hashSessionToken('header-token')]);
    });

    // A cookie-only write must carry an accepted Origin (app.js,
    // requireOriginForCookieWrites), as a browser's own logout does.
    it('deletes the session for a sessionToken cookie with an empty body', async () => {
      c2_query.mockResolvedValueOnce([]); // DELETE session

      const res = await request(app)
        .post('/api/logout')
        .set('Host', 'codex.example.com')
        .set('Origin', 'https://codex.example.com')
        .set('Cookie', 'sessionToken=cookie-token')
        .send({});

      expect(res.status).toBe(200);

      const del = c2_query.mock.calls.find(([sql]) => /DELETE FROM sessions/i.test(sql));
      expect(del[1]).toEqual([hashSessionToken('cookie-token')]);
    });

    it('rejects a body token that is not a string, deleting nothing', async () => {
      const res = await request(app)
        .post('/api/logout')
        .send({ token: { id: 1 } });

      expect(res.status).toBe(400);
      expect(c2_query.mock.calls.find(([sql]) => /DELETE FROM sessions/i.test(sql))).toBeUndefined();
    });

    it('rejects missing token', async () => {
      const res = await request(app)
        .post('/api/logout')
        .send({});

      expect(res.status).toBe(400);
      expect(c2_query).not.toHaveBeenCalled();
    });
  });

  // ── POST /api/validate-session ────────────────────────────

  describe('POST /api/validate-session', () => {
    it('returns valid=true for valid session', async () => {
      validateAndAutoLogin.mockResolvedValueOnce(TEST_USER);

      const res = await request(app)
        .post('/api/validate-session')
        .send({ token: 'good-token' });

      expect(res.status).toBe(200);
      expect(res.body.valid).toBe(true);
      expect(res.body.user.id).toBe(TEST_USER.id);
    });

    it('returns valid=false for invalid session', async () => {
      validateAndAutoLogin.mockResolvedValueOnce(null);

      const res = await request(app)
        .post('/api/validate-session')
        .send({ token: 'bad-token' });

      expect(res.status).toBe(200);
      expect(res.body.valid).toBe(false);
    });

    it('rejects missing token', async () => {
      const res = await request(app)
        .post('/api/validate-session')
        .send({});

      expect(res.status).toBe(400);
    });

    // The client promotes a legacy `sessionToken` cookie to __Host- only after
    // asking here with legacyCookie: true. With the fallback off, a lone legacy
    // cookie (possibly tossed by another host) must not become a session.
    describe('legacyCookie (W6-CDX-3)', () => {
      const prior = process.env.LEGACY_SESSION_COOKIE;
      afterEach(() => {
        if (prior === undefined) delete process.env.LEGACY_SESSION_COOKIE;
        else process.env.LEGACY_SESSION_COOKIE = prior;
      });

      it('answers valid=false without looking the token up when LEGACY_SESSION_COOKIE=0', async () => {
        process.env.LEGACY_SESSION_COOKIE = '0';
        validateAndAutoLogin.mockResolvedValueOnce(TEST_USER);

        const res = await request(app)
          .post('/api/validate-session')
          .send({ token: 'good-token', legacyCookie: true });

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ valid: false });
        expect(validateAndAutoLogin).not.toHaveBeenCalled();
      });

      it('validates as usual while the fallback is on', async () => {
        delete process.env.LEGACY_SESSION_COOKIE;
        validateAndAutoLogin.mockResolvedValueOnce(TEST_USER);

        const res = await request(app)
          .post('/api/validate-session')
          .send({ token: 'good-token', legacyCookie: true });

        expect(res.body.valid).toBe(true);
        expect(validateAndAutoLogin).toHaveBeenCalledWith('good-token');
      });

      it('leaves a token not from a legacy cookie alone when the fallback is off', async () => {
        process.env.LEGACY_SESSION_COOKIE = '0';
        validateAndAutoLogin.mockResolvedValueOnce(TEST_USER);

        const res = await request(app)
          .post('/api/validate-session')
          .send({ token: 'good-token' });

        expect(res.body.valid).toBe(true);
      });
    });
  });

  // ── POST /api/get-user ────────────────────────────────────

  describe('POST /api/get-user', () => {
    it('returns user and permissions', async () => {
      validateAndAutoLogin.mockResolvedValueOnce(TEST_USER);
      c2_query.mockResolvedValueOnce([{ id: 1, name: 'testuser', email: 'test@example.com' }]); // SELECT user
      c2_query.mockResolvedValueOnce([{ create_squad: true, create_archive: true, create_log: true }]); // SELECT perms

      const res = await request(app)
        .post('/api/get-user')
        .send({ token: 'tok', userId: 1 });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.user.name).toBe('testuser');
      expect(res.body.permissions).toBeDefined();
    });

    it('rejects mismatched userId', async () => {
      validateAndAutoLogin.mockResolvedValueOnce(TEST_USER);

      const res = await request(app)
        .post('/api/get-user')
        .send({ token: 'tok', userId: 999 });

      expect(res.status).toBe(401);
    });

    it('rejects missing fields', async () => {
      const res = await request(app)
        .post('/api/get-user')
        .send({});

      expect(res.status).toBe(400);
    });
  });

  // POST /api/update-account and its confirm-email step are covered in
  // tests/routes/auth-update-account.test.js.

  // ── GET /api/users/search ─────────────────────────────────

  describe('GET /api/users/search', () => {
    it('returns users matching query', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([
        { id: 2, name: 'alice', email: 'alice@test.com' },
      ]);

      const res = await request(app)
        .get('/api/users/search?q=ali')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.users).toHaveLength(1);
    });

    it('scopes a non-admin caller to users sharing a workspace', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([
        { id: 2, name: 'alice', email: 'alice@test.com' },
      ]);

      const res = await request(app)
        .get('/api/users/search?q=ali')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(c2_query).toHaveBeenCalledTimes(1);

      const [sql, params] = c2_query.mock.calls[0];

      // The tenant boundary must be in the query, not applied after the fact.
      expect(sql).toMatch(/workspace_id/);
      expect(sql).toMatch(/squad_members/);

      // Not the unscoped form, which returns every account on the install.
      expect(sql.replace(/\s+/g, ' ')).not.toMatch(
        /FROM users WHERE name LIKE \? OR email LIKE \?/i
      );

      // Seven placeholders, seven params, caller id bound five times: twice in
      // the workspace-set CTE, once for self, twice for the invite gate. The
      // fragment and its params are coupled by position, and a mismatch here
      // returns wrong rows instead of erroring.
      expect((sql.match(/\?/g) || [])).toHaveLength(7);
      expect(params).toHaveLength(7);
      expect(params.filter(p => p === TEST_USER.id)).toHaveLength(5);
      expect(params.slice(2, 4)).toEqual(['%ali%', '%ali%']);
    });

    // The four tests below assert the shape of the disjunct set. The query
    // itself was run against MySQL 8 with a fixture covering each of these
    // cases: docs/research/users-search-scope-2026-09-08/.

    it('surfaces an account with no squad membership to a workspace owner', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([]);

      await request(app)
        .get('/api/users/search?q=eri')
        .set('Authorization', 'Bearer valid-token');

      const sql = c2_query.mock.calls[0][0].replace(/\s+/g, ' ');

      // Every account starts with zero squad_members rows: SSO auto-provisioning
      // and an admin invitation with no squad both create the users row alone.
      // Without this disjunct such an account matches nothing but itself, so the
      // squad invite picker stays empty and the account can never be invited.
      expect(sql).toMatch(
        /NOT EXISTS \( SELECT 1 FROM squad_members sm_none WHERE sm_none\.user_id = u\.id \)/
      );

      // Owning a workspace is one of the two ways to qualify as an inviter.
      expect(sql).toMatch(
        /EXISTS \( SELECT 1 FROM workspaces o_mine WHERE o_mine\.owner_id = \? \)/
      );
    });

    it('surfaces an account with no squad membership to a squad owner or admin', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([]);

      await request(app)
        .get('/api/users/search?q=eri')
        .set('Authorization', 'Bearer valid-token');

      const sql = c2_query.mock.calls[0][0].replace(/\s+/g, ' ');

      // The other way to qualify: squad-management standing anywhere.
      expect(sql).toMatch(
        /FROM squad_members sm_mgr WHERE sm_mgr\.user_id = \? AND \(sm_mgr\.role IN \('owner', 'admin'\) OR sm_mgr\.can_manage_members = TRUE\)/
      );
    });

    it('gates the unattached-account disjunct on the caller being able to invite', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([]);

      await request(app)
        .get('/api/users/search?q=eri')
        .set('Authorization', 'Bearer valid-token');

      const sql = c2_query.mock.calls[0][0].replace(/\s+/g, ' ');

      // The AND must bind inside its own parentheses. Unparenthesised it would
      // slip under the surrounding OR and hand every account with no squad to
      // every caller, which is the enumeration this boundary exists to stop.
      expect(sql).toMatch(
        /OR \( NOT EXISTS \( SELECT 1 FROM squad_members sm_none WHERE sm_none\.user_id = u\.id \) AND \( EXISTS/
      );

      // An ordinary member with no management standing satisfies neither
      // EXISTS in that gate, so the disjunct contributes nothing for them.
      expect(sql).toMatch(/can_manage_members = TRUE\) \) OR EXISTS \( SELECT 1 FROM workspaces o_mine/);
    });

    it('surfaces a workspace owner who is in no squad to members of that workspace', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([]);

      await request(app)
        .get('/api/users/search?q=ali')
        .set('Authorization', 'Bearer valid-token');

      const sql = c2_query.mock.calls[0][0].replace(/\s+/g, ' ');

      // A workspace owner holds no squad_members row unless they made a squad,
      // so without this they were invisible to their own workspace's members.
      expect(sql).toMatch(
        /EXISTS \( SELECT 1 FROM workspaces o_them WHERE o_them\.owner_id = u\.id AND o_them\.id IN \(SELECT workspace_id FROM my_workspaces\) \)/
      );

      // Built on the caller's workspace set, not a second copy of it: the
      // UNION appears once and both consumers read the same CTE.
      expect((sql.match(/UNION/g) || [])).toHaveLength(1);
      expect((sql.match(/SELECT workspace_id FROM my_workspaces/g) || [])).toHaveLength(2);
    });

    it('keeps the unscoped query for an admin caller', async () => {
      mockAuthenticated({ ...TEST_USER, is_admin: true });
      c2_query.mockResolvedValueOnce([
        { id: 2, name: 'alice', email: 'alice@test.com' },
      ]);

      const res = await request(app)
        .get('/api/users/search?q=ali')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.users).toHaveLength(1);
      expect(c2_query).toHaveBeenCalledTimes(1);

      const [sql, params] = c2_query.mock.calls[0];
      expect(sql).not.toMatch(/squad_members/);
      expect(sql).not.toMatch(/workspace_id/);
      expect(params).toEqual(['%ali%', '%ali%']);
    });

    it('returns empty for short query', async () => {
      mockAuthenticated();

      const res = await request(app)
        .get('/api/users/search?q=a')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.users).toEqual([]);
    });

    it('requires authentication', async () => {
      mockUnauthenticated();

      const res = await request(app)
        .get('/api/users/search?q=test')
        .set('Authorization', 'Bearer bad-token');

      expect(res.status).toBe(401);
    });
  });

  // ── GET /api/permissions ──────────────────────────────────

  describe('GET /api/permissions', () => {
    it('returns user permissions', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([{ create_squad: true, create_archive: true, create_log: true }]);

      const res = await request(app)
        .get('/api/permissions')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.permissions.create_squad).toBe(true);
    });

    it('returns defaults when no permissions row exists', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([]); // no row found

      const res = await request(app)
        .get('/api/permissions')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.permissions).toBeDefined();
    });
  });

  // ── POST /api/forgot-password ─────────────────────────────

  describe('POST /api/forgot-password', () => {
    it('always returns success (prevents email enumeration)', async () => {
      c2_query.mockResolvedValueOnce([]); // no user found

      const res = await request(app)
        .post('/api/forgot-password')
        .send({ email: 'unknown@test.com' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('sends email when user exists', async () => {
      c2_query
        .mockResolvedValueOnce([{ id: 1 }])   // user found
        .mockResolvedValueOnce([])              // invalidate old tokens
        .mockResolvedValueOnce([]);             // insert token

      const res = await request(app)
        .post('/api/forgot-password')
        .send({ email: 'test@example.com' });

      expect(res.status).toBe(200);
      expect(sendEmail).toHaveBeenCalled();
    });

    it('invalidates only prior reset tokens, not an in-flight 2FA login', async () => {
      c2_query
        .mockResolvedValueOnce([{ id: 1 }])   // user found
        .mockResolvedValueOnce([])              // invalidate old tokens
        .mockResolvedValueOnce([]);             // insert token

      await request(app)
        .post('/api/forgot-password')
        .send({ email: 'test@example.com' });

      const invalidate = c2_query.mock.calls.find(([sql]) => /UPDATE password_reset_tokens SET used = TRUE WHERE user_id/i.test(sql));
      expect(invalidate[0]).toMatch(/purpose = \?/);
      expect(invalidate[1]).toEqual([1, 'password_reset']);

      const insert = c2_query.mock.calls.find(([sql]) => /INSERT INTO password_reset_tokens/i.test(sql));
      expect(insert[1][2]).toBe('password_reset');
    });

    it('rejects invalid email format', async () => {
      const res = await request(app)
        .post('/api/forgot-password')
        .send({ email: 'bad' });

      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/forgot-password with mail disabled', () => {
    it('reports unavailable without touching the database', async () => {
      isMailEnabled.mockReturnValue(false);

      const res = await request(app)
        .post('/api/forgot-password')
        .send({ email: 'user@test.com' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/unavailable/i);
      expect(c2_query).not.toHaveBeenCalled();
      expect(sendEmail).not.toHaveBeenCalled();
    });
  });

  // ── POST /api/reset-password ──────────────────────────────

  describe('POST /api/reset-password', () => {
    it('refuses a token minted by the 2FA challenge path', async () => {
      // POST /api/login hands its 2FA challenge token straight back to the
      // caller, and it lives in the same table as a password reset token. The
      // reader must constrain the purpose, so the purpose-filtered SELECT
      // finds nothing even though the row exists.
      c2_query.mockResolvedValueOnce([]);

      const res = await request(app)
        .post('/api/reset-password')
        .send({ token: 'two-factor-challenge-token', password: 'NewPassword1!' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/invalid or expired reset link/i);

      const [sql, params] = c2_query.mock.calls[0];
      expect(sql).toMatch(/purpose = \?/);
      expect(params).toEqual(['two-factor-challenge-token', 'password_reset']);
    });

    it('resets password with valid token', async () => {
      c2_query.mockResolvedValueOnce([{
        id: 1,
        user_id: 1,
        expires_at: new Date(Date.now() + 3600000),
        used: false,
      }]);
      c2_query.mockResolvedValueOnce([]); // UPDATE user password
      c2_query.mockResolvedValueOnce([]); // mark token used
      c2_query.mockResolvedValueOnce([]); // DELETE sessions

      const res = await request(app)
        .post('/api/reset-password')
        .send({ token: 'valid-reset-token', password: 'NewPassword1!' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('rejects expired token', async () => {
      c2_query.mockResolvedValueOnce([{
        id: 1,
        user_id: 1,
        expires_at: new Date(Date.now() - 1000), // expired
        used: false,
      }]);

      const res = await request(app)
        .post('/api/reset-password')
        .send({ token: 'expired-token', password: 'newpassword123' });

      expect(res.status).toBe(400);
    });

    it('rejects short password', async () => {
      const res = await request(app)
        .post('/api/reset-password')
        .send({ token: 'tok', password: 'short' });

      expect(res.status).toBe(400);
    });

    it('rejects missing fields', async () => {
      const res = await request(app)
        .post('/api/reset-password')
        .send({});

      expect(res.status).toBe(400);
    });
  });

  // ── POST /api/2fa/verify ──────────────────────────────────

  describe('POST /api/2fa/verify', () => {
    it('rejects missing fields', async () => {
      const res = await request(app)
        .post('/api/2fa/verify')
        .send({});

      expect(res.status).toBe(400);
    });

    it('rejects expired 2FA token', async () => {
      c2_query.mockResolvedValueOnce([{
        id: 1,
        user_id: 1,
        expires_at: new Date(Date.now() - 1000),
        used: false,
      }]);

      const res = await request(app)
        .post('/api/2fa/verify')
        .send({ twoFactorToken: 'expired', code: '123456' });

      expect(res.status).toBe(401);
    });

    it('verifies email 2FA code and issues session', async () => {
      c2_query
        .mockResolvedValueOnce([{ id: 1, user_id: 5, expires_at: new Date(Date.now() + 600000), used: false }])   // token valid
        .mockResolvedValueOnce([{ two_factor_method: 'email', totp_secret: null }])  // user row
        .mockResolvedValueOnce([{ id: 10, expires_at: new Date(Date.now() + 600000) }])  // code record valid
        .mockResolvedValueOnce([])   // mark code used
        .mockResolvedValueOnce([])   // mark token used
        .mockResolvedValueOnce([{ id: 5, name: 'testuser' }]);  // fetch user
      generateSessionToken.mockResolvedValueOnce('session-tok');

      const res = await request(app)
        .post('/api/2fa/verify')
        .send({ twoFactorToken: 'valid-tok', code: '123456' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.token).toBe('session-tok');
    });

    it('refuses a token minted by any flow other than the 2FA challenge', async () => {
      c2_query.mockResolvedValueOnce([]); // purpose-filtered miss

      const res = await request(app)
        .post('/api/2fa/verify')
        .send({ twoFactorToken: 'password-reset-token', code: '123456' });

      expect(res.status).toBe(401);

      const [sql, params] = c2_query.mock.calls[0];
      expect(sql).toMatch(/purpose = \?/);
      expect(params).toEqual(['password-reset-token', 'two_factor_login']);
    });

    it('rejects invalid email 2FA code', async () => {
      c2_query
        .mockResolvedValueOnce([{ id: 1, user_id: 5, expires_at: new Date(Date.now() + 600000), used: false }])
        .mockResolvedValueOnce([{ two_factor_method: 'email', totp_secret: null }])
        .mockResolvedValueOnce([]);  // no matching code

      const res = await request(app)
        .post('/api/2fa/verify')
        .send({ twoFactorToken: 'valid-tok', code: '000000' });

      expect(res.status).toBe(401);
      expect(res.body.message).toMatch(/invalid|expired/i);
    });
  });

  // ── POST /api/login (success paths) ──────────────────────

  describe('POST /api/login (success)', () => {
    it('logs in without 2FA', async () => {
      c2_query.mockResolvedValueOnce([{
        id: 5, name: 'testuser', email: 'test@example.com',
        password_hash: TEST_HASH,
        two_factor_method: 'none', totp_secret: null,
      }]);
      generateSessionToken.mockResolvedValueOnce('session-123');

      const res = await request(app)
        .post('/api/login')
        .send({ username: 'testuser', password: TEST_PASSWORD });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.token).toBe('session-123');
      expect(res.body.user.name).toBe('testuser');
    });

    it('triggers email 2FA when enabled', async () => {
      c2_query
        .mockResolvedValueOnce([{
          id: 5, name: 'testuser', email: 'test@example.com',
          password_hash: TEST_HASH,
          two_factor_method: 'email', totp_secret: null,
        }])
        .mockResolvedValueOnce([])   // INSERT password_reset_tokens (2FA token)
        .mockResolvedValueOnce([])   // UPDATE invalidate old codes
        .mockResolvedValueOnce([]);  // INSERT two_factor_codes

      const res = await request(app)
        .post('/api/login')
        .send({ username: 'testuser', password: TEST_PASSWORD });

      expect(res.status).toBe(200);
      expect(res.body.requires_2fa).toBe(true);
      expect(res.body.method).toBe('email');
      expect(res.body.twoFactorToken).toBeDefined();
      expect(sendEmail).toHaveBeenCalled();

      // The challenge token is handed back to the caller, so it must be typed
      // as a 2FA login token and nothing else.
      const insert = c2_query.mock.calls.find(([sql]) => /INSERT INTO password_reset_tokens/i.test(sql));
      expect(insert[1][2]).toBe('two_factor_login');
    });

    it('triggers TOTP 2FA when enabled', async () => {
      c2_query
        .mockResolvedValueOnce([{
          id: 5, name: 'testuser', email: 'test@example.com',
          password_hash: TEST_HASH,
          two_factor_method: 'totp', totp_secret: 'JBSWY3DPEHPK3PXP',
        }])
        .mockResolvedValueOnce([]);  // INSERT password_reset_tokens

      const res = await request(app)
        .post('/api/login')
        .send({ username: 'testuser', password: TEST_PASSWORD });

      expect(res.status).toBe(200);
      expect(res.body.requires_2fa).toBe(true);
      expect(res.body.method).toBe('totp');
    });

    it('refuses email 2FA login with 503 and mints nothing when mail is disabled', async () => {
      isMailEnabled.mockReturnValue(false);
      c2_query.mockResolvedValueOnce([{
        id: 5, name: 'testuser', email: 'test@example.com',
        password_hash: TEST_HASH,
        two_factor_method: 'email', totp_secret: null,
      }]);

      const res = await request(app)
        .post('/api/login')
        .send({ username: 'testuser', password: TEST_PASSWORD });

      expect(res.status).toBe(503);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/contact your administrator/i);
      // No 2FA challenge is issued: a token for a code that cannot be
      // delivered is the lockout, and it must not reach the client.
      expect(res.body.requires_2fa).toBeUndefined();
      expect(res.body.twoFactorToken).toBeUndefined();
      // The user lookup is the only query; no reset token and no code row.
      expect(c2_query).toHaveBeenCalledTimes(1);
      expect(c2_query.mock.calls.some(([sql]) => sql.includes('two_factor_codes'))).toBe(false);
      expect(c2_query.mock.calls.some(([sql]) => sql.includes('password_reset_tokens'))).toBe(false);
      expect(sendEmail).not.toHaveBeenCalled();
      // And it grants nothing: no session token was issued.
      expect(generateSessionToken).not.toHaveBeenCalled();
      expect(res.body.token).toBeUndefined();
    });

    it('still challenges TOTP 2FA at login when mail is disabled', async () => {
      isMailEnabled.mockReturnValue(false);
      c2_query
        .mockResolvedValueOnce([{
          id: 5, name: 'testuser', email: 'test@example.com',
          password_hash: TEST_HASH,
          two_factor_method: 'totp', totp_secret: 'JBSWY3DPEHPK3PXP',
        }])
        .mockResolvedValueOnce([]);  // INSERT password_reset_tokens

      const res = await request(app)
        .post('/api/login')
        .send({ username: 'testuser', password: TEST_PASSWORD });

      expect(res.status).toBe(200);
      expect(res.body.requires_2fa).toBe(true);
      expect(res.body.method).toBe('totp');
    });

    it('does not leak totp_secret in login response', async () => {
      c2_query.mockResolvedValueOnce([{
        id: 5, name: 'testuser', email: 'test@example.com',
        password_hash: TEST_HASH,
        two_factor_method: 'none', totp_secret: 'JBSWY3DPEHPK3PXP',
      }]);
      generateSessionToken.mockResolvedValueOnce('session-123');

      const res = await request(app)
        .post('/api/login')
        .send({ username: 'testuser', password: TEST_PASSWORD });

      expect(res.status).toBe(200);
      expect(res.body.user).toBeDefined();
      expect(res.body.user.totp_secret).toBeUndefined();
      expect(res.body.user.password_hash).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain('JBSWY3DPEHPK3PXP');
    });

    it('does not leak totp_secret in 2FA response', async () => {
      c2_query
        .mockResolvedValueOnce([{
          id: 5, name: 'testuser', email: 'test@example.com',
          password_hash: TEST_HASH,
          two_factor_method: 'totp', totp_secret: 'JBSWY3DPEHPK3PXP',
        }])
        .mockResolvedValueOnce([]);  // INSERT password_reset_tokens

      const res = await request(app)
        .post('/api/login')
        .send({ username: 'testuser', password: TEST_PASSWORD });

      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('JBSWY3DPEHPK3PXP');
    });
  });

  // ── GET /api/permissions/:userId ──────────────────────────

  describe('GET /api/permissions/:userId', () => {
    it('returns own permissions', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([{ create_squad: true, create_archive: false, create_log: true }]);

      const res = await request(app)
        .get(`/api/permissions/${TEST_USER.id}`)
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.permissions.create_squad).toBe(true);
      expect(res.body.permissions.create_archive).toBe(false);
    });

    it('allows workspace owner to view other user permissions', async () => {
      mockAuthenticated();
      c2_query
        .mockResolvedValueOnce([{ 1: 1 }])  // workspace ownership link exists
        .mockResolvedValueOnce([{ create_squad: true, create_archive: true, create_log: true }]);

      const res = await request(app)
        .get('/api/permissions/99')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('rejects non-owner viewing other user permissions', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([]);  // no workspace link

      const res = await request(app)
        .get('/api/permissions/99')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(403);
    });

    it('rejects invalid userId', async () => {
      mockAuthenticated();

      const res = await request(app)
        .get('/api/permissions/abc')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(400);
    });
  });

  // ── PUT /api/permissions/:userId ──────────────────────────

  describe('PUT /api/permissions/:userId', () => {
    it('updates existing permissions as workspace owner', async () => {
      mockAuthenticated();
      c2_query
        .mockResolvedValueOnce([{ 1: 1 }])  // workspace link exists
        .mockResolvedValueOnce([]);           // upsert

      const res = await request(app)
        .put('/api/permissions/99')
        .set('Authorization', 'Bearer valid-token')
        .send({ create_squad: true });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('writes one upsert that updates only the fields sent', async () => {
      mockAuthenticated();
      c2_query
        .mockResolvedValueOnce([{ 1: 1 }])  // workspace link
        .mockResolvedValueOnce([]);          // upsert

      const res = await request(app)
        .put('/api/permissions/99')
        .set('Authorization', 'Bearer valid-token')
        .send({ create_archive: false });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      const [sql, params] = c2_query.mock.calls[1];
      expect(sql).toMatch(/ON DUPLICATE KEY UPDATE create_archive = \?$/);
      expect(params).toEqual([99, false, false, true, false]);
    });

    it('rejects non-workspace-owner', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([]);  // no workspace link

      const res = await request(app)
        .put('/api/permissions/99')
        .set('Authorization', 'Bearer valid-token')
        .send({ create_squad: true });

      expect(res.status).toBe(403);
    });

    it('rejects with no permission fields', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([{ 1: 1 }]);  // workspace link

      const res = await request(app)
        .put('/api/permissions/99')
        .set('Authorization', 'Bearer valid-token')
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/no permission/i);
    });
  });

  // ── POST /api/2fa/enable ──────────────────────────────────

  describe('POST /api/2fa/enable', () => {
    it('enables email 2FA', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([]);  // UPDATE users

      const res = await request(app)
        .post('/api/2fa/enable')
        .set('Authorization', 'Bearer valid-token')
        .send({ method: 'email' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toMatch(/email/i);
    });

    it('initiates TOTP setup', async () => {
      mockAuthenticated();
      c2_query
        .mockResolvedValueOnce([])   // UPDATE users (store totp_secret)
        .mockResolvedValueOnce([]);  // INSERT setup token

      const res = await request(app)
        .post('/api/2fa/enable')
        .set('Authorization', 'Bearer valid-token')
        .send({ method: 'totp' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.setupToken).toBeDefined();
      expect(sendEmail).toHaveBeenCalled();
      expect(res.body.qr_data_url).toBeUndefined();
      expect(res.body.secret).toBeUndefined();

      const insert = c2_query.mock.calls.find(([sql]) => /INSERT INTO password_reset_tokens/i.test(sql));
      expect(insert[1][2]).toBe('totp_setup');
    });

    it('rejects invalid method', async () => {
      mockAuthenticated();

      const res = await request(app)
        .post('/api/2fa/enable')
        .set('Authorization', 'Bearer valid-token')
        .send({ method: 'sms' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/invalid method/i);
    });

    it('requires authentication', async () => {
      mockUnauthenticated();

      const res = await request(app)
        .post('/api/2fa/enable')
        .set('Authorization', 'Bearer bad-token')
        .send({ method: 'email' });

      expect(res.status).toBe(401);
    });
  });

  describe('POST /api/2fa/enable with mail disabled', () => {
    it('rejects email 2FA with 400', async () => {
      mockAuthenticated();
      isMailEnabled.mockReturnValue(false);

      const res = await request(app)
        .post('/api/2fa/enable')
        .set('Authorization', 'Bearer valid-token')
        .send({ method: 'email' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/email is disabled/i);
      expect(c2_query).not.toHaveBeenCalled();
    });

    it('still allows TOTP and returns setup material inline instead of emailing it', async () => {
      mockAuthenticated();
      isMailEnabled.mockReturnValue(false);
      c2_query
        .mockResolvedValueOnce({ affectedRows: 1 })   // UPDATE users (store totp_secret)
        .mockResolvedValueOnce([]);                   // INSERT setup token

      const res = await request(app)
        .post('/api/2fa/enable')
        .set('Authorization', 'Bearer valid-token')
        .send({ method: 'totp' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.setupToken).toBeDefined();
      expect(res.body.qr_data_url).toMatch(/^data:image\/png;base64,/);
      expect(res.body.secret).toBeDefined();
      expect(res.body.message).not.toMatch(/email/i);
      expect(sendEmail).not.toHaveBeenCalled();
    });
  });

  // ── POST /api/2fa/totp/confirm ────────────────────────────

  describe('POST /api/2fa/totp/confirm', () => {
    it('rejects missing fields', async () => {
      mockAuthenticated();

      const res = await request(app)
        .post('/api/2fa/totp/confirm')
        .set('Authorization', 'Bearer valid-token')
        .send({});

      expect(res.status).toBe(400);
    });

    it('rejects expired setup token', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([{
        id: 1, user_id: TEST_USER.id,
        expires_at: new Date(Date.now() - 1000), used: false,
      }]);

      const res = await request(app)
        .post('/api/2fa/totp/confirm')
        .set('Authorization', 'Bearer valid-token')
        .send({ setupToken: 'expired-tok', code: '123456' });

      expect(res.status).toBe(401);
    });

    it('refuses a token minted by any flow other than TOTP enrolment', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([]); // purpose-filtered miss

      const res = await request(app)
        .post('/api/2fa/totp/confirm')
        .set('Authorization', 'Bearer valid-token')
        .send({ setupToken: 'password-reset-token', code: '123456' });

      expect(res.status).toBe(401);

      const [sql, params] = c2_query.mock.calls[0];
      expect(sql).toMatch(/purpose = \?/);
      expect(params).toEqual(['password-reset-token', 'totp_setup']);
    });

    it('rejects when no TOTP setup in progress', async () => {
      mockAuthenticated();
      c2_query
        .mockResolvedValueOnce([{ id: 1, user_id: TEST_USER.id, expires_at: new Date(Date.now() + 600000), used: false }])
        .mockResolvedValueOnce([{ totp_secret: null }]);  // no secret stored

      const res = await request(app)
        .post('/api/2fa/totp/confirm')
        .set('Authorization', 'Bearer valid-token')
        .send({ setupToken: 'valid-tok', code: '123456' });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/no authenticator/i);
    });
  });

  // ── POST /api/2fa/disable ─────────────────────────────────

  describe('POST /api/2fa/disable', () => {
    it('sends verification code when 2FA is enabled', async () => {
      mockAuthenticated();
      c2_query
        .mockResolvedValueOnce([{ email: 'test@example.com', two_factor_method: 'email' }])  // user row
        .mockResolvedValueOnce([])   // invalidate old codes
        .mockResolvedValueOnce([])   // INSERT code
        .mockResolvedValueOnce([]);  // INSERT confirm token

      const res = await request(app)
        .post('/api/2fa/disable')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.confirmToken).toBeDefined();
      expect(sendEmail).toHaveBeenCalled();

      const insert = c2_query.mock.calls.find(([sql]) => /INSERT INTO password_reset_tokens/i.test(sql));
      expect(insert[1][2]).toBe('two_factor_disable');
    });

    it('returns success when 2FA already disabled', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([{ email: 'test@example.com', two_factor_method: 'none' }]);

      const res = await request(app)
        .post('/api/2fa/disable')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.message).toMatch(/already disabled/i);
    });

    it('refuses with 503 and mints nothing when mail is disabled', async () => {
      mockAuthenticated();
      isMailEnabled.mockReturnValue(false);
      c2_query.mockResolvedValueOnce([{ email: 'test@example.com', two_factor_method: 'email' }]);

      const res = await request(app)
        .post('/api/2fa/disable')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(503);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/contact your administrator/i);
      // The old behaviour returned 200 with a confirmToken and claimed a code
      // had been sent. Neither may happen now.
      expect(res.body.confirmToken).toBeUndefined();
      expect(res.body.message).not.toMatch(/has been sent/i);
      expect(c2_query).toHaveBeenCalledTimes(1);
      expect(c2_query.mock.calls.some(([sql]) => sql.includes('two_factor_codes'))).toBe(false);
      expect(c2_query.mock.calls.some(([sql]) => sql.includes('password_reset_tokens'))).toBe(false);
      expect(sendEmail).not.toHaveBeenCalled();
    });

    it('refuses for a TOTP account too, because the disable code is emailed either way', async () => {
      mockAuthenticated();
      isMailEnabled.mockReturnValue(false);
      c2_query.mockResolvedValueOnce([{ email: 'test@example.com', two_factor_method: 'totp' }]);

      const res = await request(app)
        .post('/api/2fa/disable')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(503);
      expect(res.body.confirmToken).toBeUndefined();
      expect(sendEmail).not.toHaveBeenCalled();
    });
  });

  // ── POST /api/2fa/disable/confirm ─────────────────────────

  describe('POST /api/2fa/disable/confirm', () => {
    it('disables 2FA with valid token and code', async () => {
      mockAuthenticated();
      c2_query
        .mockResolvedValueOnce([{ id: 1, user_id: TEST_USER.id, expires_at: new Date(Date.now() + 600000), used: false }])  // confirm token
        .mockResolvedValueOnce([{ id: 10, expires_at: new Date(Date.now() + 600000) }])  // code record
        .mockResolvedValueOnce([])   // mark code used
        .mockResolvedValueOnce([])   // mark token used
        .mockResolvedValueOnce([])   // UPDATE users (disable)
        .mockResolvedValueOnce([]);  // DELETE unused codes

      const res = await request(app)
        .post('/api/2fa/disable/confirm')
        .set('Authorization', 'Bearer valid-token')
        .send({ confirmToken: 'valid-tok', code: '123456' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toMatch(/disabled/i);
    });

    it('rejects missing fields', async () => {
      mockAuthenticated();

      const res = await request(app)
        .post('/api/2fa/disable/confirm')
        .set('Authorization', 'Bearer valid-token')
        .send({});

      expect(res.status).toBe(400);
    });

    it('rejects expired confirm token', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([{
        id: 1, user_id: TEST_USER.id,
        expires_at: new Date(Date.now() - 1000), used: false,
      }]);

      const res = await request(app)
        .post('/api/2fa/disable/confirm')
        .set('Authorization', 'Bearer valid-token')
        .send({ confirmToken: 'expired', code: '123456' });

      expect(res.status).toBe(401);
    });

    it('rejects invalid verification code', async () => {
      mockAuthenticated();
      c2_query
        .mockResolvedValueOnce([{ id: 1, user_id: TEST_USER.id, expires_at: new Date(Date.now() + 600000), used: false }])
        .mockResolvedValueOnce([]);  // no matching code

      const res = await request(app)
        .post('/api/2fa/disable/confirm')
        .set('Authorization', 'Bearer valid-token')
        .send({ confirmToken: 'valid-tok', code: '000000' });

      expect(res.status).toBe(401);
    });

    it('refuses a token minted by any flow other than the 2FA disable request', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([]); // purpose-filtered miss

      const res = await request(app)
        .post('/api/2fa/disable/confirm')
        .set('Authorization', 'Bearer valid-token')
        .send({ confirmToken: 'password-reset-token', code: '123456' });

      expect(res.status).toBe(401);

      const [sql, params] = c2_query.mock.calls[0];
      expect(sql).toMatch(/purpose = \?/);
      expect(params).toEqual(['password-reset-token', 'two_factor_disable']);
    });
  });

  // ── GET /api/2fa/status ───────────────────────────────────

  describe('GET /api/2fa/status', () => {
    it('returns none when 2FA is disabled', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([{ two_factor_method: 'none' }]);

      const res = await request(app)
        .get('/api/2fa/status')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.method).toBe('none');
      expect(res.body.enabled).toBe(false);
    });

    it('returns email when email 2FA is enabled', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([{ two_factor_method: 'email' }]);

      const res = await request(app)
        .get('/api/2fa/status')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.method).toBe('email');
      expect(res.body.enabled).toBe(true);
    });

    it('returns totp when authenticator is enabled', async () => {
      mockAuthenticated();
      c2_query.mockResolvedValueOnce([{ two_factor_method: 'totp' }]);

      const res = await request(app)
        .get('/api/2fa/status')
        .set('Authorization', 'Bearer valid-token');

      expect(res.status).toBe(200);
      expect(res.body.method).toBe('totp');
      expect(res.body.enabled).toBe(true);
    });

    it('requires authentication', async () => {
      mockUnauthenticated();

      const res = await request(app)
        .get('/api/2fa/status')
        .set('Authorization', 'Bearer bad-token');

      expect(res.status).toBe(401);
    });
  });

  // ── GET /api/check-username/:username ─────────────────────

  describe('GET /api/check-username/:username', () => {
    it('returns available for valid unused username', async () => {
      c2_query.mockResolvedValueOnce([]); // no existing user

      const res = await request(app)
        .get('/api/check-username/newuser');

      expect(res.status).toBe(200);
      expect(res.body.available).toBe(true);
    });

    it('returns unavailable for taken username', async () => {
      c2_query.mockResolvedValueOnce([{ id: 1 }]); // existing user

      const res = await request(app)
        .get('/api/check-username/testuser');

      expect(res.status).toBe(200);
      expect(res.body.available).toBe(false);
      expect(res.body.message).toMatch(/taken/i);
    });

    it('returns unavailable for invalid username format', async () => {
      const res = await request(app)
        .get('/api/check-username/ab'); // too short

      expect(res.status).toBe(200);
      expect(res.body.available).toBe(false);
    });

    it('returns unavailable for username with spaces', async () => {
      const res = await request(app)
        .get('/api/check-username/bad%20user');

      expect(res.status).toBe(200);
      expect(res.body.available).toBe(false);
    });
  });

  // /api/setup was removed: it had no callers and created an archive with a
  // NULL squad_id, which only its creator could ever reach.
  describe('POST /api/setup', () => {
    it('no longer exists', async () => {
      mockAuthenticated();
      const res = await request(app)
        .post('/api/setup')
        .set('Authorization', 'Bearer valid-token')
        .send({ archiveName: 'Anything' });

      expect(res.status).toBe(404);
    });
  });
});
