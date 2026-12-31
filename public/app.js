import { initializeOnboarding } from './onboarding.js';
import { initializeSterileNavigation } from './sterile-theme.js';
import { storeBrowserCredential } from './browser-credentials.js';
import { createGradeCelebration } from './grade-celebration.js';
import { createDashboardScrapeController } from './scrape-ui.js';
import { createRecentActivityController } from './recent-activity.js';
import { createDashboardView, loadPinnedSubjects } from './dashboard-view.js';
import {
  createExampleHistory,
  createHistoryModule,
  normalizePasswordForHistory
} from './history-module.js';
import { createSettingsModule, loadEffortEndDate } from './settings-module.js';
import { createNotificationsModule } from './notifications-module.js';

const state = {
  grades: [],
  selected: new Set(loadPinnedSubjects()),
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
  form: document.querySelector('#scrapeForm'),
  email: document.querySelector('#email'),
  password: document.querySelector('#password'),
  status: document.querySelector('#status'),
  credentialNotice: document.querySelector('#credentialNotice'),
  credentialNoticeMessage: document.querySelector('#credentialNoticeMessage'),
  credentialNoticeClose: document.querySelector('#credentialNoticeClose'),
  subjectPicker: document.querySelector('#subjectPicker'),
  selectionCount: document.querySelector('#selectionCount'),
  averageValue: document.querySelector('#averageValue'),
  averageFormula: document.querySelector('#averageFormula'),
  detailTabs: document.querySelector('#detailTabs'),
  detailSubjectSelect: document.querySelector('#detailSubjectSelect'),
  overviewSpreadsheets: document.querySelector('#overviewSpreadsheets'),
  detailSpreadsheetField: document.querySelector('#detailSpreadsheetField'),
  detailSpreadsheetSelect: document.querySelector('#detailSpreadsheetSelect'),
  gradeRows: document.querySelector('#gradeRows'),
  assignmentChart: document.querySelector('#assignmentChart'),
  refreshButton: document.querySelector('#refreshButton'),
  settingsButton: document.querySelector('#settingsButton'),
  settingsModal: document.querySelector('#settingsModal'),
  settingsCloseButton: document.querySelector('#settingsCloseButton'),
  themeOptions: [...document.querySelectorAll('input[name="theme"]')],
  marketModeOptions: [...document.querySelectorAll('input[name="market-mode"]')],
  effortFeatureToggle: document.querySelector('#effortFeatureToggle'),
  realtimeSettingsSection: document.querySelector('#realtimeSettingsSection'),
  realtimeFeatureToggle: document.querySelector('#realtimeFeatureToggle'),
  realtimeControls: document.querySelector('#realtimeControls'),
  realtimeInviteCode: document.querySelector('#realtimeInviteCode'),
  realtimeStatus: document.querySelector('#realtimeStatus'),
  realtimeRequirements: document.querySelector('#realtimeRequirements'),
  realtimeRetryButton: document.querySelector('#realtimeRetryButton'),
  realtimeDisableButton: document.querySelector('#realtimeDisableButton'),
  realtimeLoginButton: document.querySelector('#realtimeLoginButton'),
  realtimeCleanupSection: document.querySelector('#realtimeCleanupSection'),
  realtimeCleanupNote: document.querySelector('#realtimeCleanupNote'),
  realtimeCleanupStatus: document.querySelector('#realtimeCleanupStatus'),
  realtimeCleanupRetryButton: document.querySelector('#realtimeCleanupRetryButton'),
  realtimeCleanupButton: document.querySelector('#realtimeCleanupButton'),
  exportButton: document.querySelector('#exportButton'),
  copyLayoutButton: document.querySelector('#copyLayoutButton'),
  historyStatus: document.querySelector('#historyStatus'),
  historySubjectSelect: document.querySelector('#historySubjectSelect'),
  historySummary: document.querySelector('#historySummary'),
  historyChart: document.querySelector('#historyChart'),
  historyTooltip: document.querySelector('#historyTooltip'),
  historyExportButton: document.querySelector('#historyExportButton'),
  historyDeleteButton: document.querySelector('#historyDeleteButton'),
  loadExampleHistoryButton: document.querySelector('#loadExampleHistoryButton'),
  exitExampleHistoryButton: document.querySelector('#exitExampleHistoryButton'),
  loadExampleEffortButton: document.querySelector('#loadExampleEffortButton'),
  exitExampleEffortButton: document.querySelector('#exitExampleEffortButton'),
  revealModal: document.querySelector('#revealModal'),
  revealList: document.querySelector('#revealList'),
  revealAllButton: document.querySelector('#revealAllButton'),
  revealCloseButton: document.querySelector('#revealCloseButton'),
  predictionCourse: document.querySelector('#predictionCourse'),
  predictionCategory: document.querySelector('#predictionCategory'),
  predictionScore: document.querySelector('#predictionScore'),
  predictedCourse: document.querySelector('#predictedCourse'),
  predictedAverage: document.querySelector('#predictedAverage'),
  predictionDelta: document.querySelector('#predictionDelta'),
  effortCard: document.querySelector('#effortCard'),
  effortEndDate: document.querySelector('#effortEndDate'),
  effortSubjectLabel: document.querySelector('#effortSubjectLabel'),
  effortSourceLabel: document.querySelector('#effortSourceLabel'),
  effortEmpty: document.querySelector('#effortEmpty'),
  effortContent: document.querySelector('#effortContent'),
  effortCurrentValue: document.querySelector('#effortCurrentValue'),
  effortExpectedValue: document.querySelector('#effortExpectedValue'),
  effortTimeValue: document.querySelector('#effortTimeValue'),
  effortCurrentBar: document.querySelector('#effortCurrentBar'),
  effortExpectedBar: document.querySelector('#effortExpectedBar'),
  effortCurrentBarValue: document.querySelector('#effortCurrentBarValue'),
  effortExpectedBarValue: document.querySelector('#effortExpectedBarValue'),
  effortPace: document.querySelector('#effortPace'),
  effortSchedule: document.querySelector('#effortSchedule'),
  changelogCard: document.querySelector('#changelogCard'),
  changelogList: document.querySelector('#changelogList'),
  changelogBuild: document.querySelector('#changelogBuild')
};

