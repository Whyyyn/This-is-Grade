import { scrapeGradesWithSession, WebtessError } from '../_lib/webtess.js';
import { createUserSession } from '../_lib/auth.js';
import { compactGradeSnapshot, realtimeNotificationsEnabled, requireRealtimeSecret, sealRealtimeState } from '../_lib/realtime.js';

const jsonHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store'
};

export async function onRequestOptions() {
  return new Response(null, { headers: corsHeaders() });
}

export async function onRequestPost(context) {
  try {
    const body = await context.request.json();
    const email = String(body.email || '').trim();
    const password = String(body.password || '');
    const includeRecentActivity = body.includeRecentActivity === true;
    const scraped = await scrapeGradesWithSession({
      email,
      password,
      url: String(body.url || 'https://harts.systems/webtess/parent.jsp'),
      includeRecentActivity
    });
    const grades = scraped.grades;
    if (realtimeNotificationsEnabled(context.env)) {
      await refreshRealtimeAccount(context, body.realtimeDeviceId, email, password, scraped).catch((error) => {
        console.warn('realtime_sync_failed', classifyRealtimeSyncError(error));
      });
    }
    const extraHeaders = {};
    try {
      const session = await createUserSession(email, context.env, context.request);
      extraHeaders['Set-Cookie'] = session.cookie;
      extraHeaders['X-History-Account'] = session.userId;
    } catch {
      extraHeaders['X-History-Disabled'] = 'missing-session-secret';
    }
    return json(includeRecentActivity ? { grades, recentActivity: scraped.recentActivity } : grades, 200, extraHeaders);
  } catch (error) {
    const known = error instanceof WebtessError;
    const code = known ? error.code : 'internal_error';
    // Log only controlled metadata: upstream HTML/errors may contain credentials or grades.
    console.warn('webtess_scrape_failed', {
      code,
      ...(known ? { stage: error.stage, upstreamStatus: error.upstreamStatus } : {})
    });
    return json({ error: known ? error.message : '查询服务暂时异常，请稍后重试。', code }, known ? error.status : 500);
  }
}

async function refreshRealtimeAccount(context, rawDeviceId, email, password, scraped) {
  const deviceId = String(rawDeviceId || '');
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(deviceId) || !context.env?.DB) return;
  let stage = 'lookup';
  try {
    const existing = await context.env.DB.prepare(
      'SELECT device_id FROM realtime_beta_accounts WHERE device_id = ? AND enabled = 1 LIMIT 1'
    ).bind(deviceId).first();
    if (!existing) return;
    stage = 'seal';
    const secret = requireRealtimeSecret(context.env);
    const sealed = await sealRealtimeState({
      version: 1,
      email,
      password,
      sessionCookie: scraped.sessionCookie,
      snapshot: compactGradeSnapshot(scraped.grades)
    }, secret, deviceId);
    stage = 'update';
    const now = new Date().toISOString();
    await context.env.DB.prepare(
      `UPDATE realtime_beta_accounts SET state_iv = ?, state_ciphertext = ?,
         consecutive_failures = 0, last_error_code = NULL, last_checked_at = ?,
         last_success_at = ?, updated_at = ? WHERE device_id = ?`
    ).bind(sealed.iv, sealed.ciphertext, now, now, now, deviceId).run();
  } catch (error) {
    const wrapped = error && typeof error === 'object' ? error : new Error('sync failed');
    wrapped.syncStage = stage;
    throw wrapped;
  }
}

function classifyRealtimeSyncError(error) {
  const msg = String(error?.message || '');
  const errorName = typeof error?.name === 'string' ? error.name.slice(0, 40) : 'Error';
  let code = 'sync_failed';
  if (/encryption is not configured/i.test(msg)) code = 'missing_credentials_key';
  else if (/no such table/i.test(msg)) code = 'missing_table';
  else if (['OperationError', 'DataError'].includes(error?.name)) code = 'crypto_error';
  else if (/d1|sqlite|sql|database/i.test(msg)) code = 'database_error';
  return {
    code,
    stage: error?.syncStage || 'unknown',
    errorName
  };
}

export async function onRequestGet() {
  return json({ error: 'Use POST /api/scrape.' }, 405);
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...jsonHeaders, ...corsHeaders(), ...extraHeaders }
  });
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization'
  };
}
