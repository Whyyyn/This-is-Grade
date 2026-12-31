import { requireUserSession, timingSafeEqual } from '../_lib/auth.js';

const jsonHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store'
};

export async function onRequestOptions() {
  return new Response(null, { headers: corsHeaders() });
}

export async function onRequestGet(context) {
  try {
    const { userId } = await requireUserSession(context.request, context.env);
    requireMatchingAccount(context.request, userId);
    const db = requireDb(context.env);
    const url = new URL(context.request.url);
    const limit = clampInt(url.searchParams.get('limit'), 1, 200, 60);
    const cursorParam = url.searchParams.get('cursor');
    const cursor = cursorParam ? decodeCursor(cursorParam) : null;
    const result = cursor
      ? await db.prepare(
        `SELECT id, created_at, salt, iv, ciphertext, schema_version
         FROM encrypted_grade_snapshots
         WHERE user_id = ?
           AND (created_at < ? OR (created_at = ? AND id < ?))
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      ).bind(userId, cursor.created_at, cursor.created_at, cursor.id, limit + 1).all()
      : await db.prepare(
        `SELECT id, created_at, salt, iv, ciphertext, schema_version
         FROM encrypted_grade_snapshots
         WHERE user_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      ).bind(userId, limit + 1).all();
    const rows = result.results || [];
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const oldest = pageRows.at(-1);
    const nextCursor = hasMore && oldest ? encodeCursor({ created_at: oldest.created_at, id: oldest.id }) : null;
    return json({ snapshots: pageRows.reverse(), hasMore, nextCursor });
  } catch (error) {
    return json({ error: safeError(error), ...(error.code ? { code: error.code } : {}) }, error.status || 500);
  }
}

export async function onRequestPost(context) {
  try {
    const { userId } = await requireUserSession(context.request, context.env);
    requireMatchingAccount(context.request, userId);
    const db = requireDb(context.env);
    const retention = parseRetentionConfig(context.env);
    const body = await context.request.json();
    const record = validateEncryptedRecord(body);
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const statements = [
      db.prepare(
        `INSERT INTO encrypted_grade_snapshots
         (id, user_id, created_at, salt, iv, ciphertext, schema_version)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(id, userId, createdAt, record.salt, record.iv, record.ciphertext, record.schema_version),
      ...buildRetentionStatements(db, userId, retention, createdAt)
    ];
    if (statements.length === 1) {
      await statements[0].run();
    } else if (typeof db.batch === 'function') {
      await db.batch(statements);
    } else {
      throw Object.assign(new Error('Database batch transactions are required for retention policy.'), { status: 500 });
    }
    return json({ id, created_at: createdAt });
  } catch (error) {
    return json({ error: safeError(error), ...(error.code ? { code: error.code } : {}) }, error.status || 500);
  }
}

export async function onRequestDelete(context) {
  try {
    const { userId } = await requireUserSession(context.request, context.env);
    requireMatchingAccount(context.request, userId);
    const db = requireDb(context.env);
    await db.prepare('DELETE FROM encrypted_grade_snapshots WHERE user_id = ?').bind(userId).run();
    return json({ ok: true });
  } catch (error) {
    return json({ error: safeError(error), ...(error.code ? { code: error.code } : {}) }, error.status || 500);
  }
}

function requireMatchingAccount(request, userId) {
  const expected = String(request.headers.get('X-History-Account') || '').trim();
  if (!expected) {
    throw Object.assign(new Error('请先在当前标签页重新抓取一次成绩后再操作历史记录。'), {
      status: 409,
      code: 'account_required'
    });
  }
  if (!timingSafeEqual(expected, userId)) {
    throw Object.assign(new Error('其他标签页已切换账号，请先在本页重新抓取当前账号的成绩后再操作。'), {
      status: 409,
      code: 'account_mismatch'
    });
  }
}

function encodeCursor({ created_at, id }) {
  const bytes = new TextEncoder().encode(JSON.stringify({ created_at, id }));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeCursor(raw) {
  try {
    const padded = String(raw).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - String(raw).length % 4) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    const createdAt = parsed?.created_at;
    const id = parsed?.id;
    if (
      typeof createdAt !== 'string' || !createdAt || createdAt.length > 128
      || typeof id !== 'string' || !id || id.length > 128
    ) {
      throw new Error('Invalid pagination cursor.');
    }
    return { created_at: createdAt, id };
  } catch {
    throw Object.assign(new Error('Invalid pagination cursor.'), { status: 400 });
  }
}

function parseRetentionConfig(env) {
  return {
    maxSnapshots: parseStrictPositiveInt(env?.HISTORY_RETENTION_MAX_SNAPSHOTS, 1_000_000, 'HISTORY_RETENTION_MAX_SNAPSHOTS'),
    maxDays: parseStrictPositiveInt(env?.HISTORY_RETENTION_DAYS, 36_500, 'HISTORY_RETENTION_DAYS')
  };
}

function buildRetentionStatements(db, userId, retention, referenceIso) {
  const statements = [];
  if (retention.maxSnapshots) {
    statements.push(
      db.prepare(
        `DELETE FROM encrypted_grade_snapshots
         WHERE user_id = ?
           AND id NOT IN (
             SELECT id FROM encrypted_grade_snapshots
             WHERE user_id = ?
             ORDER BY created_at DESC, id DESC
             LIMIT ?
           )`
      ).bind(userId, userId, retention.maxSnapshots)
    );
  }
  if (retention.maxDays) {
    const cutoff = new Date(Date.parse(referenceIso) - retention.maxDays * 86_400_000).toISOString();
    statements.push(
      db.prepare(
        'DELETE FROM encrypted_grade_snapshots WHERE user_id = ? AND created_at < ?'
      ).bind(userId, cutoff)
    );
  }
  return statements;
}

function parseStrictPositiveInt(value, max, label) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (!/^[1-9]\d*$/.test(text)) {
    throw Object.assign(new Error(`Invalid ${label} retention configuration.`), { status: 500 });
  }
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw Object.assign(new Error(`Invalid ${label} retention configuration.`), { status: 500 });
  }
  return parsed;
}

function requireDb(env) {
  if (!env?.DB) throw Object.assign(new Error('History database is not configured.'), { status: 500 });
  return env.DB;
}

function validateEncryptedRecord(body) {
  const record = {
    salt: String(body?.salt || ''),
    iv: String(body?.iv || ''),
    ciphertext: String(body?.ciphertext || ''),
    schema_version: Number(body?.schema_version || 1)
  };
  if (!isBase64(record.salt) || record.salt.length < 16) throw Object.assign(new Error('Invalid encrypted payload.'), { status: 400 });
  if (!isBase64(record.iv) || record.iv.length < 12) throw Object.assign(new Error('Invalid encrypted payload.'), { status: 400 });
  if (!isBase64(record.ciphertext) || record.ciphertext.length < 24) throw Object.assign(new Error('Invalid encrypted payload.'), { status: 400 });
  if (record.schema_version !== 1) throw Object.assign(new Error('Unsupported schema version.'), { status: 400 });
  return record;
}

function isBase64(value) {
  return /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function clampInt(value, min, max, fallback) {
  const number = Number.parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...jsonHeaders, ...corsHeaders() }
  });
}

function safeError(error) {
  if (error.status === 401) return '请先成功抓取一次成绩。';
  if (error.status === 400 || error.status === 409) return error.message;
  return '历史功能暂时不可用。';
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-History-Account',
    'Access-Control-Allow-Credentials': 'true'
  };
}
