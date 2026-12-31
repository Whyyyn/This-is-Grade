import { createRealtimeController, registerPushWorker } from './realtime-ui.js';

const PUSH_DEVICE_ID_KEY = 'grade-push-device-id';

function base64UrlToBytes(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const binary = atob((value + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function defaultStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function defaultServiceWorker() {
  try { return globalThis.navigator?.serviceWorker ?? null; } catch { return null; }
}

function defaultNotificationApi() {
  try { return globalThis.Notification ?? null; } catch { return null; }
}

function defaultIsSecureContext() {
  try { return Boolean(globalThis.isSecureContext); } catch { return false; }
}

export function createNotificationsModule({
  els,
  getCredentials,
  closeSettings,
  focusLogin,
  fetchImpl = (...args) => fetch(...args),
  storage,
  serviceWorker,
  notificationApi,
  isSecureContext
}) {
  const getStorage = () => (storage === undefined ? defaultStorage() : storage);
  const getServiceWorker = () => (serviceWorker === undefined ? defaultServiceWorker() : serviceWorker);
  const getNotificationApi = () => (notificationApi === undefined ? defaultNotificationApi() : notificationApi);
  const getSecureContext = () => (isSecureContext === undefined ? defaultIsSecureContext() : Boolean(isSecureContext));

  let pushRegistrationPromise = null;
  let realtimePublicKey = '';
  let realtimeController = null;
  let pendingInitialStatus = null;
  let pushDeviceIdMemory = '';
  let featureEnabled = false;
  let statusKnown = false;
  let lastStatusError = '';
  let cleanupRequired = false;
  let cleanupBusy = false;
  let cleanupDone = false;
  let cleanupDoneMessage = '';

  function pushSupported() {
    const sw = getServiceWorker();
    const notify = getNotificationApi();
    return Boolean(getSecureContext() && sw && typeof globalThis.window === 'object' && 'PushManager' in globalThis.window && notify);
  }

  function setRealtimeStatus(message, tone = '') {
    if (!els.realtimeStatus) return;
    els.realtimeStatus.textContent = message;
    if (els.realtimeStatus.dataset) els.realtimeStatus.dataset.tone = tone;
  }

  function setCleanupStatus(message, tone = '') {
    if (!els.realtimeCleanupStatus) return;
    els.realtimeCleanupStatus.textContent = message;
    if (els.realtimeCleanupStatus.dataset) els.realtimeCleanupStatus.dataset.tone = tone;
  }

  function getPushDeviceId(create = false) {
    if (pushDeviceIdMemory) return pushDeviceIdMemory;
    try {
      const store = getStorage();
      const saved = store?.getItem(PUSH_DEVICE_ID_KEY);
      if (saved) {
        pushDeviceIdMemory = saved;
        return saved;
      }
      if (!create) return '';
      const created = crypto.randomUUID();
      store?.setItem(PUSH_DEVICE_ID_KEY, created);
      pushDeviceIdMemory = created;
      return created;
    } catch {
      if (create) pushDeviceIdMemory = crypto.randomUUID();
      return pushDeviceIdMemory;
    }
  }

  async function hasLocalPushSubscription() {
    try {
      const sw = getServiceWorker();
      if (!sw?.getRegistration) return false;
      const registration = await sw.getRegistration('/sw.js');
      const subscription = registration?.pushManager ? await registration.pushManager.getSubscription() : null;
      return Boolean(subscription);
    } catch {
      return false;
    }
  }

  function getPushRegistration() {
    if (!pushRegistrationPromise) {
      pushRegistrationPromise = registerPushWorker(getServiceWorker()).catch((error) => {
        pushRegistrationPromise = null;
        throw error;
      });
    }
    return pushRegistrationPromise;
  }

  async function realtimeRequest(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.method === 'POST' ? 90000 : 15000);
    try {
      const response = await fetchImpl(url, { credentials: 'same-origin', ...options, signal: controller.signal });
      let result;
      try { result = await response.json(); } catch { throw new Error('通知服务返回了无效响应，请重新检查。'); }
      if (!response.ok) throw new Error(result.error || '通知服务暂时不可用，请重试。');
      return result;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('通知服务响应超时，请检查网络后重试。');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchRealtimeStatus() {
    const deviceId = getPushDeviceId(false);
    const query = deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : '';
    const result = await realtimeRequest(`/api/realtime${query}`);
    realtimePublicKey = result.publicKey || '';
    return result;
  }

  async function savePushSubscription(subscription) {
    return realtimeRequest('/api/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: getPushDeviceId(true),
        subscription: subscription.toJSON(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      })
    });
  }

  async function enableRealtimeBeta(inputs, progress) {
    let subscription = null;
    let attemptedSubscription = false;
    try {
      if (!pushSupported()) throw new Error('此浏览器不支持后台成绩通知。');
      if (!realtimePublicKey) throw new Error('服务器尚未配置推送密钥，请重新检查。');
      const notify = getNotificationApi();
      progress('正在启用：请允许浏览器发送成绩更新通知…');
      // Request permission in the user's click gesture, before any asynchronous network work.
      const permission = notify.permission === 'granted'
        ? 'granted'
        : await notify.requestPermission();
      if (permission !== 'granted') throw new Error('未获得通知权限。请在浏览器设置中允许通知后重新检查。');

      progress('正在启用：建立浏览器通知订阅…');
      const registration = await getPushRegistration();
      subscription = await registration.pushManager.getSubscription();
      attemptedSubscription = true;
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: base64UrlToBytes(realtimePublicKey)
        });
      }
      await savePushSubscription(subscription);
      progress(inputs.enrolled ? '正在恢复：验证 WebTESS 邮箱和密码…' : '正在启用：验证邀请码和 WebTESS 邮箱、密码…');
      const result = await realtimeRequest('/api/realtime', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: getPushDeviceId(true),
          inviteCode: inputs.inviteCode,
          email: inputs.email,
          password: inputs.password,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
        })
      });
      if (els.realtimeInviteCode) els.realtimeInviteCode.value = '';
      return result;
    } catch (error) {
      if (attemptedSubscription) {
        progress('启用未完成，正在撤销通知订阅…');
        try {
          await removeRealtimePushSubscription({ preserveEnrollment: inputs.enrolled });
        } catch {
          // Always try the local rollback, even when server cleanup is temporarily unavailable.
          if (subscription) await subscription.unsubscribe().catch(() => {});
          error.cleanupRequired = true;
          error.message += ' 部分设置未能清理，请点击“清理未完成的设置”重试。';
        }
      }
      throw error;
    }
  }

  async function removeRealtimePushSubscription({ preserveEnrollment = false } = {}) {
    const deviceId = getPushDeviceId(false);
    let serverDeleted = false;
    if (deviceId) {
      await realtimeRequest('/api/realtime', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, preserveEnrollment })
      });
      serverDeleted = true;
    }
    let localRemoved = false;
    try {
      // Cleanup remains available if notification permission was revoked. Do not register a new worker here.
      const sw = getServiceWorker();
      const registration = sw?.getRegistration ? await sw.getRegistration('/sw.js') : null;
      const subscription = registration?.pushManager ? await registration.pushManager.getSubscription() : null;
      if (subscription) {
        const removed = await subscription.unsubscribe();
        if (!removed && await registration.pushManager.getSubscription()) throw new Error('浏览器订阅尚未移除');
        localRemoved = true;
      }
    } catch {
      const error = new Error(serverDeleted
        ? '后台通知已停止，但浏览器订阅未能清理，请重试清理。'
        : '浏览器订阅未能清理，请重试清理。');
      error.serverRemoved = serverDeleted && !preserveEnrollment;
      error.cleanupRequired = true;
      throw error;
    }
    if (!preserveEnrollment) {
      try { getStorage()?.removeItem(PUSH_DEVICE_ID_KEY); } catch {}
      pushDeviceIdMemory = '';
      if (els.realtimeInviteCode) els.realtimeInviteCode.value = '';
    }
    return { serverDeleted, localRemoved };
  }

  function ensureRealtimeController() {
    if (realtimeController || !els.realtimeFeatureToggle) return;
    realtimeController = createRealtimeController({
      getInputs: () => {
        const creds = getCredentials?.() || {};
        const notify = getNotificationApi();
        return {
          supported: pushSupported(),
          permission: notify ? notify.permission : 'unsupported',
          email: creds.email || '',
          password: creds.password || '',
          inviteCode: els.realtimeInviteCode?.value || ''
        };
      },
      hasSavedDevice: () => Boolean(getPushDeviceId(false)),
      readStatus: async () => {
        if (pendingInitialStatus) {
          const cached = pendingInitialStatus;
          pendingInitialStatus = null;
          return cached;
        }
        return fetchRealtimeStatus();
      },
      enable: enableRealtimeBeta,
      disable: () => removeRealtimePushSubscription(),
      render: (view) => {
        els.realtimeFeatureToggle.checked = view.enabled;
        els.realtimeFeatureToggle.disabled = view.toggleDisabled;
        els.realtimeFeatureToggle.setAttribute('aria-busy', String(Boolean(view.busy)));
        if (els.realtimeControls) {
          els.realtimeControls.hidden = false;
          els.realtimeControls.setAttribute('aria-busy', String(Boolean(view.busy)));
        }
        if (els.realtimeInviteCode) {
          els.realtimeInviteCode.disabled = Boolean(view.busy) || view.enrolled;
          els.realtimeInviteCode.placeholder = view.enrolled ? '此设备已获得 Beta 资格，无需再次填写' : '输入 Beta 邀请码';
        }
        setRealtimeStatus(view.message, view.tone);
        if (els.realtimeRequirements) {
          const showRequirements = !view.enabled && !view.busy && view.requirements.length > 0;
          els.realtimeRequirements.hidden = !showRequirements;
          els.realtimeRequirements.replaceChildren(...view.requirements.map((message) => {
            const item = document.createElement('li');
            item.textContent = message;
            return item;
          }));
        }
        if (els.realtimeRetryButton) els.realtimeRetryButton.disabled = Boolean(view.busy) || view.loading;
        if (els.realtimeDisableButton) {
          els.realtimeDisableButton.hidden = !(view.enrolled || view.cleanupRequired || getPushDeviceId(false));
          els.realtimeDisableButton.disabled = !view.canCleanup;
          els.realtimeDisableButton.textContent = view.cleanupRequired ? '清理未完成的设置' : '关闭并删除资料';
        }
        if (els.realtimeLoginButton) els.realtimeLoginButton.disabled = Boolean(view.busy);
      }
    });
  }

  async function refreshCleanupSection({ keepDoneMessage = false, statusError = '' } = {}) {
    if (!els.realtimeCleanupSection) return false;
    const hasDeviceId = Boolean(getPushDeviceId(false));
    const hasState = hasDeviceId || await hasLocalPushSubscription() || cleanupRequired;
    const showStatusError = !statusKnown && Boolean(statusError);

    if (!hasState && !showStatusError && !(keepDoneMessage && cleanupDone)) {
      cleanupDone = false;
      cleanupDoneMessage = '';
      els.realtimeCleanupSection.hidden = true;
      return false;
    }

    els.realtimeCleanupSection.hidden = false;
    if (els.realtimeCleanupNote) {
      els.realtimeCleanupNote.textContent = !statusKnown
        ? '暂时无法确认即时成绩通知服务状态，请重试检查；如果此浏览器保留了通知设置，仍可先行清理。'
        : hasDeviceId
          ? '即时成绩通知 Beta 目前已暂停。检测到此浏览器曾保留通知设置，你可以随时删除服务器端的加密登录资料并取消本地推送订阅。'
          : '即时成绩通知 Beta 目前已暂停。检测到此浏览器仍有本地推送订阅，但缺少设备标识，无法确认是否已删除服务器端资料；点击按钮将仅取消本地推送订阅。';
    }
    if (els.realtimeCleanupRetryButton) {
      els.realtimeCleanupRetryButton.hidden = statusKnown;
      els.realtimeCleanupRetryButton.disabled = cleanupBusy;
    }
    if (els.realtimeCleanupButton) {
      els.realtimeCleanupButton.hidden = !hasState;
      els.realtimeCleanupButton.disabled = cleanupBusy;
      els.realtimeCleanupButton.textContent = cleanupRequired ? '清理未完成的设置' : (hasDeviceId ? '关闭并删除资料' : '取消本地推送订阅');
    }
    if (showStatusError) {
      setCleanupStatus(statusError, 'bad');
    } else if (cleanupDone && cleanupDoneMessage) {
      setCleanupStatus(cleanupDoneMessage, 'ok');
    } else if (!cleanupRequired) {
      setCleanupStatus('', '');
    }
    return true;
  }

  async function runPausedCleanup() {
    if (cleanupBusy) return;
    cleanupBusy = true;
    if (els.realtimeCleanupButton) els.realtimeCleanupButton.disabled = true;
    if (els.realtimeCleanupRetryButton) els.realtimeCleanupRetryButton.disabled = true;
    const hadDeviceId = Boolean(getPushDeviceId(false));
    setCleanupStatus(hadDeviceId ? '正在关闭并删除后台登录资料…' : '正在取消本地推送订阅…', '');
    try {
      const outcome = await removeRealtimePushSubscription();
      cleanupRequired = false;
      cleanupDone = true;
      if (outcome.serverDeleted) {
        cleanupDoneMessage = '即时通知已关闭，服务器端登录资料已删除。';
        setCleanupStatus(cleanupDoneMessage, 'ok');
      } else {
        cleanupDoneMessage = outcome.localRemoved
          ? '已取消此浏览器的本地推送订阅。但未找到设备标识，无法确认或删除服务器端资料。'
          : '未找到设备标识或本地推送订阅，无法确认或删除服务器端资料。';
        setCleanupStatus(cleanupDoneMessage, 'bad');
      }
      if (els.realtimeCleanupButton) els.realtimeCleanupButton.hidden = true;
    } catch (error) {
      cleanupRequired = true;
      cleanupDone = false;
      cleanupDoneMessage = '';
      setCleanupStatus(error.message || '关闭即时通知失败，请重试。', 'bad');
    } finally {
      cleanupBusy = false;
      if (els.realtimeCleanupRetryButton && !els.realtimeCleanupRetryButton.hidden) {
        els.realtimeCleanupRetryButton.disabled = false;
      }
      if (els.realtimeCleanupButton && !els.realtimeCleanupButton.hidden) {
        els.realtimeCleanupButton.disabled = false;
        els.realtimeCleanupButton.textContent = cleanupRequired ? '清理未完成的设置' : (Boolean(getPushDeviceId(false)) ? '关闭并删除资料' : '取消本地推送订阅');
      }
    }
  }

  async function load() {
    let status = null;
    try {
      status = await fetchRealtimeStatus();
      statusKnown = true;
      lastStatusError = '';
    } catch (error) {
      status = null;
      statusKnown = false;
      lastStatusError = error?.message || '无法读取通知服务状态，请重新检查。';
    }

    if (status?.featureEnabled === true) {
      featureEnabled = true;
      cleanupDone = false;
      cleanupDoneMessage = '';
      if (els.realtimeSettingsSection) els.realtimeSettingsSection.hidden = false;
      if (els.realtimeCleanupSection) els.realtimeCleanupSection.hidden = true;
      ensureRealtimeController();
      pendingInitialStatus = status;
      await realtimeController?.load();
      return status;
    }

    featureEnabled = false;
    pendingInitialStatus = null;
    if (els.realtimeSettingsSection) els.realtimeSettingsSection.hidden = true;
    await refreshCleanupSection({ statusError: lastStatusError });
    return status;
  }

  function updatePrerequisites() {
    if (featureEnabled) {
      realtimeController?.updatePrerequisites();
    } else {
      void refreshCleanupSection({ keepDoneMessage: false, statusError: lastStatusError });
    }
  }

  function getActiveDeviceId() {
    return featureEnabled && els.realtimeFeatureToggle?.checked ? getPushDeviceId(false) : '';
  }

  els.realtimeFeatureToggle?.addEventListener('change', () => {
    realtimeController?.setEnabled(els.realtimeFeatureToggle.checked);
  });
  els.realtimeInviteCode?.addEventListener('input', () => realtimeController?.updatePrerequisites());
  els.realtimeInviteCode?.addEventListener('change', () => realtimeController?.updatePrerequisites());
  els.realtimeRetryButton?.addEventListener('click', () => { void load(); });
  els.realtimeDisableButton?.addEventListener('click', () => realtimeController?.setEnabled(false));
  els.realtimeCleanupRetryButton?.addEventListener('click', () => { void load(); });
  els.realtimeCleanupButton?.addEventListener('click', () => { void runPausedCleanup(); });
  els.realtimeLoginButton?.addEventListener('click', () => {
    closeSettings?.();
    focusLogin?.();
  });

  return {
    load,
    updatePrerequisites,
    getActiveDeviceId,
    removeRealtimePushSubscription
  };
}
