-- One permissions row per user.
--
-- permissions had no unique key on user_id, so the upsert in
-- PUT /api/admin/users/:id/permissions never found a row to update: every save
-- added another one, and the readers (LIMIT 1) kept answering from the oldest.
-- A permission an admin revoked stayed in effect.
--
-- ── WHICH ROW SURVIVES ───────────────────────────────────────────────────
--
-- The newest (highest id) for each user. It holds the latest saved value of
-- all three flags: an admin save inserted a new row carrying all three, and
-- PUT /api/permissions/:userId updated EVERY row of the user (inserting only
-- when there was none), so every later change reached the newest row too.
-- The older rows are deleted. Rows with a NULL user_id belong to nobody and
-- are left alone.
--
-- ── REVIEW BEFORE YOU RUN IT ─────────────────────────────────────────────
--
-- The latest save is not necessarily what was meant. The admin form reloaded
-- the OLDEST row, so after a revocation it still showed the permission as
-- granted, and saving it again for any other change put the permission back.
-- This migration does not restore such a revocation. Take a dump, then list
-- everyone who was saved more than once, oldest row first:
--
--   SELECT p.user_id, u.email, p.id, p.create_squad, p.create_archive, p.create_log
--     FROM permissions p JOIN users u ON u.id = p.user_id
--    WHERE p.user_id IN (SELECT user_id FROM permissions GROUP BY user_id HAVING COUNT(*) > 1)
--    ORDER BY p.user_id, p.id
--
-- The last row of each user is what will be enforced; the first is what is
-- enforced today. Correct anything wrong in Admin, Users AFTER migrating.
-- PUT /api/permissions/:userId changed rows in place and left no history, and
-- workspace owners could call it, so also check the flags of every account
-- afterwards. A row edited by hand in SQL is outside the rule above too: if you
-- changed an older row that way, repeat the change after migrating.
--
-- Stop the app first: a save made by the old code between the two statements
-- adds a duplicate and the ALTER fails with ER_DUP_ENTRY. Nothing is lost by
-- then, so run it again.
--
-- Not idempotent as a whole, like the other ALTER migrations here: the runner
-- never re-runs a recorded file, and a second application deletes nothing and
-- fails with ER_DUP_KEYNAME. To undo the key (the deleted rows stay deleted):
--   ALTER TABLE permissions ADD INDEX user_id (user_id), DROP INDEX uq_permissions_user;

DELETE older FROM permissions AS older
  JOIN permissions AS newer
    ON newer.user_id = older.user_id AND newer.id > older.id;

ALTER TABLE permissions
  ADD UNIQUE KEY uq_permissions_user (user_id);
