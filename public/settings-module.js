import { defaultTermEndDate } from './effort-progress.js';
import { normalizeThemeChoice } from './sterile-theme.js';

const CHANGELOG_API = 'https://api.github.com/repos/Whyyyn/This-is-Grade/commits?sha=main&per_page=100';
const CHANGELOG_URL = 'https://github.com/Whyyyn/This-is-Grade/commits/main/';

export function isThemeChoice(value) {
  return ['system', 'light', 'dark', 'webtess', 'hacker', 'sterile'].includes(value);
}

export function isMarketMode(value) {
  return ['a-share', 'international'].includes(value);
}

export function loadTheme() {
  const fromUrl = normalizeThemeChoice(new URLSearchParams(window.location.search).get('theme'));
  if (isThemeChoice(fromUrl)) return fromUrl;
  try {
    const saved = normalizeThemeChoice(localStorage.getItem('grade-theme'));
    if (isThemeChoice(saved)) return saved;
  } catch {
    // Ignore storage failures in strict privacy modes.
  }
  return 'sterile';
}

export function loadMarketMode() {
  try {
    const saved = localStorage.getItem('grade-market-mode');
    if (isMarketMode(saved)) return saved;
  } catch {
    // Ignore storage failures in strict privacy modes.
  }
  return 'a-share';
}

export function loadEffortFeatureEnabled() {
  try {
    return localStorage.getItem('effort-feature-enabled') === 'true';
  } catch {
    return false;
  }
}

export function loadEffortEndDate() {
  try {
    const saved = localStorage.getItem('effort-term-end');
    if (/^\d{4}-\d{2}-\d{2}$/.test(saved || '')) return saved;
  } catch {
    // Use a nine-week default when storage is unavailable.
  }
  return defaultTermEndDate();
}

