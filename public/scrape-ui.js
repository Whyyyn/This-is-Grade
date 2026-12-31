// Keep scrape + history in one operation: both use the same session cookie.
// A second submission must not change that cookie while history is saving.
export function createScrapeController({
  scrape, updateGrades, updateHistory, saveCredential,
  onStart, onSuccess, onNotice, onError, onBusy,
  timeoutMs = 90_000
}) {
  let busy = false;
  let revision = 0;
  return {
    async submit(inputs) {
      if (busy) return;
      busy = true;
      const attempt = ++revision;
      let timer;
      const controller = new AbortController();
      onBusy(true);
      onStart();
      try {
        const result = await Promise.race([
          scrape(inputs, controller.signal),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error('查询超时，请稍后重试。'));
              controller.abort();
            }, timeoutMs);
          })
        ]);
        clearTimeout(timer);
        updateGrades(result.grades, result.sheetKeyPrefix, result);
        onSuccess(result, inputs);
        // A browser password prompt must never hold the grade/history flow open.
        void Promise.resolve().then(() => saveCredential(inputs.email, inputs.password)).then((result) => {
          if (attempt === revision && ['timeout', 'failed'].includes(result)) onNotice(result);
        }).catch(() => { if (attempt === revision) onNotice('failed'); });
        await updateHistory(inputs, result);
      } catch (error) {
        onError(error);
      } finally {
        clearTimeout(timer);
        busy = false;
        onBusy(false);
      }
    }
  };
}

function bytesToBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// Production scrape + account-switch orchestration shared by app.js and integration tests.
export function createDashboardScrapeController({
  state,
  dashboardView,
  historyModule,
  recentActivity,
  els,
  setStatus,
  fetchImpl = (...args) => fetch(...args),
  saveCredential,
  timeoutMs
}) {
  return createScrapeController({
    timeoutMs,
    async scrape(inputs, signal) {
      const response = await fetchImpl('/api/scrape', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...inputs, includeRecentActivity: true }),
        signal
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '抓取失败');
      const normalizedEmail = String(inputs.email || '').trim().toLowerCase();
      let sheetKeyPrefix = '';
      if (crypto?.subtle) {
        const account = new TextEncoder().encode(normalizedEmail);
        sheetKeyPrefix = 'counted-sheet:' + bytesToBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', account))) + ':';
      }
      return {
        sheetKeyPrefix,
        grades: Array.isArray(data) ? data : data.grades,
        recentActivity: Array.isArray(data) ? null : data.recentActivity,
        historyDisabled: Boolean(response.headers.get('X-History-Disabled')),
        accountId: response.headers.get('X-History-Account') || '',
        accountEmail: normalizedEmail
      };
    },
    updateGrades(grades, sheetKeyPrefix, result) {
      const nextEmail = result?.accountEmail || '';
      const nextAccountId = result?.accountId || '';
      const switchedAccount = (state.activeAccountEmail && nextEmail && state.activeAccountEmail !== nextEmail)
        || (state.activeAccountId && nextAccountId && state.activeAccountId !== nextAccountId);
      const hadSnapshotsBeforeLogin = !state.activeAccountId && state.historySnapshots.length > 0;
      if (switchedAccount || hadSnapshotsBeforeLogin || state.historyIsDemo) {
        historyModule.clearAccountHistory({
          statusText: result?.historyDisabled ? '历史功能需要配置 SESSION_SECRET' : '正在读取历史…',
          chartMessage: '正在读取当前账号的历史记录…'
        });
      }
      state.activeAccountEmail = nextEmail;
      state.activeAccountId = nextAccountId;
      state.effortIsDemo = false;
      state.effortDemoBackup = null;
      dashboardView.updateEffortDemoControls();
      dashboardView.updateGrades(grades, { sheetKeyPrefix });
    },
    async updateHistory({ email, password }, { historyDisabled, accountId }) {
      if (historyDisabled) historyModule.setHistoryStatus('历史功能需要配置 SESSION_SECRET', 'bad');
      else await historyModule.handleEncryptedHistory(email, password, accountId);
    },
    saveCredential,
    onStart() {
      if (els.credentialNotice) els.credentialNotice.hidden = true;
      setStatus('抓取中');
    },
    onSuccess(result, inputs) {
      setStatus('抓取完成', 'ok');
      recentActivity?.update(result.recentActivity, inputs.email.trim().toLowerCase());
    },
    onNotice(result) {
      if (!els.credentialNotice || !els.credentialNoticeMessage) return;
      els.credentialNoticeMessage.textContent = result === 'timeout'
        ? '成绩已更新。浏览器保存密码尚未完成，不影响继续查看成绩。'
        : '成绩已更新。浏览器未能保存密码，下次登录时可能需要重新输入。';
      els.credentialNotice.hidden = false;
    },
    onError: (error) => setStatus(error.message || '抓取失败', 'bad'),
    onBusy(busy) {
      els.form?.setAttribute('aria-busy', String(busy));
      const submit = els.form?.querySelector('button[type="submit"]');
      if (submit) submit.disabled = busy;
      if (els.refreshButton) els.refreshButton.disabled = busy;
      if (els.historyDeleteButton) els.historyDeleteButton.disabled = busy;
    }
  });
}