let historyResizeTimer;

function setStatus(text, tone = '') {
  els.status.textContent = text;
  els.status.dataset.tone = tone;
}

const gradeCelebration = createGradeCelebration(els.revealList);
const recentActivity = createRecentActivityController({
  dialog: document.querySelector('#recentActivityModal'),
  button: document.querySelector('#recentActivityButton'),
  closeButton: document.querySelector('#recentActivityCloseButton'),
  list: document.querySelector('#recentActivityList'),
  status: document.querySelector('#recentActivityStatus')
});

const historyModule = createHistoryModule({ state, els, gradeCelebration });
const dashboardView = createDashboardView({
  state,
  els,
  loadEffortEndDate,
  setStatus,
  onSyncHistory: () => historyModule.syncHistoryWithDetail()
});

let notificationsModule;
const settingsModule = createSettingsModule({
  state,
  els,
  onThemeChanged: () => {
    if (state.historySnapshots.length) historyModule.renderHistoryChart();
  },
  onEffortChanged: () => dashboardView.renderEffortProgress(),
  onOpen: () => notificationsModule?.updatePrerequisites()
});

notificationsModule = createNotificationsModule({
  els,
  getCredentials: () => ({
    email: els.email.value.trim(),
    password: normalizePasswordForHistory(els.password.value)
  }),
  closeSettings: () => settingsModule.closeSettings(),
  focusLogin: () => {
    els.form?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    els.email?.focus({ preventScroll: true });
  }
});

async function loadBrowserCredential() {
  if (!('credentials' in navigator) || !window.PasswordCredential) return;
  try {
    const credential = await navigator.credentials.get({ password: true, mediation: 'optional' });
    if (credential?.id && !els.email.value) els.email.value = credential.id;
    if (credential?.password && !els.password.value) els.password.value = credential.password;
  } catch {
    // Browser password managers can decline programmatic access.
  }
}

const scrapeController = createDashboardScrapeController({
  state,
  dashboardView,
  historyModule,
  recentActivity,
  els,
  setStatus,
  saveCredential: storeBrowserCredential
});

els.password.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    els.form.requestSubmit();
  }
});

els.credentialNoticeClose.addEventListener('click', () => {
  els.credentialNotice.hidden = true;
});

els.form.addEventListener('submit', (event) => {
  event.preventDefault();
  void scrapeController.submit({
    email: els.email.value.trim(),
    password: normalizePasswordForHistory(els.password.value),
    realtimeDeviceId: notificationsModule.getActiveDeviceId()
  });
});

for (const input of [els.email, els.password]) {
  for (const event of ['input', 'change']) {
    input?.addEventListener(event, () => notificationsModule.updatePrerequisites());
  }
}
window.addEventListener('focus', () => notificationsModule.updatePrerequisites());

