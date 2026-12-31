import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost as scrapeHandler } from '../functions/api/scrape.js';
import {
  onRequestGet as historyGet,
  onRequestPost as historyPost,
  onRequestDelete as historyDelete
} from '../functions/api/history.js';
import {
  onRequestGet as realtimeGet,
  onRequestDelete as realtimeDelete
} from '../functions/api/realtime.js';
import { createDashboardView } from '../public/dashboard-view.js';
import { createExampleHistory, createHistoryModule } from '../public/history-module.js';
import { createNotificationsModule } from '../public/notifications-module.js';
import { createDashboardScrapeController } from '../public/scrape-ui.js';

const SESSION_SECRET = 'integration-session-secret-more-than-24';

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.style = { setProperty() {} };
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = '';
    this.textContent = '';
    this._innerHTML = '';
    this.className = '';
    this.clientWidth = 800;
  }
  get childElementCount() { return this.children.length; }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(val) {
    this._innerHTML = String(val);
    this.children = [];
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node && typeof node === 'object') {
        node.parentElement = this;
        this.children.push(node);
      }
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatch(type, event = {}) {
    for (const fn of this.listeners.get(type) || []) fn({ target: this, currentTarget: this, preventDefault() {}, ...event });
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  insertRow() {
    const row = new FakeElement('tr');
    row.cells = [];
    row.parentElement = this;
    row.insertCell = () => {
      const cell = new FakeElement('td');
      row.cells.push(cell);
      row.append(cell);
      return cell;
    };
    this.append(row);
    return row;
  }
  closest() { return null; }
}

function setupFakeDom() {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  };
  const store = new Map();
  const localStorage = {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };
  const docEl = { dataset: { theme: 'sterile' } };
  const document = {
    documentElement: docEl,
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createTextNode: (text) => ({ textContent: String(text) }),
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const windowObj = {
    location: { href: 'https://grade.example/', search: '' },
    history: { replaceState() {} },
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout,
    clearTimeout,
    confirm: () => true
  };
  globalThis.document = document;
  globalThis.window = windowObj;
  Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true });
  return {
    localStorage,
    store,
    restore() {
      globalThis.document = prev.document;
      globalThis.window = prev.window;
      if (prev.localStorage) Object.defineProperty(globalThis, 'localStorage', prev.localStorage);
      else delete globalThis.localStorage;
      if (prev.navigator) Object.defineProperty(globalThis, 'navigator', prev.navigator);
      else delete globalThis.navigator;
    }
  };
}

function createSharedDb() {
  const snapshots = [];
  const realtimeAccounts = new Map();
  const pushSubs = new Map();
  return {
    snapshots,
    realtimeAccounts,
    pushSubs,
    async batch(statements) {
      const backup = snapshots.map((r) => ({ ...r }));
      try {
        const out = [];
        for (const stmt of statements) out.push(await stmt.run());
        return out;
      } catch (error) {
        snapshots.length = 0;
        snapshots.push(...backup);
        throw error;
      }
    },
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (/FROM encrypted_grade_snapshots/i.test(sql) && /AND \(created_at < \?/i.test(sql)) {
                const [userId, c1, c2, id, limit] = args;
                return {
                  results: snapshots
                    .filter((r) => r.user_id === userId && (r.created_at < c1 || (r.created_at === c2 && r.id < id)))
                    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
                    .slice(0, limit)
                };
              }
              if (/FROM encrypted_grade_snapshots/i.test(sql)) {
                const [userId, limit] = args;
                return {
                  results: snapshots
                    .filter((r) => r.user_id === userId)
                    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))
                    .slice(0, limit)
                };
              }
              throw new Error(`Unexpected all SQL: ${sql}`);
            },
            async first() {
              if (/FROM realtime_beta_accounts/i.test(sql)) return realtimeAccounts.get(args[0]) || null;
              if (/FROM push_subscriptions/i.test(sql)) return { ready: 1 };
              return null;
            },
            async run() {
              if (/INSERT INTO encrypted_grade_snapshots/i.test(sql)) {
                const [id, user_id, created_at, salt, iv, ciphertext, schema_version] = args;
                snapshots.push({ id, user_id, created_at, salt, iv, ciphertext, schema_version });
                return { success: true };
              }
              if (/DELETE FROM encrypted_grade_snapshots WHERE user_id = \?/i.test(sql)) {
                const [userId] = args;
                for (let i = snapshots.length - 1; i >= 0; i--) {
                  if (snapshots[i].user_id === userId) snapshots.splice(i, 1);
                }
                return { success: true };
              }
              if (/DELETE FROM realtime_beta_accounts WHERE device_id = \?/i.test(sql)) {
                realtimeAccounts.delete(args[0]);
                return { success: true };
              }
              if (/DELETE FROM push_subscriptions WHERE device_id = \?/i.test(sql)) {
                pushSubs.delete(args[0]);
                return { success: true };
              }
              throw new Error(`Unexpected run SQL: ${sql}`);
            }
          };
        }
      };
    }
  };
}

