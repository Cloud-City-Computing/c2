/**
 * One permissions row per user, against a live MySQL server
 *
 * The global permission writers are upserts, which only upsert when a unique
 * key exists for them to collide with. Without one, each save added a row and
 * the readers (LIMIT 1) kept answering from the oldest, so a revocation never
 * took effect. Only a real server shows that: a mocked c2_query has no keys.
 *
 * All Rights Reserved to Cloud City Computing, LLC 2026
 * https://cloudcitycomputing.com
 */

import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import app from '../../app.js';
import { c2_query, generateSessionToken } from '../../mysql_connect.js';
import { createDefaultPermissions } from '../../routes/helpers/shared.js';
import {
  runMigrations,
  listMigrationFiles,
  ensureBookkeeping,
  sha256,
  MIGRATIONS_DIR,
} from '../../scripts/migrate.js';
import {
  buildSchemaFromInitSql,
  dropSchema,
  openAdminConnection,
  queryVia,
  throwawaySchemaName,
} from './mysql-admin.js';
import { UNDO_ON_INIT_SQL } from './pre-runner-state.js';
import { SERVER, childEnv, freePort, killChildren, spawn, startServerOnFreePort } from './server-child.js';

const MIGRATION = '2026-10-18-permissions-one-row-per-user.sql';
const KEY = 'uq_permissions_user';
const NONE = { create_squad: 0, create_archive: 0, create_log: 0 };

async function account(name, { admin = false } = {}) {
  const created = await c2_query('INSERT INTO users (name, email, is_admin) VALUES (?, ?, ?)', [
    name,
    `${name}@example.com`,
    admin,
  ]);
  const id = created.insertId;
  const token = await generateSessionToken({ id }, null, null, { provider: 'local' });
  return { id, auth: { Authorization: `Bearer ${token}` } };
}

const rowsFor = (userId) =>
  c2_query('SELECT create_squad, create_archive, create_log FROM permissions WHERE user_id = ?', [userId]);

describe('saving global permissions over the real schema', () => {
  it('a revocation by an admin takes effect on every reader and on the gated route', async () => {
    const admin = await account('perm_admin', { admin: true });
    const user = await account('perm_user');
    await createDefaultPermissions(user.id);

    const saved = await request(app)
      .put(`/api/admin/users/${user.id}/permissions`)
      .set(admin.auth)
      .send({ create_squad: false, create_archive: false, create_log: false });
    expect(saved.status).toBe(200);

    expect(await rowsFor(user.id)).toEqual([NONE]);
    const seenByAdmin = await request(app).get(`/api/admin/users/${user.id}/permissions`).set(admin.auth);
    expect(seenByAdmin.body.permissions).toEqual(NONE);
    const seenByUser = await request(app).get('/api/permissions').set(user.auth);
    expect(seenByUser.body.permissions).toEqual(NONE);

    const create = await request(app).post('/api/archives').set(user.auth).send({ name: 'after-revoke' });
    expect(create.status).toBe(403);
  });

  it('two first saves at once through PUT /api/permissions/:userId leave one row and fail neither', async () => {
    const admin = await account('perm_admin2', { admin: true });
    const user = await account('perm_norow');

    const results = await Promise.all(
      [{ create_squad: true }, { create_archive: true }].map((body) =>
        request(app).put(`/api/permissions/${user.id}`).set(admin.auth).send(body)
      )
    );

    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(await rowsFor(user.id)).toEqual([{ create_squad: 1, create_archive: 1, create_log: 1 }]);
  });

  it('PUT /api/permissions/:userId refuses a workspace owner, for a member and for themselves', async () => {
    const owner = await account('perm_owner');
    const member = await account('perm_member');
    const ws = await c2_query('INSERT INTO workspaces (name, owner_id) VALUES (?, ?)', ['perm-ws', owner.id]);
    const squad = await c2_query('INSERT INTO squads (workspace_id, name, created_by) VALUES (?, ?, ?)', [
      ws.insertId,
      'perm-squad',
      owner.id,
    ]);
    for (const { id } of [owner, member]) {
      await c2_query('INSERT INTO squad_members (squad_id, user_id) VALUES (?, ?)', [squad.insertId, id]);
      await c2_query(
        'INSERT INTO permissions (user_id, create_squad, create_archive, create_log) VALUES (?, FALSE, FALSE, FALSE)',
        [id]
      );
    }

    for (const target of [member, owner]) {
      const res = await request(app)
        .put(`/api/permissions/${target.id}`)
        .set(owner.auth)
        .send({ create_squad: true, create_archive: true, create_log: true });
      expect(res.status).toBe(403);
      expect(await rowsFor(target.id)).toEqual([NONE]);
    }
  });

  it.each([[0], [null], ['']])('create_log sent as %j grants nothing, with or without a row', async (value) => {
    const tag = JSON.stringify(value).replace(/\W/g, 'e') || 'x';
    const admin = await account(`perm_adm_${tag}`, { admin: true });
    const without = await account(`perm_new_${tag}`);
    const withRow = await account(`perm_old_${tag}`);
    await createDefaultPermissions(withRow.id);

    for (const target of [without, withRow]) {
      const res = await request(app).put(`/api/permissions/${target.id}`).set(admin.auth).send({ create_log: value });
      expect(res.status).toBe(200);
      const [row] = await rowsFor(target.id);
      expect(row.create_log).toBe(0);
    }
  });

  it('PUT /api/permissions/:userId changes only the fields it is sent', async () => {
    const admin = await account('perm_admin3', { admin: true });
    const user = await account('perm_partial');
    await createDefaultPermissions(user.id);

    const res = await request(app).put(`/api/permissions/${user.id}`).set(admin.auth).send({ create_log: false });

    expect(res.status).toBe(200);
    expect(await rowsFor(user.id)).toEqual([{ create_squad: 1, create_archive: 1, create_log: 0 }]);
  });
});

