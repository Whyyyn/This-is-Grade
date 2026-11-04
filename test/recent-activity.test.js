import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRecentActivity, scrapeGradesWithSession } from '../functions/_lib/webtess.js';
import { onRequestPost } from '../functions/api/scrape.js';

const credentials = { email: 'student@example.com', password: 'test-password' };
const parentPage = `<input value='101' id='parentpage_stid' name='parentpage_stid' type='hidden'>
  <input value="1,2,9" name="parentpage_rp" type="hidden">
  <table><tr><td><button onclick="getGradebookByStudent('101,201,301,1234')">1234</button></td><td>Example Math</td></tr></table>`;
// WebTESS renders three ordinary table cells per activity, with no header row.
const report = `<table><tr><td style="padding-left:10px;">Example Math</td><td>Mark</td><td>2026-11-04</td></tr>
  <tr><td>Example English</td><td>Gradebook</td><td>2026-11-03</td></tr></table>!!`;
const expected = [
  { subject: 'Example Math', type: 'Mark', date: '2026-11-04' },
  { subject: 'Example English', type: 'Gradebook', date: '2026-11-03' }
];

function mockWebtess(t, activityResponse = () => new Response(report), page = parentPage) {
  return t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://harts.systems');
    if (url.pathname.endsWith('/login')) {
      return new Response('ok', { headers: { 'Set-Cookie': 'JSESSIONID=test-session; HttpOnly; Path=/webtess' } });
    }
    assert.equal(new Headers(options.headers).get('Cookie'), 'JSESSIONID=test-session');
    if (url.pathname.endsWith('/parent.jsp')) return new Response(page);
    if (url.pathname.endsWith('/gradebook')) return new Response('<stavg>93.5</stavg>');
    assert.equal(url.pathname, '/webtess/process_data_servlet');
    assert.equal(options.method, 'POST');
    assert.deepEqual(Object.fromEntries(url.searchParams), { cmd: 'recentactivity', stid: '101', rp: '1,2,9' });
    return activityResponse();
  });
}

test('reads WebTESS activity rows in source order and strips the AJAX terminator', () => {
  assert.deepEqual(parseRecentActivity(report), expected);
});

test('returns plain text without upstream markup or executable content', () => {
  assert.deepEqual(parseRecentActivity(`<table><tr>
    <td><b>Arts &amp; Design &#x1F3A8;</b><script>privateCode()</script></td>
    <td><img src=x onerror=alert(1)>Mark &lt;updated&gt;</td><td>2026-11-04</td>
  </tr></table>!!`), [{ subject: 'Arts & Design 🎨', type: 'Mark <updated>', date: '2026-11-04' }]);
});

test('distinguishes empty reports from unsupported responses', () => {
  for (const report of ['NA!!', 'No results for this report!!', '<table></table>!!']) {
    assert.deepEqual(parseRecentActivity(report), []);
  }
  for (const report of ['', '<html>Sign in</html>', '<table><tr><td>Unexpected response</td></tr></table>']) {
    assert.equal(parseRecentActivity(report), null);
  }
});

test('fetches recent activity with the same authenticated session and parent-page parameters', async (t) => {
  mockWebtess(t);
  const result = await scrapeGradesWithSession({ ...credentials, includeRecentActivity: true });
  assert.deepEqual(result.recentActivity, { available: true, items: expected });
  assert.equal(result.grades[0].score, 93.5);
});

test('activity failures leave grades available', async (t) => {
  for (const response of [
    () => new Response('upstream failure', { status: 503 }),
    () => { throw new DOMException('timed out', 'TimeoutError'); },
    () => new Response('<form name="webgenstart"><input type="password"></form>'),
    () => new Response('<html>Unexpected response</html>')
  ]) {
    await t.test('optional activity response', async (t) => {
      mockWebtess(t, response);
      const result = await scrapeGradesWithSession({ ...credentials, includeRecentActivity: true });
      assert.equal(result.grades[0].score, 93.5);
      assert.deepEqual(result.recentActivity, { available: false, items: [] });
    });
  }
});

test('skips activity for background scrapes and pages without report parameters', async (t) => {
  for (const options of [{}, { includeRecentActivity: true }]) {
    await t.test(JSON.stringify(options), async (t) => {
      const page = options.includeRecentActivity ? parentPage.replace(/<input\b[^>]*>/g, '') : parentPage;
      const fetch = mockWebtess(t, () => { assert.fail('Activity should not be requested'); }, page);
      const result = await scrapeGradesWithSession({ ...credentials, ...options });
      assert.equal(result.grades.length, 1);
      assert.equal(fetch.mock.callCount(), 3);
      assert.deepEqual(result.recentActivity, options.includeRecentActivity ? { available: false, items: [] } : undefined);
    });
  }
});

test('scrape API includes activity only when requested and never exposes the upstream session', async (t) => {
  mockWebtess(t);
  for (const includeRecentActivity of [false, true]) {
    const response = await onRequestPost({
      request: new Request('https://grade.example/api/scrape', {
        method: 'POST', body: JSON.stringify({ ...credentials, includeRecentActivity })
      }), env: {}
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    if (includeRecentActivity) {
      assert.equal(body.grades[0].score, 93.5);
      assert.deepEqual(body.recentActivity, { available: true, items: expected });
    } else assert.equal(body[0].score, 93.5);
    assert.doesNotMatch(JSON.stringify(body) + JSON.stringify([...response.headers]), /test-session|test-password/);
  }
});
