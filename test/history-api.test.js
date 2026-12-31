import test from 'node:test';
import assert from 'node:assert/strict';
import { createUserSession } from '../functions/_lib/auth.js';
import { onRequestGet, onRequestPost, onRequestDelete, onRequestOptions } from '../functions/api/history.js';

const SESSION_SECRET = 'test-session-secret-more-than-24-chars';

function createMockHistoryDb({ failSqlMatch = null } = {}) {
  const rows = [];
  return {
    rows,
    async batch(statements) {
      const backup = rows.map((r) => ({ ...r }));
      const results = [];
      try {
        for (const stmt of statements) results.push(await stmt.run());
        return results;
      } catch (error) {
        rows.length = 0;
        rows.push(...backup);
        throw error;
      }
    },
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (/FROM encrypted_grade_snapshots/i.test(sql) && /AND \(created_at < \? OR \(created_at = \? AND id < \?\)\)/i.test(sql)) {
                const [userId, c1, c2, id, limit] = args;
                const filtered = rows
                  .filter((r) => r.user_id === userId && (r.created_at < c1 || (r.created_at === c2 && r.id < id)))
                  .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
                  .slice(0, limit);
                return { results: filtered.map((r) => ({ ...r })) };
              }
              if (/FROM encrypted_grade_snapshots/i.test(sql)) {
                const [userId, limit] = args;
                const filtered = rows
                  .filter((r) => r.user_id === userId)
                  .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
                  .slice(0, limit);
                return { results: filtered.map((r) => ({ ...r })) };
              }
              throw new Error(`Unexpected all() SQL: ${sql}`);
            },
            async run() {
              if (failSqlMatch && failSqlMatch.test(sql)) {
                throw new Error('Injected D1 failure');
              }
              if (/INSERT INTO encrypted_grade_snapshots/i.test(sql)) {
                const [id, user_id, created_at, salt, iv, ciphertext, schema_version] = args;
                rows.push({ id, user_id, created_at, salt, iv, ciphertext, schema_version });
                return { success: true };
              }
              if (/DELETE FROM encrypted_grade_snapshots[\s\S]*NOT IN/i.test(sql)) {
                const [userId, userId2, maxSnapshots] = args;
                assert.equal(userId, userId2);
                const keepIds = new Set(
                  rows
                    .filter((r) => r.user_id === userId)
                    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
                    .slice(0, maxSnapshots)
                    .map((r) => r.id)
                );
                for (let i = rows.length - 1; i >= 0; i--) {
                  if (rows[i].user_id === userId && !keepIds.has(rows[i].id)) rows.splice(i, 1);
                }
                return { success: true };
              }
              if (/DELETE FROM encrypted_grade_snapshots[\s\S]*created_at < \?/i.test(sql)) {
                const [userId, cutoff] = args;
                for (let i = rows.length - 1; i >= 0; i--) {
                  if (rows[i].user_id === userId && rows[i].created_at < cutoff) rows.splice(i, 1);
                }
                return { success: true };
              }
              if (/DELETE FROM encrypted_grade_snapshots WHERE user_id = \?/i.test(sql)) {
                const [userId] = args;
                for (let i = rows.length - 1; i >= 0; i--) {
                  if (rows[i].user_id === userId) rows.splice(i, 1);
                }
                return { success: true };
              }
              throw new Error(`Unexpected run() SQL: ${sql}`);
            }
          };
        }
      };
    }
  };
}

function validRecord() {
  return {
    salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
    iv: 'BBBBBBBBBBBBBBBB',
    ciphertext: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
    schema_version: 1
  };
}

async function makeSession(email, env) {
  const session = await createUserSession(email, env, new Request('https://grade.example/api/scrape'));
  return {
    userId: session.userId,
    cookie: session.cookie.split(';')[0]
  };
}

