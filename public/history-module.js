import { historyTooltipPlacement, renderHistoryTooltip, updateHistoryTooltipScroll } from './history-tooltip.js';
import { isPerfectNewGrade, createPerfectGradeBadge } from './grade-celebration.js';
import { diffGradeSnapshots } from './grade-changes.js';
import { sanitizeSnapshot, historyPoints, historyEventsForPoint } from './grade-history.js';
import { averageDetails, clamp, escapeHtml, roundHundredths } from './dashboard-view.js';

export function randomBase64(length) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return bytesToBase64(bytes);
}

export function bytesToBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function normalizePasswordForHistory(password) {
  return String(password || '').trim();
}

export async function deriveKey(email, password, saltBase64) {
  const passphrase = normalizeEmail(email) + '\n' + normalizePasswordForHistory(password);
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: base64ToBytes(saltBase64), iterations: 310000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptSnapshot(snapshot, key, salt) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(snapshot))
  );
  return {
    salt,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    schema_version: 1
  };
}

export async function decryptSnapshot(record, key) {
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(record.iv) },
    key,
    base64ToBytes(record.ciphertext)
  );
  const snapshot = JSON.parse(new TextDecoder().decode(plaintext));
  return sanitizeSnapshot(snapshot);
}

export async function decryptHistoryRecords(records, email, password, keys = new Map()) {
  const snapshots = [];
  for (const record of records) {
    if (!keys.has(record.salt)) keys.set(record.salt, await deriveKey(email, password, record.salt));
    snapshots.push(await decryptSnapshot(record, keys.get(record.salt)));
  }
  // The comparison baseline is the newest server record, even if device clocks
  // were wrong. Sort by capture time only for chart presentation.
  const latest = snapshots.at(-1);
  return { latest, snapshots: snapshots.sort((a, b) => new Date(a.capturedAt) - new Date(b.capturedAt)) };
}

function isValidBase64(value, minLength) {
  if (typeof value !== 'string' || value.length < minLength || value.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    base64ToBytes(value);
    return true;
  } catch {
    return false;
  }
}

function isValidEncryptedSnapshotRecord(item) {
  return Boolean(
    item && typeof item === 'object'
    && typeof item.id === 'string' && item.id
    && typeof item.created_at === 'string' && item.created_at
    && isValidBase64(item.salt, 16)
    && isValidBase64(item.iv, 12)
    && isValidBase64(item.ciphertext, 24)
    && item.schema_version === 1
  );
}