export function createSettingsModule({ state, els, onThemeChanged, onEffortChanged, onOpen }) {
  let settingsPreviousFocus = null;
  let settingsPreviousOverflow = '';
  let changelogLoaded = false;

  function applyTheme(theme, writeUrl = true) {
    const nextChoice = isThemeChoice(theme) ? theme : 'system';
    const resolvedTheme = nextChoice === 'system'
      ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : nextChoice;
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.dataset.themeChoice = nextChoice;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolvedTheme === 'sterile' ? '#fafafa' : resolvedTheme === 'light' ? '#eceff1' : resolvedTheme === 'webtess' ? '#79c8f1' : '#050505');
    for (const option of els.themeOptions) option.checked = option.value === nextChoice;
    onThemeChanged?.();
    try {
      localStorage.setItem('grade-theme', nextChoice);
    } catch {
      // Ignore storage failures in strict privacy modes.
    }
    if (!writeUrl) return;
    const next = new URL(window.location.href);
    next.searchParams.set('theme', nextChoice);
    window.history.replaceState({}, '', next);
  }

  function applyMarketMode(mode) {
    const nextMode = isMarketMode(mode) ? mode : 'a-share';
    document.documentElement.dataset.marketMode = nextMode;
    for (const option of els.marketModeOptions) option.checked = option.value === nextMode;
    try {
      localStorage.setItem('grade-market-mode', nextMode);
    } catch {
      // Ignore storage failures in strict privacy modes.
    }
  }

  function applyEffortFeatureEnabled(enabled, save = true) {
    state.effortEnabled = enabled === true;
    if (els.effortFeatureToggle) els.effortFeatureToggle.checked = state.effortEnabled;
    if (els.effortCard) els.effortCard.hidden = !state.effortEnabled;
    if (!save) return;
    try {
      localStorage.setItem('effort-feature-enabled', String(state.effortEnabled));
    } catch {
      // The setting still works for the current page.
    }
  }

  function openSettings() {
    if (!els.settingsModal || !els.settingsModal.hidden) return;
    settingsPreviousFocus = document.activeElement;
    settingsPreviousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const shell = document.querySelector('.shell');
    const masthead = document.querySelector('.sterile-masthead');
    if (shell) shell.inert = true;
    if (masthead) masthead.inert = true;
    els.settingsModal.hidden = false;
    onOpen?.();
    els.settingsCloseButton?.focus();
  }

  function closeSettings() {
    if (!els.settingsModal || els.settingsModal.hidden) return;
    els.settingsModal.hidden = true;
    document.body.style.overflow = settingsPreviousOverflow;
    const shell = document.querySelector('.shell');
    const masthead = document.querySelector('.sterile-masthead');
    if (shell) shell.inert = false;
    if (masthead) masthead.inert = false;
    (settingsPreviousFocus?.isConnected ? settingsPreviousFocus : els.settingsButton)?.focus({ preventScroll: true });
  }

  function setupHumanTranslations() {
    for (const node of document.querySelectorAll('[data-human-text]')) {
      const originalText = node.textContent;
      const humanText = node.dataset.humanText;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'human-toggle';
      button.textContent = '翻译成：人话';
      button.addEventListener('click', () => {
        const showingHuman = node.dataset.showingHuman === 'true';
        node.textContent = showingHuman ? originalText : humanText;
        node.dataset.showingHuman = showingHuman ? 'false' : 'true';
        button.textContent = showingHuman ? '翻译成：人话' : '切回：官方话';
      });
      node.insertAdjacentElement('afterend', button);
    }
  }

  async function loadChangelog() {
    if (changelogLoaded || !els.changelogList) return;
    changelogLoaded = true;
    els.changelogList.replaceChildren(createChangelogMessage('正在读取 GitHub 历史…'));

    try {
      const response = await fetch(CHANGELOG_API, {
        headers: { Accept: 'application/vnd.github+json' }
      });
      if (!response.ok) throw new Error('GitHub request failed');
      const commits = await response.json();
      if (!Array.isArray(commits) || !commits.length) throw new Error('No commits returned');

      const fragment = document.createDocumentFragment();
      for (const item of commits) fragment.append(createChangelogItem(item));
      els.changelogList.replaceChildren(fragment);
      if (els.changelogBuild) {
        els.changelogBuild.firstChild.textContent = commits.length + ' commits · ' + String(commits[0].sha).slice(0, 7);
      }
    } catch {
      const message = createChangelogMessage('');
      const link = document.createElement('a');
      link.href = CHANGELOG_URL;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = '无法加载记录，在 GitHub 查看完整历史';
      message.append(link);
      els.changelogList.replaceChildren(message);
      changelogLoaded = false;
    }
  }

  function createChangelogItem(item) {
    const row = document.createElement('li');
    const dateValue = item.commit?.author?.date || item.commit?.committer?.date || '';
    const date = document.createElement('time');
    date.dateTime = dateValue;
    date.textContent = dateValue ? dateValue.slice(0, 10).replaceAll('-', '.') : 'Unknown';

    const content = document.createElement('div');
    const title = document.createElement('a');
    title.className = 'changelog-title';
    title.href = item.html_url || CHANGELOG_URL;
    title.target = '_blank';
    title.rel = 'noopener noreferrer';
    title.textContent = String(item.commit?.message || 'Untitled commit').split('\n')[0];

    const meta = document.createElement('p');
    meta.className = 'changelog-meta';
    const hash = document.createElement('code');
    hash.textContent = String(item.sha || '').slice(0, 7);
    meta.append(hash, document.createTextNode(' · ' + (item.commit?.author?.name || 'GitHub')));
    content.append(title, meta);
    row.append(date, content);
    return row;
  }

  function createChangelogMessage(text) {
    const row = document.createElement('li');
    row.className = 'changelog-loading';
    row.textContent = text;
    return row;
  }

  applyTheme(loadTheme(), false);
  applyMarketMode(loadMarketMode());
  applyEffortFeatureEnabled(loadEffortFeatureEnabled(), false);

  els.settingsButton?.addEventListener('click', openSettings);
  els.settingsCloseButton?.addEventListener('click', closeSettings);
  els.settingsModal?.addEventListener('click', (event) => {
    if (event.target === els.settingsModal) closeSettings();
  });
  for (const option of els.themeOptions) {
    option.addEventListener('change', () => {
      if (option.checked) applyTheme(option.value);
    });
  }
  for (const option of els.marketModeOptions) {
    option.addEventListener('change', () => {
      if (option.checked) applyMarketMode(option.value);
    });
  }
  els.effortFeatureToggle?.addEventListener('change', () => {
    applyEffortFeatureEnabled(els.effortFeatureToggle.checked);
    onEffortChanged?.();
  });
  els.effortEndDate?.addEventListener('change', () => {
    try {
      localStorage.setItem('effort-term-end', els.effortEndDate.value);
    } catch {
      // The selected date still works for the current page.
    }
    onEffortChanged?.();
  });
  els.changelogCard?.addEventListener('toggle', () => {
    if (els.changelogCard.open) loadChangelog();
  });
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (document.documentElement.dataset.themeChoice === 'system') applyTheme('system', false);
  });

  return {
    applyTheme,
    applyMarketMode,
    applyEffortFeatureEnabled,
    loadEffortEndDate,
    openSettings,
    closeSettings,
    setupHumanTranslations,
    loadChangelog
  };
}