/** A tracked install from before this migration: no unique key, every other file recorded. */
async function installBeforeThisMigration() {
  const schema = throwawaySchemaName();
  const conn = await openAdminConnection();
  await buildSchemaFromInitSql(conn, schema);
  const query = queryVia(conn);

  const keyed = await query(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'permissions' AND INDEX_NAME = ?`,
    [schema, KEY]
  );
  if (keyed.length) await query(UNDO_ON_INIT_SQL[MIGRATION]);

  await ensureBookkeeping(query);
  for (const filename of listMigrationFiles(MIGRATIONS_DIR).filter(f => f !== MIGRATION)) {
    const contents = readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');
    await query('INSERT INTO schema_migrations (filename, checksum, applied_ms) VALUES (?, ?, 0)', [
      filename,
      sha256(contents),
    ]);
  }
  return { conn, query, schema };
}

describe(`${MIGRATION} on an install that already holds duplicate rows`, () => {
  it('keeps the newest row of each user, and a second run changes nothing', async () => {
    const { conn, query, schema } = await installBeforeThisMigration();
    try {
      for (const name of ['revoked', 'regranted', 'single', 'never_saved']) {
        await query('INSERT INTO users (name, email) VALUES (?, ?)', [name, `${name}@example.com`]);
      }
      const ids = Object.fromEntries((await query('SELECT name, id FROM users')).map(u => [u.name, u.id]));
      const save = (userId, squad, archive, log) =>
        query(
          'INSERT INTO permissions (user_id, create_squad, create_archive, create_log) VALUES (?, ?, ?, ?)',
          [userId, squad, archive, log]
        );
      // Interleaved, so "newest" has to be decided per user.
      await save(ids.revoked, true, true, true);
      await save(ids.regranted, true, true, true);
      await save(ids.single, false, true, false);
      await save(ids.regranted, false, false, false);
      await save(ids.revoked, false, false, false);
      await save(ids.regranted, false, true, false);
      await save(null, true, true, true);
      await save(null, false, false, false);

      const snapshot = () =>
        query('SELECT user_id, create_squad, create_archive, create_log FROM permissions ORDER BY user_id, id');
      const expected = [
        { user_id: null, create_squad: 1, create_archive: 1, create_log: 1 },
        { user_id: null, ...NONE },
        { user_id: ids.revoked, ...NONE },
        { user_id: ids.regranted, create_squad: 0, create_archive: 1, create_log: 0 },
        { user_id: ids.single, create_squad: 0, create_archive: 1, create_log: 0 },
      ];

      const first = await runMigrations({ query, dir: MIGRATIONS_DIR, log: () => {} });
      expect(first.applied).toEqual([MIGRATION]);
      expect(await snapshot()).toEqual(expected);

      const second = await runMigrations({ query, dir: MIGRATIONS_DIR, log: () => {} });
      expect(second.applied).toEqual([]);
      expect(await snapshot()).toEqual(expected);

      // Sent by hand a second time, it refuses at the ALTER and deletes nothing.
      const body = readFileSync(path.join(MIGRATIONS_DIR, MIGRATION), 'utf8');
      await expect(conn.query(body)).rejects.toMatchObject({ code: 'ER_DUP_KEYNAME' });
      expect(await snapshot()).toEqual(expected);

      await expect(save(ids.revoked, true, true, true)).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    } finally {
      await dropSchema(conn, schema);
      await conn.end();
    }
  });
});

describe('booting server.js on an install that has not run the migration', () => {
  afterEach(killChildren);

  it('refuses to listen and names the migration, then boots once it has run', async () => {
    const { conn, query, schema } = await installBeforeThisMigration();
    const admin = { username: 'boot_admin', password: 'Boot-Passw0rd!', email: 'boot_admin@example.com' };
    try {
      const port = await freePort();
      const run = spawn(SERVER, childEnv({
        NODE_ENV: 'production',
        PORT: String(port),
        APP_URL: `http://127.0.0.1:${port}`,
        ADMIN_USERNAME: admin.username,
        ADMIN_PASSWORD: admin.password,
        ADMIN_EMAIL: admin.email,
        DB_NAME: schema,
      }));
      let timer;
      const ended = await Promise.race([
        run.closed,
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), 30_000); }),
      ]);
      clearTimeout(timer);

      expect(ended, `server.js kept running:\n${run.out.stdout}`).not.toBeNull();
      expect(ended.code).toBe(1);
      expect(ended.stderr).toContain(`permissions.${KEY} (${MIGRATION})`);
      // It stopped before the admin sync wrote anything.
      expect(await query('SELECT id FROM users')).toEqual([]);

      await runMigrations({ query, dir: MIGRATIONS_DIR, log: () => {} });
      await killChildren();
      await startServerOnFreePort(admin, { DB_NAME: schema });
    } finally {
      await killChildren();
      await dropSchema(conn, schema);
      await conn.end();
    }
  }, 120_000);
});