function createHarness(env, cookieJar, {
  failHistoryGet = () => false,
  customHistoryResponse = () => null,
  confirmImpl = () => true,
  downloadJson = () => {}
} = {}) {
  const state = {
    grades: [],
    selected: new Set(),
    urlPinned: [],
    detailSubject: '',
    sourceGrades: [],
    sheetKeyPrefix: '',
    activeAccountEmail: '',
    activeAccountId: '',
    historySnapshots: [],
    historyLiveSnapshots: [],
    historySubject: '',
    historyIsDemo: false,
    historyTooltipPinned: false,
    historyTooltipPoint: -1,
    historyTooltipHideTimer: null,
    effortIsDemo: false,
    effortDemoBackup: null,
    effortEnabled: false
  };
  const els = {
    form: new FakeElement('form'),
    refreshButton: new FakeElement('button'),
    credentialNotice: new FakeElement('aside'),
    credentialNoticeMessage: new FakeElement('p'),
    status: new FakeElement('span'),
    subjectPicker: new FakeElement('div'),
    overviewSpreadsheets: new FakeElement('div'),
    selectionCount: new FakeElement('span'),
    averageValue: new FakeElement('div'),
    averageFormula: new FakeElement('p'),
    detailTabs: new FakeElement('div'),
    detailSubjectSelect: new FakeElement('select'),
    detailSpreadsheetField: new FakeElement('label'),
    detailSpreadsheetSelect: new FakeElement('select'),
    gradeRows: new FakeElement('tbody'),
    assignmentChart: new FakeElement('div'),
    predictionCourse: new FakeElement('select'),
    predictionCategory: new FakeElement('select'),
    predictionScore: new FakeElement('input'),
    predictedCourse: new FakeElement('strong'),
    predictedAverage: new FakeElement('strong'),
    predictionDelta: new FakeElement('p'),
    historyStatus: new FakeElement('span'),
    historySubjectSelect: new FakeElement('select'),
    historySummary: new FakeElement('div'),
    historyChart: new FakeElement('div'),
    historyTooltip: new FakeElement('div'),
    historyDeleteButton: new FakeElement('button'),
    revealModal: new FakeElement('div'),
    revealList: new FakeElement('div')
  };
  let dismissed = 0;
  const gradeCelebration = { prepare() {}, dismiss() { dismissed++; } };

  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input, 'https://grade.example');
    const headers = new Headers(init.headers || {});
    if (cookieJar.cookie) headers.set('Cookie', cookieJar.cookie);
    const req = new Request(url.toString(), { method: init.method || 'GET', headers, body: init.body });
    let res;
    if (url.pathname === '/api/scrape') res = await scrapeHandler({ request: req, env });
    else if (url.pathname === '/api/history') {
      const override = req.method === 'GET' ? customHistoryResponse(url) : null;
      if (override) res = override;
      else if (req.method === 'GET' && failHistoryGet()) {
        res = new Response(JSON.stringify({ error: '历史服务暂时不可用' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
      } else if (req.method === 'GET') res = await historyGet({ request: req, env });
      else if (req.method === 'POST') res = await historyPost({ request: req, env });
      else if (req.method === 'DELETE') res = await historyDelete({ request: req, env });
    } else if (url.pathname === '/api/realtime') {
      if (req.method === 'GET') res = await realtimeGet({ request: req, env });
      else if (req.method === 'DELETE') res = await realtimeDelete({ request: req, env });
    }
    const setCookie = res.headers.get('Set-Cookie');
    if (setCookie) cookieJar.cookie = setCookie.split(';')[0];
    return res;
  };

  const historyModule = createHistoryModule({ state, els, gradeCelebration, fetchImpl, confirmImpl, downloadJson });
  const dashboardView = createDashboardView({
    state,
    els,
    loadEffortEndDate: () => '2026-12-31',
    setStatus: (text, tone = '') => { els.status.textContent = text; els.status.dataset.tone = tone; },
    onSyncHistory: () => historyModule.syncHistoryWithDetail()
  });

  // Exercise the exact production orchestration used by public/app.js.
  const scrapeController = createDashboardScrapeController({
    state,
    dashboardView,
    historyModule,
    recentActivity: { update() {} },
    els,
    setStatus: (text, tone = '') => { els.status.textContent = text; els.status.dataset.tone = tone; },
    fetchImpl,
    saveCredential: async () => 'saved'
  });

  return { state, els, historyModule, dashboardView, scrapeController, fetchImpl, getDismissed: () => dismissed };
}

function mockUpstreamGrades(t, byUser) {
  return t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/login')) {
      const body = String(options.body || '');
      const match = body.match(/username=([^&]+)/);
      const email = decodeURIComponent(match?.[1] || '');
      return new Response('ok', { headers: { 'Set-Cookie': `JSESSIONID=${encodeURIComponent(email)}; HttpOnly; Path=/webtess` } });
    }
    const cookie = new Headers(options.headers).get('Cookie') || '';
    const email = decodeURIComponent(cookie.replace('JSESSIONID=', ''));
    if (url.pathname.endsWith('/parent.jsp')) {
      return new Response(`<table><tr><td><button onclick="getGradebookByStudent('1,2,3,4')">4</button></td><td>${byUser[email].subject}</td></tr></table>`);
    }
    if (url.pathname.endsWith('/gradebook')) {
      return new Response(byUser[email].gradebook);
    }
    return new Response('NA!!');
  });
}