els.predictionCourse?.addEventListener('change', () => {
  state.predictionSubject = els.predictionCourse.value;
  state.predictionCategory = '';
  dashboardView.render();
});
els.detailSubjectSelect?.addEventListener('change', () => {
  dashboardView.setDetailSubject(els.detailSubjectSelect.value);
});
els.detailSpreadsheetSelect.addEventListener('change', () => {
  dashboardView.chooseSpreadsheet(state.detailSubject, els.detailSpreadsheetSelect.value);
});
els.predictionCategory?.addEventListener('change', () => {
  state.predictionCategory = els.predictionCategory.value;
  dashboardView.renderPrediction();
});
els.predictionScore?.addEventListener('input', () => dashboardView.renderPrediction());
document.querySelector('#predictionHelpToggle')?.addEventListener('click', (event) => {
  const help = document.querySelector('#predictionHelp');
  if (!help) return;
  help.hidden = !help.hidden;
  event.currentTarget.setAttribute('aria-expanded', String(!help.hidden));
});
document.querySelector('#predictionExampleScore')?.addEventListener('input', (event) => {
  const score = Number(event.currentTarget.value);
  const average = (70 + 90 + score) / 3;
  const delta = (average - 80) * 0.3;
  document.querySelector('#predictionExampleScoreValue').textContent = score + '%';
  document.querySelector('#predictionExampleAverage').textContent = average.toFixed(1) + '%';
  document.querySelector('#predictionExampleDelta').textContent = (delta >= 0 ? '+' : '') + delta.toFixed(2);
  document.querySelector('#predictionExampleTotal').textContent = (85 + delta).toFixed(2);
});
els.historySubjectSelect?.addEventListener('change', () => {
  state.historySubject = els.historySubjectSelect.value;
  historyModule.renderHistoryChart();
});
els.copyLayoutButton?.addEventListener('click', () => dashboardView.copyLayoutLink());
els.loadExampleHistoryButton?.addEventListener('click', () => {
  historyModule.renderHistoryChart(createExampleHistory(), { demo: true });
  historyModule.setHistoryStatus('正在预览范例数据', 'ok');
  settingsModule.closeSettings();
  els.historyChart?.scrollIntoView({ behavior: 'smooth', block: 'center' });
});
els.exitExampleHistoryButton?.addEventListener('click', () => {
  historyModule.renderHistoryChart(state.historyLiveSnapshots, { demo: false });
  historyModule.setHistoryStatus(state.historyLiveSnapshots.length ? '已恢复真实历史' : '等待抓取', state.historyLiveSnapshots.length ? 'ok' : '');
  settingsModule.closeSettings();
});
els.loadExampleEffortButton?.addEventListener('click', () => {
  dashboardView.loadExampleEffortGrades();
  if (state.effortEnabled) {
    settingsModule.closeSettings();
    document.querySelector('.effort-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else {
    setStatus('范例已载入，请打开“核心素养进度”', 'ok');
  }
});
els.exitExampleEffortButton?.addEventListener('click', () => {
  dashboardView.exitExampleEffortGrades();
  settingsModule.closeSettings();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Tab' && !els.settingsModal?.hidden) {
    const focusable = [...els.settingsModal.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]')].filter((element) => element.getClientRects().length);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
  if (event.key === 'Escape' && !els.settingsModal?.hidden) settingsModule.closeSettings();
  if (event.key === 'Escape') historyModule.hideHistoryTooltip(true);
});
document.addEventListener('pointerdown', (event) => {
  if (!event.target.closest?.('.history-event-target, .history-tooltip')) historyModule.hideHistoryTooltip(true);
});
window.addEventListener('resize', () => {
  historyModule.hideHistoryTooltip(true);
  clearTimeout(historyResizeTimer);
  if (document.documentElement.dataset.theme === 'sterile' && state.historySnapshots.length) {
    historyResizeTimer = setTimeout(() => historyModule.renderHistoryChart(), 120);
  }
});
document.addEventListener('scroll', (event) => {
  if (!els.historyTooltip?.contains(event.target)) historyModule.hideHistoryTooltip(true);
}, true);
els.historyTooltip?.addEventListener('pointerenter', () => historyModule.cancelHistoryTooltipHide());
els.historyTooltip?.addEventListener('pointerleave', () => historyModule.scheduleHistoryTooltipHide());
els.historyTooltip?.addEventListener('focusin', () => historyModule.cancelHistoryTooltipHide());
els.historyTooltip?.addEventListener('focusout', (event) => {
  if (!els.historyTooltip.contains(event.relatedTarget)) historyModule.scheduleHistoryTooltipHide();
});
els.refreshButton.addEventListener('click', () => {
  if (els.email.value.trim() && els.password.value) {
    els.form.requestSubmit();
  } else {
    setStatus('请输入邮箱和密码后抓取', 'bad');
  }
});
els.exportButton.addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state.sourceGrades, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'webtess-grades.json';
  anchor.click();
  URL.revokeObjectURL(url);
});

els.historyExportButton?.addEventListener('click', async () => {
  try {
    await historyModule.exportEncryptedBackup();
    historyModule.setHistoryStatus('已导出密文备份', 'ok');
  } catch (error) {
    historyModule.setHistoryStatus(error.message || '导出失败', 'bad');
  }
});

els.historyDeleteButton?.addEventListener('click', () => {
  void historyModule.deleteAllHistory();
});

els.revealCloseButton?.addEventListener('click', () => {
  gradeCelebration.dismiss();
  if (els.revealModal) els.revealModal.hidden = true;
});

els.revealAllButton?.addEventListener('click', () => {
  for (const details of els.revealList.querySelectorAll('details')) details.open = true;
  gradeCelebration.revealAll();
});

settingsModule.setupHumanTranslations();
loadBrowserCredential();
void notificationsModule.load();

dashboardView.render();
initializeSterileNavigation();
initializeOnboarding({
  openSettings: () => settingsModule.openSettings(),
  closeSettings: () => settingsModule.closeSettings(),
  applyTheme: (theme) => settingsModule.applyTheme(theme)
});
