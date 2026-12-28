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
-- PUT /api/permissions/:userId updates EVERY row of the user (inserting only
-- when there is none), so every later change reached the newest row too.
-- The older rows are deleted. Rows with a NULL user_id belong to nobody and
-- are left alone.
--
-- This changes what is enforced for any user whose rows differ: from the
-- oldest row to the newest. Take a dump first. To list those users before
-- running it:
--
--   SELECT user_id FROM permissions WHERE user_id IS NOT NULL GROUP BY user_id
--    HAVING COUNT(DISTINCT CONCAT_WS(',', create_squad, create_archive, create_log)) > 1
--
-- A row edited by hand in SQL is the one case the rule above cannot see. If you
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
