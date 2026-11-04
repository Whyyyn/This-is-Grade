// This is WebTESS's own activity feed, independent of encrypted grade history.
export function createRecentActivityController({ dialog, button, closeButton, list, status }) {
  let lastAccount = '';
  let previousFocus = null;
  let previousOverflow = '';

  function open() {
    if (button.disabled || dialog.open) return;
    previousFocus = document.activeElement;
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    closeButton.focus();
  }

  button.addEventListener('click', open);
  closeButton.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    // Native dialog backdrop clicks target the dialog itself, outside its bounds.
    const rect = dialog.getBoundingClientRect();
    if (event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right
      || event.clientY < rect.top || event.clientY > rect.bottom)) dialog.close();
  });
  dialog.addEventListener('close', () => {
    document.body.style.overflow = previousOverflow;
    (previousFocus?.isConnected && !previousFocus.disabled ? previousFocus : button).focus({ preventScroll: true });
  });

  return {
    update(activity, account) {
      const items = Array.isArray(activity?.items) ? activity.items : [];
      list.replaceChildren();
      button.disabled = false;
      button.title = '查看 WebTESS 最近动态';
      status.textContent = activity?.available
        ? (items.length ? `共 ${items.length} 条动态` : 'WebTESS 暂无最近动态。')
        : '暂时无法读取 WebTESS 最近动态，请刷新成绩后重试。';
      for (const activity of items) {
        const item = document.createElement('li');
        item.className = 'recent-activity-item';
        const subject = document.createElement('h3');
        subject.textContent = activity.subject;
        const type = document.createElement('p');
        type.className = 'recent-activity-type';
        type.textContent = activity.type;
        const date = document.createElement('time');
        date.dateTime = activity.date;
        date.textContent = activity.date;
        item.append(subject, type, date);
        list.append(item);
      }
      // Show the report after connecting an account; refreshes only update its contents.
      const firstConnection = account !== lastAccount;
      lastAccount = account;
      if (firstConnection && activity?.available && items.length) open();
    }
  };
}