export async function fetchAllEncryptedHistoryPages(fetchPage, { pageSize = 200, maxPages = 500 } = {}) {
  const pages = [];
  const seenCursors = new Set();
  let cursor = '';
  for (let index = 0; index < maxPages; index++) {
    const page = await fetchPage({ limit: pageSize, cursor });
    if (!page || typeof page !== 'object' || !Array.isArray(page.snapshots) || typeof page.hasMore !== 'boolean') {
      throw new Error('历史分页响应格式无效，导出已中止。');
    }
    if (cursor && page.snapshots.length === 0) {
      throw new Error('历史记录在导出期间发生变化，备份可能不完整，请重试。');
    }
    if (!page.snapshots.every(isValidEncryptedSnapshotRecord)) {
      throw new Error('历史分页包含无效记录，导出已中止。');
    }
    pages.push(page.snapshots);
    if (!page.hasMore) {
      const seenIds = new Set();
      const all = [];
      for (const pageSnapshots of pages.reverse()) {
        for (const item of pageSnapshots) {
          if (seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          all.push(item);
        }
      }
      return all;
    }
    if (typeof page.nextCursor !== 'string' || !page.nextCursor) {
      throw new Error('历史分页游标缺失，导出已中止。');
    }
    if (seenCursors.has(page.nextCursor)) {
      throw new Error('历史分页游标重复，导出已中止。');
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new Error('历史记录页数超出上限，导出已中止。');
}

export function createExampleHistory() {
  const dayOffsets = [42, 35, 28, 21, 14, 9, 4, 0];
  const courses = [
    { subject: 'AP Calculus AB', scores: [84.2, 84.2, 85.4, 88.7, 88.7, 89.5, 92.1, 93.4], events: ['Limits Quiz', 'Derivative Check', 'Unit 2 Test', 'Related Rates', 'Curve Sketching', 'Optimization Quiz', 'Mock Exam', 'Final Review'] },
    { subject: 'English Literature', scores: [91.4, 91.4, 92.2, 93.1, 92.6, 92.6, 95.1, 94.7], events: ['Poetry Response', 'Close Reading', 'Hamlet Essay', 'Seminar', 'Timed Writing', 'Research Draft', 'Presentation', 'Final Essay'] },
    { subject: 'Physics', scores: [78.8, 81.3, 83.9, 83.9, 85.6, 87.4, 86.9, 89.2], events: ['Motion Lab', 'Kinematics Quiz', 'Forces Test', 'Friction Lab', 'Energy Quiz', 'Momentum Test', 'Waves Lab', 'Unit Exam'] },
    { subject: 'Economics', scores: [88.5, 89.2, 91.8, 91.8, 92.4, 93.7, 92.9, 94.1], events: ['Supply Quiz', 'Market Graphs', 'Elasticity Test', 'Policy Brief', 'GDP Quiz', 'Inflation Case', 'Trade Debate', 'Macro Exam'] }
  ];
  const now = new Date();
  return dayOffsets.map((daysAgo, snapshotIndex) => ({
    capturedAt: new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, 16, 30).toISOString(),
    grades: courses.map((course, courseIndex) => ({
      subject: course.subject,
      score: course.scores[snapshotIndex],
      assignments: course.events.slice(0, snapshotIndex + 1).filter((_, eventIndex) => !(courseIndex === 2 && snapshotIndex >= 6 && eventIndex === 1)).map((title, eventIndex) => {
        const baseScore = 76 + ((courseIndex * 11 + eventIndex * 7) % 23);
        const revisedScore = eventIndex === 0 && snapshotIndex >= 4 ? Math.min(100, baseScore + 7) : baseScore;
        return {
          category: `Unit ${Math.floor(eventIndex / 2) + 1}`,
          title,
          earned: revisedScore,
          possible: 100,
          scorePercent: revisedScore,
          itemWeight: 8 + (eventIndex % 3) * 2
        };
      })
    }))
  }));
}

function defaultDownloadJson(filename, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function createHistoryModule({
  state,
  els,
  gradeCelebration,
  fetchImpl = (...args) => fetch(...args),
  confirmImpl = (message) => window.confirm(message),
  downloadJson = defaultDownloadJson
}) {
  function setHistoryStatus(text, tone = '') {
    if (!els.historyStatus) return;
    els.historyStatus.textContent = text;
    els.historyStatus.dataset.tone = tone;
  }

  function clearAccountHistory({
    statusText = '等待抓取',
    statusTone = '',
    chartMessage = '成功抓取一次后会建立加密历史基准。'
  } = {}) {
    state.historySnapshots = [];
    state.historyLiveSnapshots = [];
    state.historyIsDemo = false;
    state.historySubject = '';
    hideHistoryTooltip(true);
    gradeCelebration?.dismiss?.();
    if (els.revealModal) els.revealModal.hidden = true;
    if (els.revealList) {
      els.revealList.replaceChildren?.();
      els.revealList.innerHTML = '';
    }
    if (els.historySummary) {
      els.historySummary.hidden = true;
      els.historySummary.removeAttribute?.('data-tone');
      els.historySummary.replaceChildren?.();
      els.historySummary.innerHTML = '';
    }
    if (els.historyTooltip) {
      els.historyTooltip.removeAttribute?.('data-tone');
      els.historyTooltip.replaceChildren?.();
      els.historyTooltip.innerHTML = '';
    }
    renderHistorySubjectOptions([]);
    updateHistoryDemoControls();
    if (els.historyChart) {
      els.historyChart.removeAttribute?.('data-tone');
      els.historyChart.innerHTML = `<p class="muted chart-empty">${escapeHtml(chartMessage)}</p>`;
    }
    setHistoryStatus(statusText, statusTone);
  }

  function createHistorySnapshot() {
    return sanitizeSnapshot({
      capturedAt: new Date().toISOString(),
      grades: state.sourceGrades.map((grade) => ({
        subject: grade.subject,
        score: Number.isFinite(grade.score) ? roundHundredths(grade.score) : null,
        assignments: grade.assignments.filter((item) => !item.excused).map((item) => ({
          id: item.id,
          spreadsheetId: item.spreadsheetId,
          categoryId: item.categoryId,
          category: item.category,
          title: item.title,
          earned: item.earned,
          possible: item.possible,
          // Keep the exact mark: rounding 99.999% must not trigger a 100% celebration.
          scorePercent: item.scorePercent,
          itemWeight: roundHundredths(item.itemWeight)
        }))
      }))
    });
  }

  async function fetchEncryptedHistoryPage({ accountId, limit = 120, cursor = '' }) {
    const query = `limit=${encodeURIComponent(String(limit))}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetchImpl(`/api/history?${query}`, {
      credentials: 'same-origin',
      headers: { 'X-History-Account': accountId },
      signal: AbortSignal.timeout(15000)
    });
    let data;
    try {
      data = await response.json();
    } catch {
      if (!response.ok) {
        const error = new Error('历史功能暂时不可用');
        error.status = response.status;
        throw error;
      }
      throw new Error('历史服务返回了无效响应，请重试。');
    }
    if (!response.ok) {
      const error = new Error(data?.error || '历史功能暂时不可用');
      error.status = response.status;
      if (data?.code) error.code = data.code;
      throw error;
    }
    if (
      !data || typeof data !== 'object'
      || !Array.isArray(data.snapshots)
      || typeof data.hasMore !== 'boolean'
      || (data.hasMore && (typeof data.nextCursor !== 'string' || !data.nextCursor))
    ) {
      throw new Error('历史分页响应格式无效，请重试。');
    }
    if (!data.snapshots.every(isValidEncryptedSnapshotRecord)) {
      throw new Error('历史分页包含无效记录，请重试。');
    }
    return {
      snapshots: data.snapshots,
      hasMore: data.hasMore,
      nextCursor: data.hasMore ? data.nextCursor : null
    };
  }

  async function fetchAllEncryptedHistory(accountId) {
    return fetchAllEncryptedHistoryPages(
      ({ limit, cursor }) => fetchEncryptedHistoryPage({ accountId, limit, cursor })
    );
  }

  async function saveEncryptedSnapshot(record, accountId) {
    const response = await fetchImpl('/api/history', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-History-Account': accountId
      },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify(record)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || '历史保存失败');
      error.status = response.status;
      if (data.code) error.code = data.code;
      throw error;
    }
    return data;
  }

  async function deleteEncryptedHistory(accountId) {
    const response = await fetchImpl('/api/history', {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: { 'X-History-Account': accountId },
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || '删除失败');
      error.status = response.status;
      if (data.code) error.code = data.code;
      throw error;
    }
    return data;
  }

  async function handleEncryptedHistory(email, password, accountId = state.activeAccountId) {
    if (!email || !password || !state.grades.length) return;
    if (!accountId) {
      setHistoryStatus('请先重新抓取当前账号成绩后再读取历史', 'bad');
      return;
    }
    if (!crypto?.subtle) {
      setHistoryStatus('浏览器不支持加密历史', 'bad');
      return;
    }
    try {
      const snapshot = createHistorySnapshot();
      const { snapshots: records } = await fetchEncryptedHistoryPage({ accountId, limit: 120 });
      if (!records.length) {
        const salt = randomBase64(16);
        const key = await deriveKey(email, password, salt);
        await saveEncryptedSnapshot(await encryptSnapshot(snapshot, key, salt), accountId);
        setHistoryStatus('已建立历史基准', 'ok');
        renderHistoryChart([snapshot]);
        return;
      }

      const keys = new Map();
      const { snapshots: decrypted, latest } = await decryptHistoryRecords(records, email, password, keys);
      const allChanges = diffGradeSnapshots(latest.grades, snapshot.grades);
      if (!allChanges.length) {
        setHistoryStatus('没有发现成绩变化', 'ok');
        renderHistoryChart(decrypted);
        return;
      }

      const salt = records.at(-1).salt;
      await saveEncryptedSnapshot(await encryptSnapshot(snapshot, keys.get(salt), salt), accountId);
      renderHistoryChart([...decrypted, snapshot]);
      const changes = createRevealChanges(allChanges, latest, snapshot);
      if (!changes.length) {
        setHistoryStatus('成绩有变化，没有新增/删去成绩', 'ok');
        return;
      }
      setHistoryStatus('发现新增/删去成绩', 'ok');
      showRevealModal(changes);
    } catch (error) {
      if (error.name === 'OperationError') {
        clearAccountHistory({
          statusText: '历史解不开，密码和第一次建立历史时不完全一样。',
          statusTone: 'bad',
          chartMessage: '成绩已正常抓取，但历史记录解不开。可能是第一次输入密码时多了空格、换了密码，或这个浏览器里已有旧历史。可以删除所有历史后重新抓取建立新基准。'
        });
        return;
      }
      setHistoryStatus(error.message || '历史功能暂时不可用', 'bad');
    }
  }

  async function exportEncryptedBackup() {
    if (!state.activeAccountId) {
      throw new Error('请先在当前标签页成功抓取一次成绩后再导出备份。');
    }
    const records = await fetchAllEncryptedHistory(state.activeAccountId);
    const payload = {
      exportedAt: new Date().toISOString(),
      count: records.length,
      complete: true,
      snapshots: records
    };
    downloadJson('encrypted-grade-history.json', payload);
    return payload;
  }

  async function deleteAllHistory() {
    if (!state.activeAccountId) {
      setHistoryStatus('请先在当前标签页成功抓取一次成绩后再删除历史', 'bad');
      return false;
    }
    const accountLabel = state.activeAccountEmail || '';
    const message = accountLabel
      ? `确定删除 ${accountLabel} 的所有加密历史记录吗？这个操作不能恢复。`
      : '确定删除所有加密历史记录吗？这个操作不能恢复。';
    if (!confirmImpl(message)) return false;
    try {
      await deleteEncryptedHistory(state.activeAccountId);
      clearAccountHistory({
        statusText: '历史已删除',
        statusTone: 'ok',
        chartMessage: '历史记录已删除。'
      });
      return true;
    } catch (error) {
      setHistoryStatus(error.message || '删除失败', 'bad');
      return false;
    }
  }

  function createRevealChanges(changes, oldSnapshot, newSnapshot) {
    const selectedSubjects = [...state.selected];
    const oldAverage = averageForSubjects(oldSnapshot, selectedSubjects);
    const newAverage = averageForSubjects(newSnapshot, selectedSubjects);
    return changes.filter((change) => ['assignment-added', 'assignment-removed'].includes(change.type)
      && change.oldCourse && change.newCourse).map((change) => ({
        ...change,
        type: change.type === 'assignment-added' ? 'new-assignment' : 'deleted-assignment',
        title: change.label,
        oldAverage,
        newAverage
      }));
  }

  function averageForSubjects(snapshot, subjects) {
    if (subjects.length !== 4) return null;
    const values = subjects.map((subject) => snapshot.grades.find((grade) => grade.subject === subject)?.score);
    if (values.some((value) => !Number.isFinite(value))) return null;
    return averageDetails(values);
  }

  function showRevealModal(changes) {
    gradeCelebration?.prepare?.(changes);
    renderRevealList(changes);
    if (els.revealModal) els.revealModal.hidden = false;
  }

  function renderRevealList(changes) {
    if (!els.revealList) return;
    els.revealList.innerHTML = '';
    changes.forEach((change) => {
      const item = document.createElement('article');
      item.className = 'reveal-item';
      const summary = document.createElement('div');
      const title = document.createElement('h3');
      title.textContent = change.subject;
      const hint = document.createElement('p');
      hint.className = 'muted inline-empty';
      hint.textContent = describeChangeType(change.type) + ' · ' + (change.title || '未命名成绩');
      summary.append(title, hint);
      const badge = document.createElement('span');
      badge.className = 'reveal-badge';
      badge.textContent = change.type === 'deleted-assignment' ? '删去' : '新增';
      item.append(summary, badge);

      const details = document.createElement('details');
      details.className = 'reveal-details';
      const detailsSummary = document.createElement('summary');
      detailsSummary.textContent = '查看引起的变化';
      const secret = document.createElement('p');
      secret.className = 'reveal-secret muted';
      secret.textContent = revealText(change);
      if (isPerfectNewGrade(change)) secret.prepend(createPerfectGradeBadge());
      details.append(detailsSummary, secret);
      item.append(details);
      els.revealList.append(item);
    });
  }

  function revealText(change) {
    const pieces = [];
    if (change.type === 'new-assignment' && change.newItem) {
      pieces.push('新增成绩：' + roundHundredths(change.newItem.scorePercent) + '%，权重 ' + roundHundredths(change.newItem.itemWeight) + '%，得分 ' + formatSnapshotPoints(change.newItem));
    }
    if (change.type === 'deleted-assignment' && change.oldItem) {
      pieces.push('删去成绩：' + roundHundredths(change.oldItem.scorePercent) + '%，权重 ' + roundHundredths(change.oldItem.itemWeight) + '%，得分 ' + formatSnapshotPoints(change.oldItem));
    }
    pieces.push('科目总分 ' + formatSnapshotScore(change.oldCourse.score) + ' -> ' + formatSnapshotScore(change.newCourse.score));
    if (change.oldAverage && change.newAverage) {
      pieces.push('四科均分 ' + change.oldAverage.rounded + ' -> ' + change.newAverage.rounded + '，未四舍五入 ' + roundHundredths(change.oldAverage.raw) + ' -> ' + roundHundredths(change.newAverage.raw));
    }
    return pieces.join('；');
  }

  function describeChangeType(type) {
    return {
      'new-assignment': '新增成绩',
      'deleted-assignment': '删去成绩'
    }[type] || '成绩变化';
  }

  function formatSnapshotPoints(item) {
    if (item.earned !== null && item.possible !== null) return roundHundredths(item.earned) + ' / ' + roundHundredths(item.possible);
    if (item.earned !== null) return String(roundHundredths(item.earned));
    return '--';
  }

  function formatSnapshotScore(value) {
    return Number.isFinite(value) ? roundHundredths(value) + '%' : '暂无总评';
  }

  function renderHistoryChart(snapshots = state.historySnapshots, options = {}) {
    if (!els.historyChart) return;
    hideHistoryTooltip(true);
    const receivedSnapshots = arguments.length > 0;
    if (receivedSnapshots) {
      state.historySnapshots = Array.isArray(snapshots) ? snapshots : [];
      state.historyIsDemo = options.demo === true;
      if (!state.historyIsDemo) state.historyLiveSnapshots = state.historySnapshots;
      if (state.detailSubject) state.historySubject = state.detailSubject;
    }
    snapshots = state.historySnapshots;
    updateHistoryDemoControls();

    const subjects = historySubjects(snapshots);
    if (state.detailSubject && !subjects.includes(state.detailSubject)) subjects.unshift(state.detailSubject);
    renderHistorySubjectOptions(subjects);
    if (!snapshots.length || !subjects.length) {
      els.historyChart.removeAttribute?.('data-tone');
      els.historyChart.innerHTML = '<p class="muted chart-empty">暂无历史记录。</p>';
      if (els.historySummary) els.historySummary.hidden = true;
      return;
    }

    const subject = state.historySubject;
    const points = historyPoints(snapshots, subject);
    if (!points.length) {
      els.historyChart.removeAttribute?.('data-tone');
      els.historyChart.innerHTML = `<p class="muted chart-empty">${escapeHtml(subject)} 暂无历史记录。</p>`;
      if (els.historySummary) els.historySummary.hidden = true;
      return;
    }
    const fitChart = document.documentElement.dataset.theme === 'sterile';
    const minChartWidth = fitChart
      ? Math.max(280, Math.max(0, points.length - 1) * 38 + 78)
      : Math.max(920, points.length * 38 + 78);
    const width = Math.max(minChartWidth, fitChart ? (els.historyChart.clientWidth || 0) : 0);
    const height = 310;
    const plot = { left: 54, right: 24, top: 28, bottom: 46 };

    const scores = points.map((point) => point.score);
    let minScore = Math.floor((Math.min(...scores) - 3) / 5) * 5;
    let maxScore = Math.ceil((Math.max(...scores) + 3) / 5) * 5;
    minScore = Math.max(0, minScore);
    maxScore = Math.min(120, maxScore);
    if (maxScore - minScore < 10) {
      minScore = Math.max(0, minScore - 5);
      maxScore = Math.min(120, maxScore + 5);
    }
    const chartRange = Math.max(1, maxScore - minScore);
    const xFor = (index) => plot.left + (points.length === 1 ? 0.5 : index / (points.length - 1)) * (width - plot.left - plot.right);
    const yFor = (score) => height - plot.bottom - ((score - minScore) / chartRange) * (height - plot.top - plot.bottom);
    points.forEach((point, index) => {
      point.x = xFor(index);
      point.y = yFor(point.score);
    });

    const firstScore = points[0].score;
    const lastScore = points.at(-1).score;
    const periodDelta = roundHundredths(lastScore - firstScore);
    const tone = periodDelta > 0 ? 'gain' : periodDelta < 0 ? 'loss' : 'flat';
    if (els.historyChart.dataset) els.historyChart.dataset.tone = tone;
    renderHistorySummary(points, periodDelta);

    const linePath = points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ');
    const areaPath = `${linePath} L ${points.at(-1).x} ${height - plot.bottom} L ${points[0].x} ${height - plot.bottom} Z`;
    const lineSegments = points.slice(1).map((point, index) => {
      const previousPoint = points[index];
      const delta = point.score - previousPoint.score;
      const segmentTone = delta > 0 ? 'gain' : delta < 0 ? 'loss' : 'flat';
      return `<path class="history-line" data-tone="${segmentTone}" d="M ${previousPoint.x} ${previousPoint.y} L ${point.x} ${point.y}"></path>`;
    }).join('');
    const gridLines = Array.from({ length: 5 }, (_, index) => {
      const score = maxScore - (chartRange * index / 4);
      const y = yFor(score);
      return `<line class="history-grid" x1="${plot.left}" y1="${y}" x2="${width - plot.right}" y2="${y}"></line><text class="history-label history-y-label" x="${plot.left - 10}" y="${y + 4}">${roundHundredths(score)}</text>`;
    }).join('');
    const labelIndexes = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
    const dateLabels = labelIndexes.map((pointIndex) => {
      const point = points[pointIndex];
      return `<text class="history-label history-date-label" x="${point.x}" y="${height - 16}">${escapeHtml(formatHistoryDate(point.snapshot.capturedAt, false))}</text>`;
    }).join('');
    const pointSpacing = points.length > 1 ? Math.abs(points[1].x - points[0].x) : width - plot.left - plot.right;
    const eventHitWidth = clamp(pointSpacing * 0.72, 28, 68);
    const eventTargets = points.map((point, index) => {
      const events = historyEventsForPoint(points, index, subject);
      const pointDelta = index ? point.score - points[index - 1].score : 0;
      const pointTone = pointDelta > 0 ? 'gain' : pointDelta < 0 ? 'loss' : 'flat';
      const label = `${subject} ${roundHundredths(point.score)}%，${formatHistoryDate(point.snapshot.capturedAt, true)}，${events.map((event) => event.text).join('；')}`;
      return `<g class="history-event-target" data-point-index="${index}" data-tone="${pointTone}" tabindex="0" role="button" aria-label="${escapeHtml(label)}">
        <rect class="history-event-hitbox" x="${point.x - eventHitWidth / 2}" y="${plot.top}" width="${eventHitWidth}" height="${height - plot.top - plot.bottom}"></rect>
        <line class="history-event-line" x1="${point.x}" y1="${plot.top}" x2="${point.x}" y2="${height - plot.bottom}"></line>
        <circle class="history-point" cx="${point.x}" cy="${point.y}" r="5"></circle>
      </g>`;
    }).join('');

    els.historyChart.innerHTML = `
      <svg class="history-svg" style="min-width: ${minChartWidth}px" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(subject)}成绩历史走势">
        <defs>
          <linearGradient id="historyAreaGradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="currentColor" stop-opacity="0.28"></stop>
            <stop offset="100%" stop-color="currentColor" stop-opacity="0"></stop>
          </linearGradient>
        </defs>
        ${gridLines}
        <path class="history-area" d="${areaPath}"></path>
        ${lineSegments}
        ${eventTargets}
        ${dateLabels}
      </svg>`;
    bindHistoryPointTooltips(points, subject);
  }

  function syncHistoryWithDetail() {
    if (!state.detailSubject || state.historySubject === state.detailSubject) return;
    state.historySubject = state.detailSubject;
    renderHistoryChart();
  }

  function historySubjects(snapshots) {
    const subjects = [];
    const newestFirst = [...snapshots].reverse();
    for (const snapshot of newestFirst) {
      for (const grade of snapshot.grades) {
        if (Number.isFinite(grade.score) && !subjects.includes(grade.subject)) subjects.push(grade.subject);
      }
    }
    return subjects;
  }

  function renderHistorySubjectOptions(subjects) {
    if (!els.historySubjectSelect) return;
    els.historySubjectSelect.replaceChildren();
    if (!subjects.length) {
      const option = document.createElement('option');
      option.textContent = '抓取成绩后选择';
      els.historySubjectSelect.append(option);
      els.historySubjectSelect.disabled = true;
      return;
    }
    if (!subjects.includes(state.historySubject)) state.historySubject = subjects[0];
    for (const subject of subjects) {
      const option = document.createElement('option');
      option.value = subject;
      option.textContent = subject;
      option.selected = subject === state.historySubject;
      els.historySubjectSelect.append(option);
    }
    els.historySubjectSelect.disabled = false;
  }

  function renderHistorySummary(points, periodDelta) {
    if (!els.historySummary) return;
    const latest = points.at(-1);
    const previous = points.at(-2);
    const latestDelta = previous ? roundHundredths(latest.score - previous.score) : 0;
    els.historySummary.hidden = false;
    if (els.historySummary.dataset) {
      els.historySummary.dataset.tone = latestDelta > 0 ? 'gain' : latestDelta < 0 ? 'loss' : 'flat';
    }
    els.historySummary.innerHTML = `
      <strong>${roundHundredths(latest.score)}%</strong>
      <span>${formatSignedScore(latestDelta)} 本次</span>
      <small>${formatSignedScore(periodDelta)} 区间 · ${points.length} 个节点</small>`;
  }

  function bindHistoryPointTooltips(points, subject) {
    const tooltip = els.historyTooltip;
    if (!tooltip) return;
    const show = (node, pointIndex) => {
      const point = points[pointIndex];
      const previousPoint = points[pointIndex - 1];
      const deltaValue = previousPoint ? roundHundredths(point.score - previousPoint.score) : 0;
      const tone = deltaValue > 0 ? 'gain' : deltaValue < 0 ? 'loss' : 'flat';
      const events = historyEventsForPoint(points, pointIndex, subject);
      const rect = node.getBoundingClientRect();
      tooltip.dataset.tone = tone;
      renderHistoryTooltip(tooltip, {
        subject,
        score: point.score,
        previousScore: previousPoint?.score,
        capturedAt: point.snapshot.capturedAt,
        dateLabel: formatHistoryDate(point.snapshot.capturedAt, true),
        events,
        onClose: () => hideHistoryTooltip(true)
      });
      tooltip.style.visibility = 'hidden';
      tooltip.hidden = false;
      tooltip.style.maxHeight = '';
      const chartRect = els.historyChart.getBoundingClientRect();
      const pointRects = [...els.historyChart.querySelectorAll('.history-point')]
        .map((pointNode) => pointNode.getBoundingClientRect())
        .filter((pointRect) => pointRect.right > chartRect.left && pointRect.left < chartRect.right
          && pointRect.bottom > 0 && pointRect.top < window.innerHeight);
      const placement = historyTooltipPlacement({
        anchor: rect,
        points: pointRects,
        width: tooltip.offsetWidth,
        height: tooltip.offsetHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      });
      if (!placement) {
        hideHistoryTooltip(true);
        return;
      }
      tooltip.style.maxHeight = `${placement.height}px`;
      tooltip.style.left = `${placement.left}px`;
      tooltip.style.top = `${placement.top}px`;
      updateHistoryTooltipScroll(tooltip);
      tooltip.style.visibility = 'visible';
    };
    for (const node of els.historyChart.querySelectorAll('.history-event-target')) {
      const pointIndex = Number(node.dataset.pointIndex);
      const anchor = node.querySelector('.history-point') || node;
      node.addEventListener('pointerenter', (event) => {
        if (event.pointerType === 'mouse' && !state.historyTooltipPinned) {
          cancelHistoryTooltipHide();
          show(anchor, pointIndex);
        }
      });
      node.addEventListener('pointerleave', scheduleHistoryTooltipHide);
      node.addEventListener('focus', () => {
        if (!state.historyTooltipPinned) show(anchor, pointIndex);
      });
      node.addEventListener('blur', scheduleHistoryTooltipHide);
      node.addEventListener('click', (event) => {
        event.preventDefault();
        const isSamePinnedPoint = state.historyTooltipPinned && state.historyTooltipPoint === pointIndex;
        if (isSamePinnedPoint) {
          hideHistoryTooltip(true);
          return;
        }
        state.historyTooltipPinned = true;
        state.historyTooltipPoint = pointIndex;
        show(anchor, pointIndex);
      });
    }
  }

  function hideHistoryTooltip(force) {
    if (!els.historyTooltip || (!force && state.historyTooltipPinned)) return;
    cancelHistoryTooltipHide();
    els.historyTooltip.hidden = true;
    if (els.historyTooltip.style) els.historyTooltip.style.visibility = '';
    if (force) {
      state.historyTooltipPinned = false;
      state.historyTooltipPoint = -1;
    }
  }

  function scheduleHistoryTooltipHide() {
    if (state.historyTooltipPinned) return;
    cancelHistoryTooltipHide();
    state.historyTooltipHideTimer = window.setTimeout(() => hideHistoryTooltip(false), 240);
  }

  function cancelHistoryTooltipHide() {
    if (state.historyTooltipHideTimer === null) return;
    window.clearTimeout(state.historyTooltipHideTimer);
    state.historyTooltipHideTimer = null;
  }

  function formatHistoryDate(value, includeTime) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '未知时间';
    return new Intl.DateTimeFormat('zh-CN', includeTime
      ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
      : { month: 'numeric', day: 'numeric' }
    ).format(date);
  }

  function formatSignedScore(value) {
    const number = roundHundredths(value);
    return `${number > 0 ? '+' : ''}${number}`;
  }

  function updateHistoryDemoControls() {
    if (els.loadExampleHistoryButton) els.loadExampleHistoryButton.hidden = state.historyIsDemo;
    if (els.exitExampleHistoryButton) els.exitExampleHistoryButton.hidden = !state.historyIsDemo;
  }

  return {
    setHistoryStatus,
    clearAccountHistory,
    fetchEncryptedHistoryPage,
    fetchAllEncryptedHistory,
    saveEncryptedSnapshot,
    deleteEncryptedHistory,
    handleEncryptedHistory,
    exportEncryptedBackup,
    deleteAllHistory,
    renderHistoryChart,
    syncHistoryWithDetail,
    hideHistoryTooltip,
    scheduleHistoryTooltipHide,
    cancelHistoryTooltipHide,
    updateHistoryDemoControls
  };
}
