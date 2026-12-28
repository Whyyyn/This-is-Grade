export function isPerfectNewGrade(change) {
  return change?.type === 'new-assignment' && change.newItem?.scorePercent === 100;
}

export function allNewGradesPerfect(changes) {
  return changes.length > 0 && changes.every(isPerfectNewGrade);
}

export function createPerfectGradeBadge() {
  const badge = new Image(288, 155);
  badge.className = 'perfect-grade-badge';
  badge.alt = '';
  badge.draggable = false;
  badge.decoding = 'async';
  badge.src = new URL('./assets/perfect-grade-small.webp', import.meta.url).href;
  return badge;
}

export function createGradeCelebration(list) {
  let prepared;
  let overlay;
  let dismissTimer;

  function dismiss() {
    prepared = null;
    clearTimeout(dismissTimer);
    overlay?.remove();
    overlay = null;
    list.classList.remove('celebrating-all');
  }

  function prepare(changes) {
    dismiss();
    if (!allNewGradesPerfect(changes)) return;

    const artwork = new Image(1280, 687);
    artwork.alt = '100% — congrats!';
    artwork.draggable = false;
    artwork.decoding = 'async';
    artwork.src = new URL('./assets/perfect-grade-congrats.webp', import.meta.url).href;
    prepared = artwork.decode().then(() => artwork, () => null);
  }

  // Returning to individual rows should restore their badges, even mid-animation.
  list.addEventListener('toggle', (event) => {
    if (!event.target.open && list.classList.contains('celebrating-all')) dismiss();
  }, true);

  async function revealAll() {
    if (!prepared) return;
    list.classList.add('celebrating-all');
    const pending = prepared;
    const artwork = await pending;
    // The dialog may have closed or been replaced while decoding.
    if (pending !== prepared) return;
    prepared = null;
    if (!artwork) return dismiss();

    overlay = document.createElement('div');
    overlay.className = 'grade-celebration';

    const message = document.createElement('div');
    message.className = 'grade-celebration-message';
    message.setAttribute('role', 'status');
    message.setAttribute('aria-live', 'polite');
    message.setAttribute('aria-atomic', 'true');
    message.append(artwork);

    // Reduced-motion users still see the message, without flying confetti.
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      const colors = ['#f9c74f', '#43d9ad', '#78a9ff', '#ff8faa', '#ba9aff', '#ffffff'];
      const confetti = document.createElement('div');
      confetti.className = 'grade-celebration-confetti';
      confetti.setAttribute('aria-hidden', 'true');
      for (let index = 0; index < 36; index++) {
        const piece = document.createElement('i');
        const direction = index % 2 === 0 ? 1 : -1;
        const drift = direction * (12 + Math.random() * 48);
        piece.className = 'grade-confetti-piece';
        piece.style.cssText = `
          left: ${direction === 1 ? 12 : 88}%;
          --confetti-color: ${colors[index % colors.length]};
          --confetti-drift-mid: ${drift * 0.7}vw;
          --confetti-drift-end: ${drift}vw;
          --confetti-lift: ${-38 - Math.random() * 40}vh;
          --confetti-fall: ${42 + Math.random() * 24}vh;
          --confetti-spin: ${direction * (360 + Math.random() * 720)}deg;
          --confetti-delay: ${Math.random() * 180}ms;
          --confetti-duration: ${2900 + Math.random() * 700}ms;
          width: ${5 + Math.random() * 5}px;
          height: ${6 + Math.random() * 9}px;
          border-radius: ${index % 3 === 0 ? '50%' : '2px'};
        `;
        confetti.append(piece);
      }
      overlay.append(confetti);
    }

    overlay.append(message);
    document.body.append(overlay);
    dismissTimer = setTimeout(() => {
      overlay.remove();
      overlay = null;
    }, 4200);
  }

  return { prepare, revealAll, dismiss };
}