test('integration: login saves baseline, account switch clears visible and hidden DOM even on failure, demo clears on same-account refresh, and cross-tab delete is blocked', async (t) => {
  const dom = setupFakeDom();
  t.after(() => dom.restore());

  const DB = createSharedDb();
  const env = { DB, SESSION_SECRET };
  const cookieJar = { cookie: '' };
  let failHistory = false;
  const confirmedMessages = [];

  mockUpstreamGrades(t, {
    'alice@example.com': { subject: 'Physics', gradebook: '<stavg>88</stavg>' },
    'bob@example.com': { subject: 'Chemistry', gradebook: '<stavg>92</stavg>' }
  });

  const tabA = createHarness(env, cookieJar, {
    failHistoryGet: () => failHistory,
    confirmImpl: (msg) => { confirmedMessages.push(msg); return true; }
  });
  const tabB = createHarness(env, cookieJar, {
    failHistoryGet: () => failHistory
  });

  // 1. Alice logs in on Tab A -> baseline saved and chart rendered.
  await tabA.scrapeController.submit({ email: 'alice@example.com', password: 'alice-password' });
  assert.ok(tabA.state.activeAccountId);
  assert.equal(DB.snapshots.length, 1);
  assert.equal(tabA.state.historySnapshots.length, 1);
  assert.match(tabA.els.historyChart.innerHTML, /<svg/);

  // Seed sensitive decrypted content into hidden DOM elements.
  tabA.els.revealList.innerHTML = '<article>Alice Secret Quiz</article>';
  tabA.els.historyTooltip.innerHTML = '<div>Alice 88%</div>';

  // 2. Bob logs in on Tab A while /api/history fails -> visible and hidden DOM cleared immediately.
  failHistory = true;
  await tabA.scrapeController.submit({ email: 'bob@example.com', password: 'bob-password' });
  assert.equal(tabA.state.activeAccountEmail, 'bob@example.com');
  assert.equal(tabA.state.historySnapshots.length, 0);
  assert.equal(tabA.state.historyLiveSnapshots.length, 0);
  assert.doesNotMatch(tabA.els.historyChart.innerHTML, /<svg/);
  assert.equal(tabA.els.historySummary.hidden, true);
  assert.equal(tabA.els.historySummary.innerHTML, '');
  assert.equal(tabA.els.historyTooltip.innerHTML, '');
  assert.equal(tabA.els.revealList.innerHTML, '');
  assert.match(tabA.els.historyStatus.textContent, /历史服务暂时不可用/);
  assert.ok(tabA.getDismissed() > 0);

  // 3. Same-account refresh while viewing demo history clears demo chart even if history fails.
  failHistory = false;
  await tabA.scrapeController.submit({ email: 'alice@example.com', password: 'alice-password' });
  tabA.historyModule.renderHistoryChart(createExampleHistory(), { demo: true });
  assert.equal(tabA.state.historyIsDemo, true);
  failHistory = true;
  await tabA.scrapeController.submit({ email: 'alice@example.com', password: 'alice-password' });
  assert.equal(tabA.state.historyIsDemo, false);
  assert.equal(tabA.state.historySnapshots.length, 0);
  assert.doesNotMatch(tabA.els.historyChart.innerHTML, /<svg/);

  // 4. Cross-tab protection: Tab B switches cookie to Bob, Tab A tries to delete Alice's history.
  failHistory = false;
  await tabB.scrapeController.submit({ email: 'bob@example.com', password: 'bob-password' });
  const bobCountBefore = DB.snapshots.filter((s) => s.user_id === tabB.state.activeAccountId).length;
  assert.equal(bobCountBefore, 1);

  const deleted = await tabA.historyModule.deleteAllHistory();
  assert.equal(deleted, false);
  assert.match(confirmedMessages.at(-1), /alice@example\.com/);
  assert.match(tabA.els.historyStatus.textContent, /其他标签页已切换账号/);
  assert.equal(DB.snapshots.filter((s) => s.user_id === tabB.state.activeAccountId).length, 1);
});

