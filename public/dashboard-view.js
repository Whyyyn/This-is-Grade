import { countedGrade, sortGrades } from './spreadsheet.js';
import {
  calculateEffortProgress,
  isEffortColumn,
  sortEffortColumnsFirst
} from './effort-progress.js';
import { updateSterileSummary } from './sterile-theme.js';
import { getPredictionCategories, predictCourseScore } from './prediction.js';

export function roundCourseScore(value) {
  return Math.round(Number(value) + Number.EPSILON);
}

export function formatCourseScore(value) {
  return Number.isFinite(value) ? String(roundCourseScore(value)) : '暂无总评';
}

export function roundHundredths(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function averageDetails(values) {
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) return null;
  const roundedScores = values.map(roundCourseScore);
  const rawAverage = values.reduce((sum, value) => sum + Number(value), 0) / values.length;
  const roundedAverageValue = Math.round(roundedScores.reduce((sum, value) => sum + value, 0) / roundedScores.length);
  return { rounded: roundedAverageValue, raw: rawAverage, roundedScores };
}

export function roundedAverage(values) {
  return averageDetails(values)?.rounded ?? null;
}

export function numericOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

export function formatPoints(item) {
  if (item.excused) return 'EXC（免计）';
  if (item.earned !== null && item.possible !== null) return roundHundredths(item.earned) + ' / ' + roundHundredths(item.possible);
  if (item.earned !== null) return String(roundHundredths(item.earned));
  return '--';
}

export function normalizeAssignments(assignments) {
  return sortEffortColumnsFirst(assignments.map((item) => {
    const sourceAssignment = String(item.category || '').trim();
    const sourceDescription = String(item.title || '').trim();
    return {
      id: String(item.id || ''),
      categoryId: String(item.categoryId || 'unknown'),
      spreadsheetId: item.spreadsheetId || '',
      category: sourceAssignment || sourceDescription || '未命名作业',
      title: sourceAssignment ? sourceDescription : '',
      earned: numericOrNull(item.earned),
      possible: numericOrNull(item.possible),
      itemWeight: Number(item.itemWeight) || 0,
      scorePercent: numericOrNull(item.scorePercent),
      excused: item.excused === true,
      contribution: Number(item.contribution) || 0
    };
  }).filter((item) => item.excused || Number.isFinite(item.scorePercent)));
}

export function resolvePinnedSubjects(subjects, grades) {
  const exact = new Map(grades.map((grade) => [grade.subject, grade.subject]));
  const normalized = new Map(grades.map((grade) => [normalizeSubjectKey(grade.subject), grade.subject]));
  const resolved = [];
  for (const subject of subjects) {
    const match = exact.get(subject) || normalized.get(normalizeSubjectKey(subject));
    if (match && !resolved.includes(match)) resolved.push(match);
  }
  return resolved;
}

export function normalizeSubjectKey(subject) {
  return String(subject || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/&amp;/g, '&')
    .replace(/[^\p{Letter}\p{Number}]+/gu, '');
}

export function encodeSubjectList(subjects) {
  return btoa(unescape(encodeURIComponent(JSON.stringify(subjects))));
}

export function decodeSubjectList(value) {
  try {
    const json = decodeURIComponent(escape(atob(value)));
    const parsed = JSON.parse(json);
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
  } catch {
    try {
      return value.split('|').map(decodeURIComponent).filter(Boolean);
    } catch {
      return [];
    }
  }
  return [];
}

export function loadUrlPinnedSubjects() {
  const fromUrl = new URLSearchParams(window.location.search).get('show');
  if (!fromUrl) return [];
  return decodeSubjectList(fromUrl).slice(0, 4);
}

