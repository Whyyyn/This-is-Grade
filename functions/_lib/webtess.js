const DEFAULT_URL = 'https://harts.systems/webtess/parent.jsp';
const LOGIN_URL = 'https://harts.systems/webtess/login';
const DETAIL_API_URL = 'https://harts.systems/webtess/gradebook';
const ACTIVITY_API_URL = 'https://harts.systems/webtess/process_data_servlet';
const USER_AGENT = 'Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15';
const BASE_HEADERS = {
  'User-Agent': USER_AGENT,
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Cache-Control': 'no-cache',
  'Pragma': 'no-cache'
};

const ERROR_DETAILS = {
  missing_credentials: [400, '请填写 WebTESS 邮箱和密码。'],
  invalid_url: [400, 'WebTESS 查询地址无效。'],
  upstream_timeout: [504, '连接 WebTESS 超时，请稍后重试。'],
  upstream_network: [502, '查询服务器无法连接 WebTESS，请稍后重试。'],
  upstream_denied: [502, 'WebTESS 拒绝了查询服务器的访问，请稍后重试；可先到官网查看成绩。'],
  upstream_rate_limited: [503, 'WebTESS 暂时限制了查询频率，请稍后再试。'],
  upstream_http: [502, 'WebTESS 返回异常响应，请稍后重试。'],
  upstream_redirect: [502, 'WebTESS 跳转异常，请稍后重试。'],
  login_required: [401, '未能建立 WebTESS 登录会话。请确认登录信息；若官网能正常登录，可能是查询服务与官网的登录流程不兼容。'],
  courses_not_found: [502, '未能读取 WebTESS 课程列表，可能是官网页面发生变化，请稍后重试。'],
  marks_not_found: [502, '已读取课程，但未能读取已发布成绩，可能是成绩尚未发布或官网格式发生变化。']
};

export class WebtessError extends Error {
  constructor(code, { stage, upstreamStatus, cause } = {}) {
    const [status, message] = ERROR_DETAILS[code];
    super(message, { cause });
    this.name = 'WebtessError';
    this.code = code;
    this.status = status;
    this.stage = stage;
    this.upstreamStatus = upstreamStatus;
  }
}

export async function scrapeGrades(options) {
  const result = await scrapeGradesWithSession(options);
  return result.grades;
}

export async function scrapeGradesWithSession({ email, password, sessionCookie = '', url = DEFAULT_URL, includeRecentActivity = false }) {
  if (!sessionCookie && (!email || !password)) throw new WebtessError('missing_credentials');
  const session = createCookieSession(sessionCookie);
  const parentUrl = normalizeParentUrl(url);
  const loginBody = new URLSearchParams({
    username: email || '',
    password: password || '',
    mobileBrowser: '0',
    browserWidth: '0',
    savebutton: 'Click to sign in'
  });

  let parent = sessionCookie ? await fetchParentPage(session, parentUrl, 0) : { courses: [] };
  let authenticatedWithPassword = false;

  if (!parent.courses.length && email && password) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      await session.request(LOGIN_URL, {
        method: 'POST',
        body: loginBody,
        headers: {
          ...BASE_HEADERS,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Origin': 'https://harts.systems',
          'Referer': 'https://harts.systems/webtess/parent.jsp'
        }
      }, 'login');
      authenticatedWithPassword = true;
      parent = await fetchParentPage(session, parentUrl, attempt);
      if (parent.courses.length) break;
      await sleep(250 * attempt);
    }
  }

  if (!parent.courses.length) {
    throw new WebtessError('courses_not_found', { stage: 'courses' });
  }

  // Activity is optional: a report failure must never prevent grades from loading.
  const [results, recentActivity] = await Promise.all([
    Promise.all(parent.courses.map((course) => fetchCourseGrade(session, course))),
    includeRecentActivity
      ? fetchRecentActivity(session, parent.activityParams).catch(() => ({ available: false, items: [] }))
      : undefined
  ]);
  const grades = results.filter((result) => result.score !== null || result.assignments.length || result.spreadsheets?.length);
  if (!grades.length) {
    throw new WebtessError('marks_not_found', { stage: 'gradebook' });
  }
  return {
    grades: dedupeGrades(grades),
    sessionCookie: session.cookieHeader(),
    authenticatedWithPassword,
    ...(includeRecentActivity ? { recentActivity } : {})
  };
}