function makeRequest(path, { method = 'GET', cookie = '', accountId = '', body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (accountId !== null && accountId !== '') headers['X-History-Account'] = accountId;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(`https://grade.example${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
}

test('CORS preflight allows X-History-Account header', async () => {
  const res = await onRequestOptions();
  assert.match(res.headers.get('Access-Control-Allow-Headers') || '', /X-History-Account/);
});

test('cross-tab session mismatch rejects GET, POST, and DELETE with 409 without touching data', async () => {
  const DB = createMockHistoryDb();
  const env = { DB, SESSION_SECRET };
  const alice = await makeSession('alice@example.com', env);
  const bob = await makeSession('bob@example.com', env);

  const bobSave = await onRequestPost({
    request: makeRequest('/api/history', { method: 'POST', cookie: bob.cookie, accountId: bob.userId, body: validRecord() }),
    env
  });
  assert.equal(bobSave.status, 200);
  assert.equal(DB.rows.length, 1);

  for (const [fn, method, body] of [
    [onRequestGet, 'GET', undefined],
    [onRequestPost, 'POST', validRecord()],
    [onRequestDelete, 'DELETE', undefined]
  ]) {
    const res = await fn({
      request: makeRequest('/api/history', { method, cookie: bob.cookie, accountId: alice.userId, body }),
      env
    });
    assert.equal(res.status, 409, `${method} should reject mismatched account`);
    assert.equal((await res.json()).code, 'account_mismatch');
  }
  assert.equal(DB.rows.length, 1);
  assert.equal(DB.rows[0].user_id, bob.userId);
});

test('missing X-History-Account header returns 409 account_required', async () => {
  const DB = createMockHistoryDb();
  const env = { DB, SESSION_SECRET };
  const alice = await makeSession('alice@example.com', env);

  const res = await onRequestDelete({
    request: makeRequest('/api/history', { method: 'DELETE', cookie: alice.cookie, accountId: null }),
    env
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'account_required');
});

test('valid matching account succeeds for POST, GET, and DELETE and stays isolated per user', async () => {
  const DB = createMockHistoryDb();
  const env = { DB, SESSION_SECRET };
  const alice = await makeSession('alice@example.com', env);
  const bob = await makeSession('bob@example.com', env);

  await onRequestPost({
    request: makeRequest('/api/history', { method: 'POST', cookie: alice.cookie, accountId: alice.userId, body: validRecord() }),
    env
  });
  await onRequestPost({
    request: makeRequest('/api/history', { method: 'POST', cookie: bob.cookie, accountId: bob.userId, body: validRecord() }),
    env
  });

  const del = await onRequestDelete({
    request: makeRequest('/api/history', { method: 'DELETE', cookie: alice.cookie, accountId: alice.userId }),
    env
  });
  assert.equal(del.status, 200);
  assert.equal(DB.rows.length, 1);
  assert.equal(DB.rows[0].user_id, bob.userId);
});

test('keyset pagination splits equal-timestamp groups across page boundaries with no gaps or duplicates', async () => {
  const DB = createMockHistoryDb();
  const env = { DB, SESSION_SECRET };
  const alice = await makeSession('alice@example.com', env);
  const baseTime = Date.parse('2026-10-01T00:00:00.000Z');
  for (let i = 0; i < 255; i++) {
    // Group every 5 rows onto the exact same timestamp; limit=103 splits inside a group.
    const createdAt = new Date(baseTime + Math.floor(i / 5) * 60_000).toISOString();
    DB.rows.push({
      id: `snap-${String(i).padStart(4, '0')}`,
      user_id: alice.userId,
      created_at: createdAt,
      ...validRecord()
    });
  }

  const pages = [];
  let cursor = '';
  for (;;) {
    const query = cursor ? `?limit=103&cursor=${encodeURIComponent(cursor)}` : '?limit=103';
    const res = await onRequestGet({
      request: makeRequest(`/api/history${query}`, { cookie: alice.cookie, accountId: alice.userId }),
      env
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    pages.push(data);
    if (!data.hasMore) {
      assert.equal(data.nextCursor, null);
      break;
    }
    assert.ok(data.nextCursor);
    cursor = data.nextCursor;
  }

  assert.deepEqual(pages.map((p) => p.snapshots.length), [103, 103, 49]);
  assert.deepEqual(pages.map((p) => p.hasMore), [true, true, false]);
  // Verify adjacent pages genuinely split an equal-timestamp group at the boundary.
  assert.equal(pages[0].snapshots[0].created_at, pages[1].snapshots.at(-1).created_at);
  assert.equal(pages[1].snapshots[0].created_at, pages[2].snapshots.at(-1).created_at);

  const reassembled = pages.reverse().flatMap((p) => p.snapshots);
  assert.equal(reassembled.length, 255);
  assert.equal(new Set(reassembled.map((r) => r.id)).size, 255);
  for (let i = 1; i < reassembled.length; i++) {
    const prev = reassembled[i - 1];
    const curr = reassembled[i];
    assert.ok(
      prev.created_at < curr.created_at || (prev.created_at === curr.created_at && prev.id < curr.id),
      `Expected ascending order at index ${i}`
    );
  }

  const badCursor = await onRequestGet({
    request: makeRequest('/api/history?limit=10&cursor=not-valid-base64!', { cookie: alice.cookie, accountId: alice.userId }),
    env
  });
  assert.equal(badCursor.status, 400);
});

test('retention policy rejects malformed env values before writing or deleting any snapshots', async () => {
  const DB = createMockHistoryDb();
  const alice = await makeSession('alice@example.com', { DB, SESSION_SECRET });
  DB.rows.push({
    id: 'alice-keep',
    user_id: alice.userId,
    created_at: new Date().toISOString(),
    ...validRecord()
  });

  const invalidConfigs = [
    { HISTORY_RETENTION_MAX_SNAPSHOTS: '1_000' },
    { HISTORY_RETENTION_MAX_SNAPSHOTS: '1e3' },
    { HISTORY_RETENTION_MAX_SNAPSHOTS: '0' },
    { HISTORY_RETENTION_MAX_SNAPSHOTS: '-5' },
    { HISTORY_RETENTION_MAX_SNAPSHOTS: '1000001' },
    { HISTORY_RETENTION_DAYS: '30d' },
    { HISTORY_RETENTION_DAYS: '40000' }
  ];

  for (const config of invalidConfigs) {
    const res = await onRequestPost({
      request: makeRequest('/api/history', { method: 'POST', cookie: alice.cookie, accountId: alice.userId, body: validRecord() }),
      env: { DB, SESSION_SECRET, ...config }
    });
    assert.equal(res.status, 500, `Expected 500 for ${JSON.stringify(config)}`);
    assert.deepEqual(DB.rows.map((r) => r.id), ['alice-keep']);
  }
});

test('retention policy keeps all rows by default, prunes per user when configured, and rolls back on batch failure', async () => {
  const DB = createMockHistoryDb();
  const alice = await makeSession('alice@example.com', { DB, SESSION_SECRET });
  const bob = await makeSession('bob@example.com', { DB, SESSION_SECRET });

  for (let i = 0; i < 2; i++) {
    DB.rows.push({
      id: `bob-${i}`,
      user_id: bob.userId,
      created_at: new Date(Date.now() - 120 * 86_400_000 + i * 1000).toISOString(),
      ...validRecord()
    });
  }
  for (let i = 0; i < 4; i++) {
    DB.rows.push({
      id: `alice-old-${i}`,
      user_id: alice.userId,
      created_at: new Date(Date.now() - (50 - i) * 86_400_000).toISOString(),
      ...validRecord()
    });
  }

  // Default: no pruning.
  await onRequestPost({
    request: makeRequest('/api/history', { method: 'POST', cookie: alice.cookie, accountId: alice.userId, body: validRecord() }),
    env: { DB, SESSION_SECRET }
  });
  assert.equal(DB.rows.filter((r) => r.user_id === alice.userId).length, 5);

  // Max snapshots = 3 keeps newest 3 for Alice only.
  await onRequestPost({
    request: makeRequest('/api/history', { method: 'POST', cookie: alice.cookie, accountId: alice.userId, body: validRecord() }),
    env: { DB, SESSION_SECRET, HISTORY_RETENTION_MAX_SNAPSHOTS: '3' }
  });
  assert.equal(DB.rows.filter((r) => r.user_id === alice.userId).length, 3);
  assert.equal(DB.rows.filter((r) => r.user_id === bob.userId).length, 2);

  // Max days = 30 prunes Alice's older snapshots only.
  DB.rows.push({
    id: 'alice-ancient',
    user_id: alice.userId,
    created_at: new Date(Date.now() - 90 * 86_400_000).toISOString(),
    ...validRecord()
  });
  await onRequestPost({
    request: makeRequest('/api/history', { method: 'POST', cookie: alice.cookie, accountId: alice.userId, body: validRecord() }),
    env: { DB, SESSION_SECRET, HISTORY_RETENTION_DAYS: '30' }
  });
  assert.equal(DB.rows.some((r) => r.id === 'alice-ancient'), false);
  assert.equal(DB.rows.filter((r) => r.user_id === bob.userId).length, 2);

  // Atomic rollback: failure during retention DELETE rolls back the INSERT.
  const failingDb = createMockHistoryDb({ failSqlMatch: /DELETE FROM encrypted_grade_snapshots/i });
  failingDb.rows.push({
    id: 'existing-1',
    user_id: alice.userId,
    created_at: new Date().toISOString(),
    ...validRecord()
  });
  const failRes = await onRequestPost({
    request: makeRequest('/api/history', { method: 'POST', cookie: alice.cookie, accountId: alice.userId, body: validRecord() }),
    env: { DB: failingDb, SESSION_SECRET, HISTORY_RETENTION_MAX_SNAPSHOTS: '1' }
  });
  assert.equal(failRes.status, 500);
  assert.deepEqual(failingDb.rows.map((r) => r.id), ['existing-1']);
});