test('integration: chooseSpreadsheet immediately re-sorts courses and rendered picker chips', (t) => {
  const dom = setupFakeDom();
  t.after(() => dom.restore());

  const DB = createSharedDb();
  const harness = createHarness({ DB, SESSION_SECRET }, { cookie: '' });
  harness.dashboardView.updateGrades([
    { subject: 'Physics', score: 88, assignments: [] },
    {
      subject: 'Precalculus',
      score: 75,
      spreadsheets: [
        { id: 'sheet-1', title: 'Term 1', score: 75 },
        { id: 'sheet-2', title: 'Term 2', score: 96 }
      ],
      assignments: []
    }
  ], { sheetKeyPrefix: 'counted-sheet:test:' });

  assert.deepEqual(harness.state.grades.map((g) => g.subject), ['Physics', 'Precalculus']);
  harness.dashboardView.chooseSpreadsheet('Precalculus', 'sheet-2');
  assert.deepEqual(harness.state.grades.map((g) => g.subject), ['Precalculus', 'Physics']);
  assert.equal(harness.state.grades[0].score, 96);
  const chipLabels = harness.els.subjectPicker.children.map((btn) => btn.getAttribute('aria-label'));
  assert.match(chipLabels[0], /Precalculus/);
  assert.match(chipLabels[1], /Physics/);
});