export function loadPinnedSubjects() {
  const fromUrl = loadUrlPinnedSubjects();
  if (fromUrl.length) return fromUrl;
  try {
    const value = JSON.parse(localStorage.getItem('pinned-subjects') || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export function savePinnedSubjects(selectedSubjects, state) {
  const subjects = [...selectedSubjects].slice(0, 4);
  if (state) state.urlPinned = subjects;
  try {
    localStorage.setItem('pinned-subjects', JSON.stringify(subjects));
  } catch {
    // Safari may block localStorage in stricter privacy modes.
  }
  const next = new URL(window.location.href);
  if (subjects.length) {
    next.searchParams.set('show', encodeSubjectList(subjects));
  } else {
    next.searchParams.delete('show');
  }
  window.history.replaceState({}, '', next);
}

export function createExampleEffortGrades() {
  return [{
    subject: 'Precalculus',
    score: 87.4,
    assignments: [
      {
        id: 'quiz-1',
        categoryId: 'quiz',
        category: 'Chapter 1 Quiz',
        title: 'Functions and graphs',
        earned: 18,
        possible: 20,
        itemWeight: 10,
        scorePercent: 90,
        contribution: 9
      },
      {
        id: 'learning-behaviours',
        categoryId: 'learning-behaviours',
        category: 'Learning Behaviours',
        title: 'Learning behaviours & competencies from Class dojo',
        earned: 32,
        possible: 100,
        itemWeight: 14.29,
        scorePercent: 32,
        contribution: 4.57
      },
      {
        id: 'homework-1',
        categoryId: 'homework',
        category: 'Homework',
        title: 'Polynomial review',
        earned: 10,
        possible: 10,
        itemWeight: 5,
        scorePercent: 100,
        contribution: 5
      }
    ]
  }, {
    subject: 'Physics',
    score: 84.2,
    assignments: [
      {
        id: 'lab-1',
        categoryId: 'lab',
        category: 'Motion Lab',
        title: 'Constant acceleration',
        earned: 44,
        possible: 50,
        itemWeight: 12,
        scorePercent: 88,
        contribution: 10.56
      },
      {
        id: 'core-competency',
        categoryId: 'core-competency',
        category: 'Core Competency',
        title: 'Learning habits from ClassDojo',
        earned: 58,
        possible: 100,
        itemWeight: 14.29,
        scorePercent: 58,
        contribution: 8.29
      },
      {
        id: 'quiz-physics-1',
        categoryId: 'quiz',
        category: 'Kinematics Quiz',
        title: 'Displacement and velocity',
        earned: 17,
        possible: 20,
        itemWeight: 8,
        scorePercent: 85,
        contribution: 6.8
      }
    ]
  }];
}

export function createDashboardView({ state, els, loadEffortEndDate, setStatus, onSyncHistory }) {
  function updateGrades(grades, options = {}) {
    state.sheetKeyPrefix = options.sheetKeyPrefix || '';
    state.sourceGrades = grades
      .map((grade) => ({
        subject: String(grade.subject || '').trim(),
        score: numericOrNull(grade.score),
        spreadsheets: Array.isArray(grade.spreadsheets)
          ? grade.spreadsheets.map((sheet) => ({ ...sheet, score: numericOrNull(sheet.score) })) : [],
        assignments: normalizeAssignments(grade.assignments || [])
      }))
      .filter((grade) => grade.subject && (grade.score !== null || grade.assignments.length || grade.spreadsheets.length));
    state.grades = sortGrades(state.sourceGrades.map((grade) => {
      let preferredId;
      if (grade.spreadsheets.length && state.sheetKeyPrefix) {
        try { preferredId = localStorage.getItem(state.sheetKeyPrefix + grade.subject); } catch {}
      }
      return countedGrade(grade, preferredId);
    }));
    state.urlPinned = loadUrlPinnedSubjects();
    const preferredSubjects = state.urlPinned.length ? state.urlPinned : [...state.selected];
    state.selected = new Set(resolvePinnedSubjects(preferredSubjects, state.grades).slice(0, 4));
    if (!state.selected.size) {
      state.selected = new Set(state.grades.slice(0, 4).map((grade) => grade.subject));
      if (!state.urlPinned.length && options.saveDefaultSelection !== false) savePinnedSubjects(state.selected, state);
    }
    render();
  }

  function render() {
    updateSterileSummary(state.grades, state.effortIsDemo);
    ensureDetailSubject();
    renderPicker();
    renderAverage();
    renderDetailTabs();
    renderPredictionControls();
    renderPrediction();
    renderGradebookDetails();
    onSyncHistory?.();
  }

  function renderEffortProgress() {
    if (!state.effortEnabled || !els.effortEndDate) return;
    if (!els.effortEndDate.value) els.effortEndDate.value = loadEffortEndDate();
    const grade = state.grades.find((item) => item.subject === state.detailSubject);
    const assignment = grade?.assignments.find((item) => !item.excused
      && isEffortColumn(item));
    els.effortSubjectLabel.textContent = grade?.subject || '当前科目';
    els.effortSourceLabel.textContent = assignment?.category || assignment?.title || '自动检测栏目';

    if (!grade || !assignment) {
      els.effortEmpty.hidden = false;
      els.effortContent.hidden = true;
      els.effortEmpty.textContent = grade
        ? '这个科目没有找到 Core Competency、Learning Behavior 或 ClassDojo 栏目。'
        : '选择科目后，将自动检测并置顶核心素养 / ClassDojo 栏目。';
      return;
    }
    els.effortEmpty.hidden = true;
    els.effortContent.hidden = false;

    const progress = calculateEffortProgress(els.effortEndDate.value, assignment.scorePercent);
    if (!progress) return;

    const current = roundHundredths(progress.currentMark);
    const expected = roundHundredths(progress.expectedMark);
    const expectedGain = roundHundredths(progress.expectedGain);
    els.effortCurrentValue.textContent = String(current);
    els.effortExpectedValue.textContent = String(expected);
    els.effortTimeValue.textContent = progress.complete ? '已到期' : progress.calendarDaysLeft + ' 天';
    els.effortCurrentBar.style.width = current + '%';
    els.effortExpectedBar.style.width = expected + '%';
    els.effortCurrentBarValue.textContent = current + '%';
    els.effortExpectedBarValue.textContent = expected + '%';

    const difference = roundHundredths(progress.difference);
    const paceTone = difference >= 0 ? 'gain' : 'loss';
    els.effortContent.dataset.tone = paceTone;
    els.effortPace.dataset.tone = paceTone;
    els.effortPace.textContent = difference > 0
      ? '领先今日目标 ' + difference + ' 分'
      : difference < 0
        ? '落后今日目标 ' + Math.abs(difference) + ' 分'
        : '已达到今日目标';
    const daily = progress.dailyPointsNeeded === null ? '学期已结束，仍差 ' + roundHundredths(progress.pointsLeft) + ' 分'
      : '剩余每个上学日约需 +' + roundHundredths(progress.dailyPointsNeeded) + ' 分';
    els.effortSchedule.textContent =
      '今日应累计获得 +' + expectedGain + ' / 70 分 · ' +
      progress.completedSchoolDays + ' / ' + progress.totalSchoolDays + ' 个上学日 · ' + daily +
      '（按周一至周五估算）';
  }

  function loadExampleEffortGrades() {
    if (!state.effortIsDemo) {
      state.effortDemoBackup = {
        grades: state.grades,
        selected: new Set(state.selected),
        urlPinned: [...state.urlPinned],
        detailSubject: state.detailSubject,
        sourceGrades: state.sourceGrades,
        sheetKeyPrefix: state.sheetKeyPrefix,
        predictionSubject: state.predictionSubject,
        predictionCategory: state.predictionCategory
      };
    }
    state.effortIsDemo = true;
    const exampleGrades = createExampleEffortGrades();
    updateGrades(exampleGrades, { saveDefaultSelection: false });
    state.selected = new Set(exampleGrades.map((grade) => grade.subject));
    state.detailSubject = exampleGrades[0].subject;
    render();
    updateEffortDemoControls();
    setStatus('正在预览核心素养范例', 'ok');
  }

  function exitExampleEffortGrades() {
    const backup = state.effortDemoBackup;
    state.effortIsDemo = false;
    state.effortDemoBackup = null;
    if (backup) {
      state.grades = backup.grades;
      state.selected = backup.selected;
      state.urlPinned = backup.urlPinned;
      state.detailSubject = backup.detailSubject;
      state.sourceGrades = backup.sourceGrades;
      state.sheetKeyPrefix = backup.sheetKeyPrefix;
      state.predictionSubject = backup.predictionSubject;
      state.predictionCategory = backup.predictionCategory;
    }
    updateEffortDemoControls();
    render();
    setStatus(state.grades.length ? '已恢复真实成绩' : '待连接', state.grades.length ? 'ok' : '');
  }

  function updateEffortDemoControls() {
    if (els.loadExampleEffortButton) els.loadExampleEffortButton.hidden = state.effortIsDemo;
    if (els.exitExampleEffortButton) els.exitExampleEffortButton.hidden = !state.effortIsDemo;
  }

  function renderPicker() {
    if (!els.subjectPicker) return;
    els.subjectPicker.innerHTML = '';
    const overview = els.overviewSpreadsheets;
    if (overview) {
      overview.replaceChildren();
      for (const source of state.sourceGrades) {
        if (source.spreadsheets.length < 2) continue;
        const grade = state.grades.find((item) => item.subject === source.subject);
        const label = document.createElement('label');
        label.className = 'spreadsheet-field';
        const select = document.createElement('select');
        fillSpreadsheetSelect(select, source.spreadsheets, grade?.countedSpreadsheetId);
        select.addEventListener('change', () => chooseSpreadsheet(source.subject, select.value));
        label.append(source.subject + ' · 选择计入均分的成绩表', select);
        overview.append(label);
      }
      overview.hidden = !overview.childElementCount;
    }
    if (!state.grades.length) {
      const empty = document.createElement('p');
      empty.className = 'muted inline-empty';
      empty.textContent = '抓取成绩后可以选择要放大的四门课。';
      els.subjectPicker.append(empty);
      return;
    }
    for (const grade of state.grades) {
      const selected = state.selected.has(grade.subject);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'subject-chip';
      button.dataset.active = selected;
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      button.setAttribute('aria-label', `${selected ? '已选' : '未选'} · ${grade.subject} ${formatCourseScore(grade.score)}${Number.isFinite(grade.score) ? `，原始总分 ${grade.score}` : ''}`);
      const subject = document.createElement('span');
      subject.className = 'subject-chip-name';
      subject.textContent = grade.subject;
      const score = document.createElement('span');
      score.className = 'subject-chip-score';
      score.textContent = formatCourseScore(grade.score);
      const scores = document.createElement('span');
      scores.className = 'subject-chip-scores';
      scores.append(score);
      if (Number.isFinite(grade.score)) {
        const rawScore = document.createElement('span');
        rawScore.className = 'subject-chip-raw-score';
        rawScore.textContent = String(grade.score);
        rawScore.setAttribute('aria-hidden', 'true');
        scores.append(rawScore);
      }
      button.append(subject, document.createTextNode(' '), scores);
      const meta = document.createElement('span');
      meta.className = 'sterile-only subject-chip-meta';
      meta.textContent = `${grade.assignments.length} 项成绩`;
      button.append(meta);
      button.addEventListener('click', () => toggleSubject(grade.subject));
      els.subjectPicker.append(button);
    }
  }

  function toggleSubject(subject) {
    if (state.selected.has(subject)) {
      state.selected.delete(subject);
    } else {
      if (state.selected.size >= 4) {
        setStatus('最多选择四科，先取消一科再选择新的', 'bad');
        return;
      }
      state.selected.add(subject);
    }
    savePinnedSubjects(state.selected, state);
    if (!state.selected.has(state.detailSubject)) state.detailSubject = '';
    render();
  }

  function getSelectedGrades() {
    return state.grades.filter((grade) => state.selected.has(grade.subject));
  }

  function ensureDetailSubject() {
    const selectedGrades = getSelectedGrades();
    if (selectedGrades.some((grade) => grade.subject === state.detailSubject)) return;
    state.detailSubject = selectedGrades[0]?.subject || '';
  }

  function setDetailSubject(subject) {
    if (state.detailSubject === subject) return;
    state.detailSubject = subject;
    updateDetailTabSelection();
    renderGradebookDetails();
    onSyncHistory?.();
  }

  function updateDetailTabSelection() {
    if (!els.detailTabs) return;
    const selectedGrades = getSelectedGrades();
    const activeIndex = Math.max(0, selectedGrades.findIndex((grade) => grade.subject === state.detailSubject));
    els.detailTabs.style.setProperty('--detail-index', String(activeIndex));
    for (const button of els.detailTabs.querySelectorAll('.detail-tab')) {
      const active = Number(button.dataset.index) === activeIndex;
      button.dataset.active = String(active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (els.detailSubjectSelect) els.detailSubjectSelect.value = state.detailSubject;
  }

  function renderAverage() {
    if (!els.selectionCount || !els.averageValue || !els.averageFormula) return;
    const selectedGrades = getSelectedGrades();
    els.selectionCount.textContent = selectedGrades.length + ' / 4';
    const details = averageDetails(selectedGrades.map((grade) => grade.score));
    if (!details) {
      els.averageValue.textContent = '--';
      els.averageFormula.textContent = !selectedGrades.length
        ? '选择四科后计算'
        : selectedGrades.length < 4
          ? `再选择 ${4 - selectedGrades.length} 科即可计算`
          : '所选科目中有尚未发布的总评';
      return;
    }
    const rounded = selectedGrades.map((grade) => grade.subject + ' ' + roundCourseScore(grade.score));
    els.averageValue.textContent = details.rounded;
    els.averageFormula.textContent = rounded.join(' + ') + ' -> ' + details.rounded + '; 未四舍五入均分 ' + roundHundredths(details.raw);
  }

  function renderDetailTabs() {
    if (!els.detailTabs) return;
    els.detailTabs.innerHTML = '';
    const selectedGrades = getSelectedGrades();
    if (els.detailSubjectSelect) {
      els.detailSubjectSelect.innerHTML = '';
      els.detailSubjectSelect.disabled = !selectedGrades.length;
    }
    els.detailTabs.style.setProperty('--detail-count', String(Math.max(selectedGrades.length, 1)));
    if (!selectedGrades.length) {
      els.detailTabs.style.setProperty('--detail-index', '0');
      const empty = document.createElement('p');
      empty.className = 'muted inline-empty';
      empty.textContent = '在四科均分中选择科目后，即可切换查看成绩明细。';
      els.detailTabs.append(empty);
      if (els.detailSubjectSelect) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = '抓取成绩后选择';
        els.detailSubjectSelect.append(option);
      }
      return;
    }
    const activeIndex = Math.max(0, selectedGrades.findIndex((grade) => grade.subject === state.detailSubject));
    els.detailTabs.style.setProperty('--detail-index', String(activeIndex));
    for (const [index, grade] of selectedGrades.entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'detail-tab';
      button.dataset.index = String(index);
      button.dataset.active = grade.subject === state.detailSubject;
      button.textContent = grade.subject + ' · ' + formatCourseScore(grade.score);
      button.setAttribute('aria-pressed', grade.subject === state.detailSubject ? 'true' : 'false');
      button.addEventListener('mouseenter', () => setDetailSubject(grade.subject));
      button.addEventListener('focus', () => setDetailSubject(grade.subject));
      button.addEventListener('click', () => setDetailSubject(grade.subject));
      els.detailTabs.append(button);

      if (els.detailSubjectSelect) {
        const option = document.createElement('option');
        option.value = grade.subject;
        option.textContent = grade.subject + ' · ' + formatCourseScore(grade.score);
        option.selected = grade.subject === state.detailSubject;
        els.detailSubjectSelect.append(option);
      }
    }
  }

  function renderPredictionControls() {
    if (!els.predictionCourse) return;
    const currentSubject = els.predictionCourse.value || state.predictionSubject || state.grades[0]?.subject || '';
    els.predictionCourse.innerHTML = '';
    for (const grade of state.grades) {
      const option = document.createElement('option');
      option.value = grade.subject;
      option.textContent = grade.subject;
      els.predictionCourse.append(option);
    }
    els.predictionCourse.disabled = !state.grades.length;
    state.predictionSubject = state.grades.some((grade) => grade.subject === currentSubject) ? currentSubject : state.grades[0]?.subject || '';
    els.predictionCourse.value = state.predictionSubject;

    const grade = getPredictionGrade();
    const categories = getPredictionCategories(grade);
    const currentCategory = els.predictionCategory.value || state.predictionCategory || categories[0]?.key || '';
    els.predictionCategory.innerHTML = '';
    for (const category of categories) {
      const option = document.createElement('option');
      option.value = category.key;
      option.textContent = '每项 ' + category.itemWeight + '% · ' + category.items.length + ' 项（合计 ' + roundHundredths(category.weight) + '%）';
      els.predictionCategory.append(option);
    }
    els.predictionCategory.disabled = !categories.length;
    state.predictionCategory = categories.some((category) => category.key === currentCategory) ? currentCategory : categories[0]?.key || '';
    els.predictionCategory.value = state.predictionCategory;
  }

  function renderPrediction() {
    if (!els.predictedCourse) return;
    const grade = getPredictionGrade();
    const newScore = Number(els.predictionScore?.value || 100);
    if (grade && !Number.isFinite(grade.score)) {
      els.predictedCourse.textContent = '--';
      els.predictedAverage.textContent = '--';
      els.predictionDelta.textContent = grade.countedSpreadsheetId
        ? '所选成绩表尚未发布平均分，请在科目明细中切换成绩表'
        : '课程总评尚未发布，暂时无法预测整科分数';
      return;
    }
    const prediction = predictCourseScore(grade, state.predictionCategory, newScore);
    if (!grade || !prediction) {
      els.predictedCourse.textContent = '--';
      els.predictedAverage.textContent = '--';
      els.predictionDelta.textContent = '暂无可预测作业';
      return;
    }
    els.predictedCourse.textContent = String(roundCourseScore(prediction.score));
    const selectedGrades = getSelectedGrades();
    const predictedValues = selectedGrades.map((item) => item.subject === grade.subject ? prediction.score : item.score);
    const newAverage = roundedAverage(predictedValues);
    els.predictedAverage.textContent = newAverage === null ? '--' : String(newAverage);
    const delta = roundHundredths(prediction.score - grade.score);
    const oldDetails = averageDetails(selectedGrades.map((item) => item.score));
    const newDetails = averageDetails(predictedValues);
    const averageText = !oldDetails || !newDetails ? '选四科后显示均分变化' : '均分 ' + oldDetails.rounded + ' -> ' + newDetails.rounded + '，未四舍五入 ' + roundHundredths(oldDetails.raw) + ' -> ' + roundHundredths(newDetails.raw);
    els.predictionDelta.textContent = grade.subject + ': ' + roundCourseScore(grade.score) + ' -> ' + roundCourseScore(prediction.score) + ' (' + (delta >= 0 ? '+' : '') + delta + '); ' + averageText;
  }

  function getPredictionGrade() {
    return state.grades.find((grade) => grade.subject === state.predictionSubject) || state.grades[0] || null;
  }

  function chooseSpreadsheet(subject, id) {
    const source = state.sourceGrades.find((grade) => grade.subject === subject);
    if (!source) return;
    const next = countedGrade(source, id);
    if (state.sheetKeyPrefix) {
      try { localStorage.setItem(state.sheetKeyPrefix + source.subject, next.countedSpreadsheetId); } catch {}
    }
    state.grades = sortGrades(state.grades.map((grade) => grade.subject === source.subject ? next : grade));
    render();
  }

  function fillSpreadsheetSelect(select, spreadsheets, selectedId) {
    select.replaceChildren(...spreadsheets.map((sheet, index) => {
      const option = document.createElement('option');
      option.value = sheet.id;
      const title = sheet.title ? ' · ' + sheet.title : '';
      const average = Number.isFinite(sheet.score) ? sheet.score + '%' : '未发布平均分';
      option.textContent = '成绩表 ' + (index + 1) + title + ' · ' + average;
      return option;
    }));
    select.value = selectedId || '';
  }

  function renderGradebookDetails() {
    const grade = getSelectedGrades().find((item) => item.subject === state.detailSubject);
    const spreadsheets = state.sourceGrades.find((item) => item.subject === grade?.subject)?.spreadsheets || [];
    const selected = spreadsheets.find((sheet) => sheet.id === grade?.countedSpreadsheetId);
    if (els.detailSpreadsheetField) els.detailSpreadsheetField.hidden = spreadsheets.length <= 1;
    if (els.detailSpreadsheetSelect) fillSpreadsheetSelect(els.detailSpreadsheetSelect, spreadsheets, selected?.id);

    const assignments = grade?.assignments || [];
    const scoredAssignments = assignments.filter((item) => !item.excused);
    renderEffortProgress();
    renderTable(grade, assignments, selected);
    renderAssignmentChart(grade, scoredAssignments);
  }

  function renderTable(grade, assignments, spreadsheet) {
    if (!els.gradeRows) return;
    els.gradeRows.innerHTML = '';
    if (!grade) {
      const row = insertGradeRow();
      const cell = row.insertCell();
      cell.setAttribute('role', 'cell');
      cell.colSpan = 5;
      cell.className = 'empty-detail';
      cell.textContent = state.grades.length ? '选择展示的四门课后，这里会显示对应小成绩。' : '抓取成绩后显示小成绩明细。';
      return;
    }

    const totalRow = insertGradeRow();
    totalRow.className = 'course-total-row';
    const totalLabel = document.createElement('th');
    totalLabel.scope = 'row';
    totalLabel.setAttribute('role', 'rowheader');
    totalLabel.textContent = spreadsheet ? '成绩表平均' : '总分';
    const score = spreadsheet ? spreadsheet.score : grade.score;
    totalRow.append(totalLabel);
    appendCell(totalRow, grade.subject);
    appendCell(totalRow, Number.isFinite(score) ? String(score) : spreadsheet ? '暂无平均分' : '暂无总评', 'course-total-score');
    appendCell(totalRow, Number.isFinite(score) ? score + '%' : '—');
    appendCell(totalRow, '—');

    if (!assignments.length) {
      const row = insertGradeRow();
      appendCell(row, '小成绩');
      appendCell(row, '暂无小成绩明细');
      appendCell(row, '--');
      appendCell(row, '--');
      appendCell(row, '--');
      return;
    }

    for (const item of assignments) {
      const row = insertGradeRow();
      appendCell(row, item.category);
      appendCell(row, item.title || '—');
      appendCell(row, formatPoints(item));
      appendCell(row, item.excused ? '—' : roundHundredths(item.scorePercent) + '%');
      appendCell(row, roundHundredths(item.itemWeight) + '%');
    }
  }

  function insertGradeRow() {
    const row = els.gradeRows.insertRow();
    row.setAttribute('role', 'row');
    return row;
  }

  function appendCell(row, value, className = '') {
    const cell = document.createElement('td');
    if (className) cell.className = className;
    cell.setAttribute('role', 'cell');
    cell.textContent = value;
    if (row.parentElement === els.gradeRows && row.cells.length >= 2) {
      const headerCell = row.closest?.('table')?.tHead?.rows?.[0]?.cells?.[row.cells.length];
      if (headerCell) cell.dataset.label = headerCell.textContent;
    }
    row.append(cell);
  }

  function renderAssignmentChart(grade, assignments) {
    if (!els.assignmentChart) return;
    els.assignmentChart.innerHTML = '';
    if (!grade) {
      els.assignmentChart.append(createChartEmpty('选择展示科目后显示作业权重图。'));
      return;
    }
    if (!assignments.length) {
      els.assignmentChart.append(createChartEmpty('这个科目没有可绘制的小成绩。'));
      return;
    }

    const items = buildChartItems(assignments);
    const chart = document.createElement('div');
    chart.className = 'donut-layout';
    const detail = document.createElement('p');
    detail.className = 'chart-detail muted';
    const showItemDetail = (item) => {
      const description = item.description ? ' · ' + item.description : '';
      detail.textContent = item.title + description + ' | weight ' + roundHundredths(item.displayWeight) + '% | score ' + roundHundredths(item.scorePercent) + '% | ' + formatPoints(item.assignment);
      for (const node of chart.querySelectorAll('[data-chart-item]')) {
        node.dataset.active = node.dataset.chartItem === item.id ? 'true' : 'false';
      }
    };
    chart.append(createDonutSvg(items, showItemDetail));

    const legend = document.createElement('div');
    legend.className = 'donut-legend';
    for (const item of items) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'legend-item';
      row.dataset.chartItem = item.id;
      row.dataset.active = 'false';
      row.title = item.title + (item.description ? ' · ' + item.description : '') + ' · 占比 ' + roundHundredths(item.displayWeight) + '% · 实得 ' + roundHundredths(item.scorePercent) + '%';
      row.innerHTML =
        '<span class="legend-swatch" style="--swatch:' + item.color + ';opacity:' + item.opacity + '"></span>' +
        '<span class="legend-text"><strong>' + escapeHtml(item.title) + '</strong><small>' +
        roundHundredths(item.displayWeight) + '% · ' + roundHundredths(item.scorePercent) + '% · ' + escapeHtml(formatPoints(item.assignment)) +
        '</small></span>';
      row.addEventListener('mouseenter', () => showItemDetail(item));
      row.addEventListener('focus', () => showItemDetail(item));
      row.addEventListener('click', () => showItemDetail(item));
      legend.append(row);
    }
    chart.append(legend);
    chart.append(detail);
    if (items[0]) showItemDetail(items[0]);
    els.assignmentChart.append(chart);
  }

  function createChartEmpty(text) {
    const empty = document.createElement('p');
    empty.className = 'muted chart-empty';
    empty.textContent = text;
    return empty;
  }

  function buildChartItems(assignments) {
    const colors = ['#3b82f6', '#ef4444', '#22c55e', '#f59e0b', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#14b8a6'];
    const positiveWeights = assignments.map((item) => Math.max(0, Number(item.itemWeight) || 0));
    const hasWeights = positiveWeights.some((weight) => weight > 0);
    const weights = hasWeights ? positiveWeights : assignments.map(() => 1);
    const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
    const groups = new Map();
    assignments.forEach((item, index) => {
      const weight = weights[index];
      const displayWeight = hasWeights ? weight : 100 / assignments.length;
      const groupKey = roundHundredths(displayWeight);
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push({
        id: 'assignment-' + index,
        assignment: item,
        title: item.category || item.title || '未命名作业',
        description: item.title || '',
        displayWeight,
        share: weight / total,
        scorePercent: Number(item.scorePercent) || 0,
        patternId: 'lossPattern' + index
      });
    });
    const items = [...groups.values()].flatMap((group, groupIndex) => group.map((item, index) => ({
      ...item,
      color: colors[groupIndex] || `hsl(${Math.round(groupIndex * 137.508) % 360} 70% 50%)`,
      opacity: group.length === 1 ? 1 : 1 - 0.65 * index / (group.length - 1)
    })));
    ensureAdjacentChartContrast(items);
    return items;
  }

  function ensureAdjacentChartContrast(items) {
    const visible = items.filter((item) => {
      const span = item.share * 360;
      const earned = span * clamp(item.scorePercent / 100, 0, 1);
      return earned > 0.1 || span - earned > 0.1;
    });
    if (visible.length < 2) return;
    const sameAppearance = (a, b) => a.color === b.color
      && Math.round(a.opacity * 255) === Math.round(b.opacity * 255);
    visible.forEach((item, index) => {
      const previous = visible[(index + visible.length - 1) % visible.length];
      if (!sameAppearance(item, previous)) return;
      const next = visible[(index + 1) % visible.length];
      item.opacity = [1, 0.78, 0.56, 0.35].find((opacity) => {
        const candidate = { color: item.color, opacity };
        return !sameAppearance(candidate, previous) && !sameAppearance(candidate, next);
      });
    });
  }

  function createDonutSvg(items, onActivate) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 240 240');
    svg.setAttribute('role', 'img');
    svg.classList.add('donut');

    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    for (const item of items) {
      const pattern = document.createElementNS('http://www.w3.org/2000/svg', 'pattern');
      pattern.setAttribute('id', item.patternId);
      pattern.setAttribute('patternUnits', 'userSpaceOnUse');
      pattern.setAttribute('width', '8');
      pattern.setAttribute('height', '8');
      const base = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      base.setAttribute('width', '8');
      base.setAttribute('height', '8');
      base.setAttribute('fill', item.color);
      base.setAttribute('opacity', '0.28');
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      line.setAttribute('d', 'M-2 8 L8 -2 M2 10 L10 2');
      line.setAttribute('stroke', item.color);
      line.setAttribute('stroke-width', '2');
      pattern.append(base, line);
      defs.append(pattern);
    }
    svg.append(defs);

    let cursor = -90;
    for (const item of items) {
      const span = item.share * 360;
      const earnedSpan = span * clamp(item.scorePercent / 100, 0, 1);
      const lostSpan = Math.max(0, span - earnedSpan);
      if (earnedSpan > 0.1) svg.append(createArcPath(120, 120, 98, 58, cursor, cursor + earnedSpan, item.color, item, onActivate));
      if (lostSpan > 0.1) svg.append(createArcPath(120, 120, 98, 58, cursor + earnedSpan, cursor + span, 'url(#' + item.patternId + ')', item, onActivate));
      cursor += span;
    }

    const center = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    center.setAttribute('x', '120');
    center.setAttribute('y', '116');
    center.setAttribute('text-anchor', 'middle');
    center.classList.add('donut-center');
    center.textContent = '权重';
    const sub = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    sub.setAttribute('x', '120');
    sub.setAttribute('y', '138');
    sub.setAttribute('text-anchor', 'middle');
    sub.classList.add('donut-sub');
    sub.textContent = '实得 / 未满';
    svg.append(center, sub);
    return svg;
  }

  function createArcPath(cx, cy, outerRadius, innerRadius, startAngle, endAngle, fill, item, onActivate) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const safeEndAngle = endAngle - startAngle >= 359.99 ? startAngle + 359.99 : endAngle;
    path.setAttribute('d', donutSegmentPath(cx, cy, outerRadius, innerRadius, startAngle, safeEndAngle));
    path.setAttribute('fill', fill);
    path.setAttribute('fill-opacity', String(item.opacity));
    path.setAttribute('tabindex', '0');
    path.setAttribute('data-chart-item', item.id);
    path.setAttribute('data-active', 'false');
    path.setAttribute('aria-label', item.title + ', weight ' + roundHundredths(item.displayWeight) + '%, score ' + roundHundredths(item.scorePercent) + '%');
    path.classList.add('donut-segment');
    const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    title.textContent = item.title + ' · 占比 ' + roundHundredths(item.displayWeight) + '% · 实得 ' + roundHundredths(item.scorePercent) + '%';
    path.append(title);
    if (onActivate) {
      path.addEventListener('mouseenter', () => onActivate(item));
      path.addEventListener('focus', () => onActivate(item));
      path.addEventListener('click', () => onActivate(item));
    }
    return path;
  }

  function donutSegmentPath(cx, cy, outerRadius, innerRadius, startAngle, endAngle) {
    const startOuter = polarToCartesian(cx, cy, outerRadius, endAngle);
    const endOuter = polarToCartesian(cx, cy, outerRadius, startAngle);
    const startInner = polarToCartesian(cx, cy, innerRadius, startAngle);
    const endInner = polarToCartesian(cx, cy, innerRadius, endAngle);
    const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
    return [
      'M', startOuter.x, startOuter.y,
      'A', outerRadius, outerRadius, 0, largeArc, 0, endOuter.x, endOuter.y,
      'L', startInner.x, startInner.y,
      'A', innerRadius, innerRadius, 0, largeArc, 1, endInner.x, endInner.y,
      'Z'
    ].join(' ');
  }

  function polarToCartesian(cx, cy, radius, angleInDegrees) {
    const angleInRadians = angleInDegrees * Math.PI / 180;
    return {
      x: cx + radius * Math.cos(angleInRadians),
      y: cy + radius * Math.sin(angleInRadians)
    };
  }

  function copyLayoutLink() {
    savePinnedSubjects(state.selected, state);
    const link = window.location.href;
    navigator.clipboard?.writeText(link).then(() => {
      setStatus('布局链接已复制', 'ok');
    }).catch(() => {
      window.prompt('复制这个链接', link);
    });
  }

  return {
    updateGrades,
    chooseSpreadsheet,
    toggleSubject,
    getSelectedGrades,
    ensureDetailSubject,
    setDetailSubject,
    render,
    renderPicker,
    renderAverage,
    renderDetailTabs,
    updateDetailTabSelection,
    renderPredictionControls,
    renderPrediction,
    renderGradebookDetails,
    renderTable,
    renderAssignmentChart,
    renderEffortProgress,
    loadExampleEffortGrades,
    exitExampleEffortGrades,
    updateEffortDemoControls,
    copyLayoutLink
  };
}
