import { describe, it, expect } from 'vitest';
import { c2_query } from '../../mysql_connect.js';
import { missingReleaseColumns, RELEASE_COLUMNS, missingReleaseKeys } from '../../services/release-schema.js';

const schemaWith = (...pairs) => pairs.map(([TABLE_NAME, COLUMN_NAME]) => ({ TABLE_NAME, COLUMN_NAME }));
const everything = () => schemaWith(...RELEASE_COLUMNS.map(([t, c]) => [t, c]));

describe('missingReleaseColumns (W6-CDX-9, the boot check)', () => {
  it('answers nothing missing when every column this release reads is there', async () => {
    c2_query.mockResolvedValueOnce(everything());
    expect(await missingReleaseColumns()).toEqual([]);
  });

  it('names the migration for each column that is missing, so the boot can say what to run', async () => {
    c2_query.mockResolvedValueOnce(everything().filter((r) => !(r.TABLE_NAME === 'users' && r.COLUMN_NAME === 'deactivated_at')));
    expect(await missingReleaseColumns()).toEqual([
      ['users', 'deactivated_at', '2026-10-12-user-deactivation.sql'],
    ]);
  });

  it('answers null, not "all missing", when the schema reads empty: that is no evidence', async () => {
    c2_query.mockResolvedValueOnce([]);
    expect(await missingReleaseColumns()).toBeNull();
  });
});

describe('missingReleaseKeys (the unique keys the writers upsert against)', () => {
  const key = (NON_UNIQUE) => ({ TABLE_NAME: 'permissions', INDEX_NAME: 'uq_permissions_user', NON_UNIQUE });
  const other = { TABLE_NAME: 'users', INDEX_NAME: 'PRIMARY', NON_UNIQUE: 0 };
  const missing = [['permissions', 'uq_permissions_user', '2026-10-18-permissions-one-row-per-user.sql']];

  it('answers nothing missing when the unique key is there', async () => {
    c2_query.mockResolvedValueOnce([other, key(0)]);
    expect(await missingReleaseKeys()).toEqual([]);
  });

  it('names the migration when the key is absent', async () => {
    c2_query.mockResolvedValueOnce([other]);
    expect(await missingReleaseKeys()).toEqual(missing);
  });

  it('counts an index of that name that is not unique as missing', async () => {
    c2_query.mockResolvedValueOnce([other, key(1)]);
    expect(await missingReleaseKeys()).toEqual(missing);
  });

  it('answers null when the schema reads empty', async () => {
    c2_query.mockResolvedValueOnce([]);
    expect(await missingReleaseKeys()).toBeNull();
  });
});
