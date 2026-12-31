import { diffGradeSnapshots } from '../../public/grade-changes.js';
export { diffGradeSnapshots };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Central default for both Pages Functions (including frontend status) and the Push Worker.
// Override with REALTIME_NOTIFICATIONS_ENABLED="true" or "false" in environment variables.
export const REALTIME_NOTIFICATIONS_DEFAULT = false;

export function realtimeNotificationsEnabled(env) {
  if (env?.REALTIME_NOTIFICATIONS_ENABLED === 'true') return true;
  if (env?.REALTIME_NOTIFICATIONS_ENABLED === 'false') return false;
  return REALTIME_NOTIFICATIONS_DEFAULT;
}

export async function sealRealtimeState(value, secret, deviceId) {
  const key = await encryptionKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name: 'AES-GCM',
    iv,
    additionalData: encoder.encode(String(deviceId || ''))
  }, key, encoder.encode(JSON.stringify(value)));
  return {
    iv: base64UrlEncode(iv),
    ciphertext: base64UrlEncode(new Uint8Array(ciphertext))
  };
}

export async function openRealtimeState(record, secret, deviceId) {
  const key = await encryptionKey(secret);
  const plaintext = await crypto.subtle.decrypt({
    name: 'AES-GCM',
    iv: base64UrlDecode(record.state_iv),
    additionalData: encoder.encode(String(deviceId || ''))
  }, key, base64UrlDecode(record.state_ciphertext));
  return JSON.parse(decoder.decode(plaintext));
}

export function requireRealtimeSecret(env) {
  const secret = String(env?.WEBTESS_CREDENTIALS_KEY || '');
  if (secret.length < 32) {
    throw Object.assign(new Error('Realtime credential encryption is not configured.'), { status: 500 });
  }
  return secret;
}

export function resolveInviteSlot(value, configuredCodes) {
  const candidate = String(value || '').trim();
  const codes = String(configuredCodes || '').split(',').map((code) => code.trim()).filter(Boolean).slice(0, 5);
  if (codes.length !== 5) {
    throw Object.assign(new Error('Beta invitation codes are not configured.'), { status: 500 });
  }
  const index = codes.findIndex((code) => constantTimeEqual(code, candidate));
  if (index < 0) throw Object.assign(new Error('邀请码无效。'), { status: 403 });
  return index + 1;
}

export function compactGradeSnapshot(grades) {
  return (Array.isArray(grades) ? grades : []).slice(0, 16).map((grade) => ({
    subject: String(grade?.subject || '').trim().slice(0, 100),
    score: nullableRoundedNumber(grade?.score),
    assignments: (Array.isArray(grade?.assignments) ? grade.assignments : []).filter((item) => !item?.excused).slice(0, 80).map((item) => ({
      id: String(item?.id || '').slice(0, 100),
      ...(item?.spreadsheetId ? { spreadsheetId: String(item.spreadsheetId) } : {}),
      categoryId: String(item?.categoryId || '').slice(0, 100),
      category: String(item?.category || '').trim().slice(0, 160),
      title: String(item?.title || '').trim().slice(0, 240),
      earned: nullableRoundedNumber(item?.earned),
      possible: nullableRoundedNumber(item?.possible),
      scorePercent: roundedNumber(item?.scorePercent),
      ...(item?.itemWeight !== undefined ? { itemWeight: nullableRoundedNumber(item.itemWeight) } : {})
    }))
  })).filter((grade) => grade.subject && (grade.score !== null || grade.assignments.length));
}

export function isRealtimeCheckDue(row, now = new Date()) {
  const local = localParts(now, row.timezone);
  if (!local) return false;
  if (local.hour < 6 || local.hour >= 24) return false;
  const minuteSlot = Math.floor(now.getTime() / 60_000) % 5 + 1;
  return Number(row.slot) === minuteSlot;
}

export function createGradeChangePayload(changes) {
  const shown = (changes || []).slice(0, 2);
  const body = shown.map((change) => {
    const prefix = `${change.subject} · ${change.label}`;
    if (change.type.endsWith('-removed')) return `${prefix}：已移除`;
    if (change.type.endsWith('-added')) return `${prefix}：新增 ${displayScore(change.after)}`;
    if (change.type === 'assignment-points') {
      const points = (value) => `${value.earned ?? '—'} / ${value.possible ?? '—'}`;
      return `${prefix}：得分 ${points(change.before)} → ${points(change.after)}`;
    }
    if (change.type === 'assignment-weight') return `${prefix}：权重 ${displayScore(change.before)} → ${displayScore(change.after)}`;
    return `${prefix}：${displayScore(change.before)} → ${displayScore(change.after)}`;
  }).join('；');
  const remaining = Math.max(0, (changes || []).length - shown.length);
  return {
    title: 'WebTESS 成绩更新',
    body: `${body}${remaining ? `；另有 ${remaining} 项变化` : ''}`,
    tag: `grade-change-${Date.now()}`,
    url: '/'
  };
}

function roundedNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round((number + Number.EPSILON) * 100) / 100 : null;
}

function nullableRoundedNumber(value) {
  return value === null || value === undefined || value === '' ? null : roundedNumber(value);
}

function displayScore(value) {
  return value === null || value === undefined ? '—' : `${Math.round(Number(value) * 100) / 100}%`;
}

function localParts(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return { hour: Number(values.hour) };
  } catch {
    return null;
  }
}

async function encryptionKey(secret) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(secret)));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function constantTimeEqual(a, b) {
  const left = encoder.encode(String(a));
  const right = encoder.encode(String(b));
  let mismatch = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index++) mismatch |= (left[index] || 0) ^ (right[index] || 0);
  return mismatch === 0;
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(value) {
  const text = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(text + '='.repeat((4 - text.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