async function fetchParentPage(session, url, attempt) {
  const parentResponse = await session.request(withCacheBust(url || DEFAULT_URL, attempt), {
    headers: {
      ...BASE_HEADERS,
      'Referer': LOGIN_URL
    }
  }, 'courses');
  const html = await readResponseText(parentResponse, 'courses');
  // An expired saved session may still be recovered by logging in below.
  if (attempt >= 3) assertNotLoginPage(html, 'courses');
  return { courses: extractGradebookButtons(html), activityParams: extractRecentActivityParams(html) };
}

function extractRecentActivityParams(html) {
  const fields = new Map();
  for (const [tag] of html.matchAll(/<input\b[^>]*>/gi)) {
    const attributes = new Map([...tag.matchAll(/\b(name|id|value)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)]
      .map((match) => [match[1].toLowerCase(), decodeHtmlEntities(match[2] ?? match[3] ?? match[4])]));
    const name = attributes.get('name') || attributes.get('id');
    if (['parentpage_stid', 'parentpage_rp'].includes(name)) fields.set(name, attributes.get('value') || '');
  }
  const stid = fields.get('parentpage_stid');
  return stid ? { stid, rp: fields.get('parentpage_rp') || '' } : null;
}

async function fetchRecentActivity(session, params) {
  if (!params) return { available: false, items: [] };
  const query = new URLSearchParams({ cmd: 'recentactivity', ...params });
  const response = await session.request(ACTIVITY_API_URL + '?' + query, {
    method: 'POST',
    headers: { ...BASE_HEADERS, 'Referer': DEFAULT_URL }
  }, 'recent_activity');
  const html = await readResponseText(response, 'recent_activity');
  assertNotLoginPage(html, 'recent_activity');
  const items = parseRecentActivity(html);
  return { available: items !== null, items: items || [] };
}

export function parseRecentActivity(html) {
  const report = String(html || '').replace(/!!\s*$/, '').trim();
  if (/^(?:NA|No results for this report)\s*\.?$/i.test(cleanHtml(report))) return [];
  if (!/<table\b/i.test(report)) return null;
  const rows = extractLeafTableRows(report);
  const items = rows.flatMap((row) => {
    const cells = [...row.innerHtml.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => cleanHtml(cell[1]));
    if (cells.length !== 3 || cells.some((cell) => !cell) || !/^\d{4}-\d{2}-\d{2}(?:\s.*)?$/.test(cells[2])) return [];
    return [{ subject: cells[0], type: cells[1], date: cells[2] }];
  });
  return rows.some((row) => /<td\b/i.test(row.innerHtml)) && !items.length ? null : items;
}

async function readResponseText(response, stage) {
  try {
    return await response.text();
  } catch (cause) {
    const timedOut = cause?.name === 'TimeoutError' || cause?.name === 'AbortError';
    throw new WebtessError(timedOut ? 'upstream_timeout' : 'upstream_network', { stage, cause });
  }
}

function assertNotLoginPage(html, stage) {
  if (/<form\b[^>]*\b(?:name|id)\s*=\s*["']webgenstart["']/i.test(html)
      && /<input\b[^>]*\btype\s*=\s*["']password["']/i.test(html)) {
    throw new WebtessError('login_required', { stage });
  }
}

function createCookieSession(initialCookie = '') {
  const cookies = new Map();
  importCookieHeader(initialCookie, cookies);
  return {
    cookieHeader() {
      return [...cookies.entries()].map(([key, value]) => key + '=' + value).join('; ');
    },
    async request(input, options = {}, stage, redirects = 0) {
      const target = new URL(input);
      if (target.origin !== 'https://harts.systems' || redirects > 5) {
        throw new WebtessError('upstream_redirect', { stage });
      }
      const headers = new Headers(options.headers || {});
      if (cookies.size) {
        headers.set('Cookie', [...cookies.entries()].map(([key, value]) => key + '=' + value).join('; '));
      }
      let response;
      try {
        response = await fetch(target.href, {
          ...options,
          headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(15000)
        });
      } catch (cause) {
        const timedOut = cause?.name === 'TimeoutError' || cause?.name === 'AbortError';
        throw new WebtessError(timedOut ? 'upstream_timeout' : 'upstream_network', { stage, cause });
      }
      storeCookies(response.headers, cookies);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (location) {
          return this.request(new URL(location, target).href, {
            method: 'GET',
            headers: options.headers
          }, stage, redirects + 1);
        }
      }
      if (!response.ok) {
        const code = response.status === 429 ? 'upstream_rate_limited'
          : [401, 403].includes(response.status) ? 'upstream_denied' : 'upstream_http';
        throw new WebtessError(code, { stage, upstreamStatus: response.status });
      }
      return response;
    }
  };
}

function normalizeParentUrl(value) {
  let url;
  try {
    url = new URL(value || DEFAULT_URL);
  } catch {
    throw new WebtessError('invalid_url');
  }
  if (url.origin !== 'https://harts.systems' || !url.pathname.startsWith('/webtess/')) {
    throw new WebtessError('invalid_url');
  }
  return url.href;
}

function importCookieHeader(header, cookies) {
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) && !/[\r\n;]/.test(value)) {
      cookies.set(key, value);
    }
  }
}