test('integration: exportEncryptedBackup paginates all 250 snapshots and rejects malformed pages', async (t) => {
  const dom = setupFakeDom();
  t.after(() => dom.restore());

  const DB = createSharedDb();
  const env = { DB, SESSION_SECRET };
  const cookieJar = { cookie: '' };
  mockUpstreamGrades(t, {
    'alice@example.com': { subject: 'Math', gradebook: '<stavg>90</stavg>' }
  });

  let exported = null;
  let customOverride = () => null;
  const harness = createHarness(env, cookieJar, {
    customHistoryResponse: (url) => customOverride(url),
    downloadJson: (_name, payload) => { exported = payload; }
  });
  await harness.scrapeController.submit({ email: 'alice@example.com', password: 'pw' });
  DB.snapshots.length = 0;

  const baseTime = Date.parse('2026-09-01T00:00:00.000Z');
  for (let i = 0; i < 250; i++) {
    DB.snapshots.push({
      id: `export-${String(i).padStart(4, '0')}`,
      user_id: harness.state.activeAccountId,
      created_at: new Date(baseTime + i * 60_000).toISOString(),
      salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
      iv: 'BBBBBBBBBBBBBBBB',
      ciphertext: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
      schema_version: 1
    });
  }

  await harness.historyModule.exportEncryptedBackup();
  assert.equal(exported.complete, true);
  assert.equal(exported.count, 250);
  assert.equal(exported.snapshots.length, 250);
  assert.equal(exported.snapshots[0].id, 'export-0000');
  assert.equal(exported.snapshots[249].id, 'export-0249');

  // Truncated / malformed JSON on second page must reject instead of exporting partial backup.
  exported = null;
  customOverride = (url) => url.searchParams.get('cursor')
    ? new Response('{invalid-json', { status: 200, headers: { 'Content-Type': 'application/json' } })
    : null;
  await assert.rejects(() => harness.historyModule.exportEncryptedBackup(), /无效响应/);
  assert.equal(exported, null);

  // hasMore: true without cursor must reject.
  customOverride = () => new Response(JSON.stringify({ snapshots: [], hasMore: true, nextCursor: null }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
  await assert.rejects(() => harness.historyModule.exportEncryptedBackup(), /格式无效/);
  assert.equal(exported, null);

  // Empty continuation page after hasMore: true must reject instead of exporting partial backup.
  customOverride = (url) => url.searchParams.get('cursor')
    ? new Response(JSON.stringify({ snapshots: [], hasMore: false, nextCursor: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
    : null;
  await assert.rejects(() => harness.historyModule.exportEncryptedBackup(), /备份可能不完整/);
  assert.equal(exported, null);

  // Malformed snapshot entries (including invalid Base64 IV length) must reject instead of exporting unusable backup.
  customOverride = () => new Response(JSON.stringify({ snapshots: [null, { id: 'bad' }], hasMore: false, nextCursor: null }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
  await assert.rejects(() => harness.historyModule.exportEncryptedBackup(), /无效记录/);
  assert.equal(exported, null);

  customOverride = () => new Response(JSON.stringify({
    snapshots: [{
      id: 'bad-iv',
      created_at: '2026-09-01T00:00:00.000Z',
      salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
      iv: 'B'.repeat(17),
      ciphertext: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
      schema_version: 1
    }],
    hasMore: false,
    nextCursor: null
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  await assert.rejects(() => harness.historyModule.exportEncryptedBackup(), /无效记录/);
  assert.equal(exported, null);
});

test('integration: notifications module survives blocked localStorage, handles local-only cleanup honestly, and distinguishes status errors from paused beta', async (t) => {
  const dom = setupFakeDom();
  t.after(() => dom.restore());

  const DB = createSharedDb();
  const deviceId = '1234567890-1234567890';
  DB.realtimeAccounts.set(deviceId, { device_id: deviceId });
  DB.pushSubs.set(deviceId, { device_id: deviceId });

  const env = { DB, SESSION_SECRET };
  let unsubscribed = 0;
  const fakeSw = {
    async getRegistration() {
      return {
        pushManager: {
          async getSubscription() {
            return unsubscribed ? null : { async unsubscribe() { unsubscribed++; return true; } };
          }
        }
      };
    }
  };
  let failStatus = false;
  const fetchImpl = async (input, init = {}) => {
    const req = new Request(`https://grade.example${input}`, { method: init.method || 'GET', headers: init.headers, body: init.body });
    if (req.method === 'GET' && failStatus) {
      return new Response(JSON.stringify({ error: '服务器错误' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
    return req.method === 'DELETE' ? realtimeDelete({ request: req, env }) : realtimeGet({ request: req, env });
  };

  // Case 0: Throwing localStorage getter must not abort initialization.
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new DOMException('Blocked', 'SecurityError'); }
  });
  const blockedEls = {
    realtimeSettingsSection: new FakeElement('div'),
    realtimeCleanupSection: new FakeElement('div'),
    realtimeCleanupNote: new FakeElement('p'),
    realtimeCleanupStatus: new FakeElement('p'),
    realtimeCleanupRetryButton: new FakeElement('button'),
    realtimeCleanupButton: new FakeElement('button')
  };
  assert.doesNotThrow(() => {
    createNotificationsModule({
      els: blockedEls,
      getCredentials: () => ({ email: '', password: '' }),
      fetchImpl,
      serviceWorker: fakeSw,
      notificationApi: { permission: 'default' },
      isSecureContext: true
    });
  });
  Object.defineProperty(globalThis, 'localStorage', { value: dom.localStorage, configurable: true });

  // Case 1: Active push subscription without device ID reports local-only cleanup honestly.
  const localOnlyEls = {
    realtimeSettingsSection: new FakeElement('div'),
    realtimeCleanupSection: new FakeElement('div'),
    realtimeCleanupNote: new FakeElement('p'),
    realtimeCleanupStatus: new FakeElement('p'),
    realtimeCleanupRetryButton: new FakeElement('button'),
    realtimeCleanupButton: new FakeElement('button')
  };
  const localOnly = createNotificationsModule({
    els: localOnlyEls,
    getCredentials: () => ({ email: '', password: '' }),
    fetchImpl,
    storage: dom.localStorage,
    serviceWorker: fakeSw,
    notificationApi: { permission: 'default' },
    isSecureContext: true
  });
  await localOnly.load();
  assert.equal(localOnlyEls.realtimeCleanupSection.hidden, false);
  assert.match(localOnlyEls.realtimeCleanupButton.textContent, /仅?取消本地推送订阅/);
  localOnlyEls.realtimeCleanupButton.dispatch('click');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(unsubscribed, 1);
  assert.equal(DB.realtimeAccounts.has(deviceId), true);
  assert.match(localOnlyEls.realtimeCleanupStatus.textContent, /未找到设备标识/);
  assert.doesNotMatch(localOnlyEls.realtimeCleanupStatus.textContent, /服务器端登录资料已删除/);

  // Case 2: Status failure shows unknown/error state with retry (does NOT claim paused beta).
  failStatus = true;
  const errEls = {
    realtimeSettingsSection: new FakeElement('div'),
    realtimeCleanupSection: new FakeElement('div'),
    realtimeCleanupNote: new FakeElement('p'),
    realtimeCleanupStatus: new FakeElement('p'),
    realtimeCleanupRetryButton: new FakeElement('button'),
    realtimeCleanupButton: new FakeElement('button')
  };
  const errMod = createNotificationsModule({
    els: errEls,
    getCredentials: () => ({ email: '', password: '' }),
    fetchImpl,
    storage: dom.localStorage,
    serviceWorker: fakeSw,
    notificationApi: { permission: 'default' },
    isSecureContext: true
  });
  await errMod.load();
  assert.equal(errEls.realtimeSettingsSection.hidden, true);
  assert.equal(errEls.realtimeCleanupSection.hidden, false);
  assert.equal(errEls.realtimeCleanupRetryButton.hidden, false);
  assert.match(errEls.realtimeCleanupNote.textContent, /暂时无法确认/);
  assert.doesNotMatch(errEls.realtimeCleanupNote.textContent, /目前已暂停/);

  // Opening Settings (updatePrerequisites) preserves the status error and retry button.
  errMod.updatePrerequisites();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(errEls.realtimeCleanupSection.hidden, false);
  assert.equal(errEls.realtimeCleanupRetryButton.hidden, false);
  assert.match(errEls.realtimeCleanupStatus.textContent, /服务器错误/);

  // Retrying after recovery hides the section when no device/subscription state exists.
  failStatus = false;
  errEls.realtimeCleanupRetryButton.dispatch('click');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(errEls.realtimeCleanupSection.hidden, true);

  // Case 2b: Active retry issues exactly one status request and re-evaluates featureEnabled when beta is paused.
  let activeEnabled = true;
  let statusCalls = 0;
  const switchEls = {
    realtimeSettingsSection: new FakeElement('div'),
    realtimeFeatureToggle: new FakeElement('input'),
    realtimeControls: new FakeElement('div'),
    realtimeInviteCode: new FakeElement('input'),
    realtimeStatus: new FakeElement('p'),
    realtimeRequirements: new FakeElement('ul'),
    realtimeRetryButton: new FakeElement('button'),
    realtimeDisableButton: new FakeElement('button'),
    realtimeLoginButton: new FakeElement('button'),
    realtimeCleanupSection: new FakeElement('div'),
    realtimeCleanupNote: new FakeElement('p'),
    realtimeCleanupStatus: new FakeElement('p'),
    realtimeCleanupRetryButton: new FakeElement('button'),
    realtimeCleanupButton: new FakeElement('button')
  };
  const switchMod = createNotificationsModule({
    els: switchEls,
    getCredentials: () => ({ email: '', password: '' }),
    fetchImpl: async () => {
      statusCalls++;
      return new Response(JSON.stringify(
        activeEnabled
          ? { featureEnabled: true, configured: true, publicKey: 'B'.repeat(87), enrolled: false, enabled: false }
          : { featureEnabled: false, configured: false, enrolled: false, enabled: false }
      ), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
    storage: dom.localStorage,
    serviceWorker: fakeSw,
    notificationApi: { permission: 'default' },
    isSecureContext: true
  });
  await switchMod.load();
  assert.equal(statusCalls, 1);
  assert.equal(switchEls.realtimeSettingsSection.hidden, false);
  activeEnabled = false;
  switchEls.realtimeRetryButton.dispatch('click');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(statusCalls, 2);
  assert.equal(switchEls.realtimeSettingsSection.hidden, true);

  // Case 2c: Opening Settings during a pending retry keeps the previous status error and retry button visible.
  let resolveSlowRetry;
  let slowCall = 0;
  const pendingEls = {
    realtimeSettingsSection: new FakeElement('div'),
    realtimeCleanupSection: new FakeElement('div'),
    realtimeCleanupNote: new FakeElement('p'),
    realtimeCleanupStatus: new FakeElement('p'),
    realtimeCleanupRetryButton: new FakeElement('button'),
    realtimeCleanupButton: new FakeElement('button')
  };
  const pendingMod = createNotificationsModule({
    els: pendingEls,
    getCredentials: () => ({ email: '', password: '' }),
    fetchImpl: () => {
      slowCall++;
      if (slowCall === 1) return Promise.resolve(new Response(JSON.stringify({ error: '暂不可用' }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
      return new Promise((resolve) => { resolveSlowRetry = resolve; });
    },
    storage: dom.localStorage,
    serviceWorker: fakeSw,
    notificationApi: { permission: 'default' },
    isSecureContext: true
  });
  await pendingMod.load();
  const retryPromise = pendingMod.load();
  pendingMod.updatePrerequisites();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pendingEls.realtimeCleanupSection.hidden, false);
  assert.equal(pendingEls.realtimeCleanupRetryButton.hidden, false);
  assert.match(pendingEls.realtimeCleanupStatus.textContent, /暂不可用/);
  resolveSlowRetry(new Response(JSON.stringify({ featureEnabled: false, configured: false, enrolled: false, enabled: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  await retryPromise;
  assert.equal(pendingEls.realtimeCleanupSection.hidden, true);

  // Case 3: Saved device ID exists while paused -> cleanup deletes server data and reports success.
  dom.localStorage.setItem('grade-push-device-id', deviceId);
  const fullEls = {
    realtimeSettingsSection: new FakeElement('div'),
    realtimeCleanupSection: new FakeElement('div'),
    realtimeCleanupNote: new FakeElement('p'),
    realtimeCleanupStatus: new FakeElement('p'),
    realtimeCleanupRetryButton: new FakeElement('button'),
    realtimeCleanupButton: new FakeElement('button')
  };
  const full = createNotificationsModule({
    els: fullEls,
    getCredentials: () => ({ email: '', password: '' }),
    fetchImpl,
    storage: dom.localStorage,
    serviceWorker: fakeSw,
    notificationApi: { permission: 'default' },
    isSecureContext: true
  });
  await full.load();
  assert.equal(fullEls.realtimeCleanupSection.hidden, false);
  fullEls.realtimeCleanupButton.dispatch('click');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(DB.realtimeAccounts.has(deviceId), false);
  assert.equal(DB.pushSubs.has(deviceId), false);
  assert.equal(dom.localStorage.getItem('grade-push-device-id'), null);
  assert.match(fullEls.realtimeCleanupStatus.textContent, /服务器端登录资料已删除/);
});