function withCacheBust(input, attempt) {
  const next = new URL(input);
  next.searchParams.set('_', String(Date.now()) + '-' + attempt);
  return next.href;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function storeCookies(headers, cookies) {
  const values = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : splitSetCookieHeader(headers.get('set-cookie'));
  for (const value of values) {
    const [pair] = value.split(';');
    const index = pair.indexOf('=');
    if (index > 0) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
}

function splitSetCookieHeader(header) {
  if (!header) return [];
  return header.split(/,(?=\s*[^;,=\s]+=[^;,]+)/);
}

export function extractGradebookButtons(html) {
  const courses = [];
  const seen = new Set();
  for (const row of extractLeafTableRows(html)) {
    const cells = [...row.innerHtml.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
      .map((cell) => cleanHtml(cell[1]));
    for (const [tag] of row.innerHtml.matchAll(/<(?:input|button|a)\b[^>]*>/gi)) {
      const attributes = new Map([...tag.matchAll(/\b(onclick|data-personid|data-masid|data-crsid|data-crsnum)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)]
        .map((match) => [match[1].toLowerCase(), decodeHtmlEntities(match[2] ?? match[3] ?? match[4])]));
      const handler = attributes.get('onclick') || '';
      let params;
      if (/\bgetGradebookByStudent\s*\(\s*this\s*\)/i.test(handler)) {
        // WebTESS now passes the button itself and reads its dataset (15 Oct 2026).
        params = ['data-personid', 'data-masid', 'data-crsid', 'data-crsnum']
          .map((name) => attributes.get(name)?.trim());
      } else {
        const legacy = handler.match(/\bgetGradebookByStudent\s*\(\s*(['"])([^'"]+)\1\s*\)/i);
        if (!legacy) continue;
        params = legacy[2].split(',').map((part) => part.trim());
      }
      if (params.length < 4 || params.slice(0, 4).some((part) => !part)) continue;
      const key = JSON.stringify(params.slice(0, 4));
      if (seen.has(key)) continue;
      seen.add(key);
      courses.push({
        subject: cells[1] || cells.find(Boolean) || 'Course ' + params[3],
        stid: params[0],
        masid: params[1],
        crsid: params[2],
        crsnum: params[3]
      });
    }
  }
  return courses;
}

async function fetchCourseGrade(session, course) {
  const params = new URLSearchParams({
    mode: 'get_published_marks_by_student',
    stid: course.stid,
    masid: course.masid,
    crsid: course.crsid,
    crsnum: course.crsnum
  });
  const response = await session.request(DETAIL_API_URL + '?' + params, {
    method: 'POST',
    headers: { ...BASE_HEADERS, 'Referer': DEFAULT_URL }
  }, 'gradebook');
  const text = await readResponseText(response, 'gradebook');
  assertNotLoginPage(text, 'gradebook');
  const parsed = parseGradebookSummary(text);
  return {
    ...parsed,
    subject: course.subject || parsed.subject,
    source: 'gradebook'
  };
}

export function parseGradebookSummary(text) {
  const table = parseGradebookTable(text);
  const published = parseDelimitedGradebook(text);
  const legacySummary = parseLegacyGradebookSummary(text);
  const summary = table.summary || legacySummary || { subject: '', score: parseExplicitGradebookScore(text) };
  const gradebook = table.sheets.length > 1 || (!published.assignments.length && !published.sheets.length)
    ? table : published;
  const { sheets } = gradebook;
  if (gradebook.tagged) summary.score = sheets[0]?.score ?? null;
  if (sheets.length && gradebook.assignments.length) {
    sheets.unshift({ title: '', score: null, assignments: gradebook.assignments });
  }
  if (sheets.length <= 1) {
    const assignments = [...gradebook.assignments, ...(sheets[0]?.assignments || [])];
    return { ...summary, assignments: assignments.length ? assignments : parseLegacyAssignmentItems(cleanHtml(text)) };
  }

  const titleCounts = new Map();
  const assignments = [];
  const seenIds = new Set();
  const spreadsheets = sheets.map(({ title, score, sourceId, assignments: items }) => {
    const occurrence = (titleCounts.get(title) || 0) + 1;
    titleCounts.set(title, occurrence);
    const id = sourceId && !seenIds.has(sourceId) ? sourceId : JSON.stringify([title, occurrence]);
    seenIds.add(id);
    for (const item of items) assignments.push({ ...item, spreadsheetId: id });
    return { id, title, score };
  });
  return { ...summary, assignments, spreadsheets };
}

function parseLegacyGradebookSummary(text) {
  const summary = String(text).split(/<pubmark>/i, 1)[0];
  const cleaned = cleanHtml(summary);
  const mainSpreadsheet = cleaned.match(/^\s*\S+\s+(.+?)\s+\d+\s+Main spreadsheet\s+(\d{1,3}(?:\.\d+)?)(?:\s|$)/i);
  if (mainSpreadsheet) {
    const score = normalizeScore(mainSpreadsheet[2]);
    if (score !== null) return { subject: mainSpreadsheet[1].trim(), score };
  }

  const trailingAverage = cleaned.match(/(?:^|\s)(\d{1,3}(?:\.\d+)?)\s*$/);
  const score = normalizeScore(trailingAverage?.[1]);
  if (score !== null) return { subject: '', score };
  return null;
}

function parseDelimitedGradebook(text) {
  const rows = String(text).split(/\r\n|\n|\r/);
  const assignments = [];
  const sheets = [];
  if (!/<pubmark>/i.test(text)) return { assignments, sheets };

  // The parent portal sends one course prefix, then a tagged row per sheet.
  const tagged = rows.some((row) => /^\s*<(?:stavg|sprdheading)>\t/i.test(row));
  const firstHeader = tagged ? null : readDelimitedSpreadsheetHeader(String(text).split(/<pubmark>/i, 1)[0]);
  let sheet = firstHeader ? { ...firstHeader, assignments: [] } : null;
  if (sheet) sheets.push(sheet);
  let seenMarks = false;
  let pendingHeader = [];

  function startSheet(header) {
    if (header?.course !== firstHeader.course) return;
    sheet = { ...header, assignments: [] };
    sheets.push(sheet);
  }

  for (const row of rows) {
    const fields = row.split('\t');
    const tag = fields[0].trim().toLowerCase();
    if (tagged && (tag === '<stavg>' || tag === '<sprdheading>')) {
      const average = tag === '<stavg>';
      const title = cleanHtml(fields[average ? 2 : 1] || '');
      const sourceId = average ? cleanHtml(fields[1] || '') : '';
      const score = average ? normalizeScore(cleanHtml(fields[3] || '')) : null;
      sheet = { title, sourceId, score, assignments: [] };
      sheets.push(sheet);
      continue;
    }
    if (tag !== '<pubmark>') {
      if (!seenMarks || !firstHeader || !row.trim()) continue;
      const header = readDelimitedSpreadsheetHeader(row);
      if (header?.course === firstHeader.course) {
        pendingHeader = [];
        startSheet(header);
      } else {
        pendingHeader.push(row);
      }
      continue;
    }
    // A header split across lines can include a separate average line.
    if (pendingHeader.length) {
      startSheet(readDelimitedSpreadsheetHeader(pendingHeader.join('\n')));
      pendingHeader = [];
    }
    seenMarks = true;

    const description = cleanPublishedField(fields[9]);
    const assignment = cleanPublishedField(fields[10]);
    const itemWeight = parsePercent(fields[7]);
    const marks = parseAssignmentMarks(fields[4], fields[8]);
    if ((!assignment && !description) || !Number.isFinite(itemWeight) || !marks) continue;

    (sheet?.assignments || assignments).push({
      id: cleanPublishedField(fields[1]),
      categoryId: cleanPublishedField(fields[3]) || 'unknown',
      category: assignment || description || '未命名作业',
      title: assignment ? description : '',
      possible: parseNumber(fields[11]),
      itemWeight,
      ...marks,
      contribution: marks.excused ? null : roundTwo(itemWeight * marks.scorePercent / 100)
    });
  }

  if (pendingHeader.length) startSheet(readDelimitedSpreadsheetHeader(pendingHeader.join('\n')));
  return { assignments, sheets, tagged };
}

function readDelimitedSpreadsheetHeader(row) {
  const fields = row.trim().split('\t').map(cleanHtml);
  const match = fields.length >= 4 && /^\d+$/.test(fields[0]) && /^\d+$/.test(fields[2])
    ? [null, ...fields]
    : cleanHtml(row).match(/^(\d+)\s+(.+?)\s+(\d+)\s+(Main spreadsheet|[^\d\s].*?)(?:\s+(\d{1,3}(?:\.\d+)?|---))?$/i);
  if (!match) return null;
  const [, code, subject, id, title, average] = match;
  return { course: code + ' ' + subject, sourceId: id, title, score: normalizeScore(average) };
}

function cleanPublishedField(value) {
  const cleaned = cleanHtml(value || '');
  return /^(?:description|\.\.\.)$/i.test(cleaned) ? '' : cleaned;
}

function parseGradebookTable(html) {
  let summaryColumns = null;
  let assignmentColumns = null;
  let summary = null;
  let sheet = null;
  const sheets = [];
  const assignments = [];

  for (const row of extractLeafTableRows(html)) {
    const cells = [...row.innerHtml.matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)]
      .map((cell) => cleanHtml(cell[1]).trim());
    if (!cells.length) continue;

    const normalized = cells.map((cell) => cell.toLowerCase().replace(/\s+/g, ' ').trim());
    if (normalized.includes('column') && normalized.includes('mark')) {
      const header = {
        title: normalized.indexOf('title'),
        assignment: normalized.indexOf('column'),
        description: normalized.indexOf('description'),
        weight: normalized.findIndex((cell) => cell.includes('overall') && cell.includes('value')),
        earned: normalized.indexOf('mark'),
        possible: normalized.indexOf('out of'),
        percent: normalized.indexOf('percent')
      };
      const hasSummary = [header.title, header.assignment, header.earned, header.percent].every((index) => index >= 0);
      const hasAssignments = [header.assignment, header.description, header.weight, header.earned, header.possible, header.percent]
        .every((index) => index >= 0);
      if (hasSummary || hasAssignments) {
        summaryColumns = hasSummary ? header : null;
        assignmentColumns = hasAssignments ? header : null;
        sheet = null;
        continue;
      }
    }

    if (summaryColumns) {
      const title = cells[summaryColumns.title];
      const isAverage = normalized[summaryColumns.assignment] === 'average' && !cells[summaryColumns.weight];
      const isTitleOnly = title && cells.every((cell, index) => index === summaryColumns.title || !cell);
      if (isAverage || isTitleOnly) {
        const score = isAverage
          ? normalizeScore(parseNumber(cells[summaryColumns.earned]) ?? parsePercent(cells[summaryColumns.percent]))
          : null;
        sheet = { title: title || '', score, isAverage, assignments: [] };
        sheets.push(sheet);
        if (isAverage && !summary) summary = { subject: /^main spreadsheet$/i.test(title) ? '' : title || '', score };
        continue;
      }
    }

    const rowColumns = assignmentColumns || inferAssignmentColumns(cells);
    if (!rowColumns) continue;

    const assignment = cells[rowColumns.assignment]?.trim() || '';
    const description = cells[rowColumns.description]?.trim() || '';
    const itemWeight = parsePercent(cells[rowColumns.weight]);
    const marks = parseAssignmentMarks(cells[rowColumns.earned], cells[rowColumns.percent]);
    if (!assignment || !Number.isFinite(itemWeight) || !marks) continue;

    const rowHtml = row.html;
    (sheet?.assignments || assignments).push({
      id: extractRowIdentifier(rowHtml, ['assignment', 'item', 'mark']),
      categoryId: extractRowIdentifier(rowHtml, ['category', 'column', 'group']) || 'unknown',
      category: assignment,
      title: description,
      possible: parseNumber(cells[rowColumns.possible]),
      itemWeight,
      ...marks,
      contribution: marks.excused ? null : roundTwo(itemWeight * marks.scorePercent / 100)
    });
  }

  return { summary, assignments, sheets: sheets.filter((sheet) => sheet.isAverage || sheet.assignments.length) };
}

function parseAssignmentMarks(mark, percent) {
  if ([mark, percent].some((value) => /^EXC$/i.test(cleanHtml(value || '').trim()))) {
    return { earned: null, scorePercent: null, excused: true };
  }
  const scorePercent = parsePercent(percent);
  return scorePercent === null ? null : { earned: parseNumber(mark), scorePercent };
}

function extractLeafTableRows(html) {
  return [...String(html).matchAll(/<tr\b([^>]*)>((?:(?!<tr\b)[\s\S])*?)<\/tr>/gi)]
    .map((row) => ({ html: row[0], attributes: row[1], innerHtml: row[2] }));
}

function inferAssignmentColumns(cells) {
  const percentIndexes = cells
    .map((cell, index) => (/^-?\d+(?:\.\d+)?\s*%$/.test(cell.trim()) ? index : -1))
    .filter((index) => index >= 0);
  if (percentIndexes.length < 2) return null;

  const percent = percentIndexes.at(-1);
  const weight = percentIndexes.at(-2);
  const inferred = {
    assignment: weight - 2,
    description: weight - 1,
    weight,
    earned: weight + 1,
    possible: weight + 2,
    percent
  };
  if (inferred.assignment < 0 || inferred.possible >= cells.length || inferred.percent <= inferred.possible) {
    return null;
  }
  return inferred;
}

function parseLegacyAssignmentItems(text) {
  const itemPattern = /(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+(?:\.\d+)?)\s+(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%\s+/g;
  const matches = [...text.matchAll(itemPattern)];
  return matches.map((match, index) => {
    const tailStart = match.index + match[0].length;
    const tailEnd = index + 1 < matches.length ? matches[index + 1].index : text.length;
    const titleInfo = parseAssignmentTitle(text.slice(tailStart, tailEnd));
    const itemWeight = Number(match[7]);
    const scorePercent = Number(match[8]);
    const categoryId = match[5];
    return {
      id: match[1],
      categoryId,
      category: titleInfo.assignment || '未命名作业',
      title: titleInfo.description,
      earned: Number(match[4]),
      possible: titleInfo.possible,
      itemWeight,
      scorePercent,
      contribution: roundTwo(itemWeight * scorePercent / 100)
    };
  }).filter((item) => Number.isFinite(item.scorePercent) && Number.isFinite(item.itemWeight));
}

function parseAssignmentTitle(text) {
  const parts = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  let possible = null;
  if (parts.length && /^-?\d+(?:\.\d+)?$/.test(parts.at(-1))) possible = Number(parts.pop());
  return {
    assignment: parts.join(' ').trim(),
    description: '',
    possible
  };
}

function extractRowIdentifier(html, names) {
  for (const name of names) {
    const pattern = new RegExp(`(?:data-)?${name}(?:-?id)?=["']?([\\w-]+)`, 'i');
    const match = String(html).match(pattern);
    if (match) return match[1];
  }
  return '';
}

function parsePercent(value) {
  const match = String(value || '').match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

function parseNumber(value) {
  const text = String(value || '').replace(/,/g, '').trim();
  return /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : null;
}

function parseExplicitGradebookScore(text) {
  const patterns = [
    /<stavg>\s*([\d.]+)\s*<\/stavg>/i,
    /<avg>\s*([\d.]+)\s*<\/avg>/i,
    /<average>\s*([\d.]+)\s*<\/average>/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) {
      const score = normalizeScore(match[1]);
      if (score !== null) return score;
    }
  }
  return null;
}

function normalizeScore(value) {
  if (value === null || value === undefined || value === '') return null;
  const score = Number(value);
  return Number.isFinite(score) && score >= 0 && score <= 120 ? score : null;
}

function roundTwo(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function cleanHtml(value) {
  return decodeHtmlEntities(String(value)
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim());
}

function decodeHtmlEntities(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (_, entity) => {
    if (entity[0] === '#') {
      const code = entity[1]?.toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    }
    return named[entity.toLowerCase()] ?? _;
  });
}

function dedupeGrades(grades) {
  const seen = new Set();
  return grades.filter((grade) => {
    const key = grade.subject.toLowerCase() + '|' + grade.score;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => a.subject.localeCompare(b.subject));
}
