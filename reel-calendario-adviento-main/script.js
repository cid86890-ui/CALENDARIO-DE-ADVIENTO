'use strict';

/* Reglas de fecha independientes del reloj y la zona horaria del dispositivo. */
const AdventTime = Object.freeze({
  parts(date = new Date()) {
    return Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: CALENDAR_CONFIG.timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  },
  unlocked(date = new Date()) {
    const { year, month, day } = this.parts(date);
    if (year < CALENDAR_CONFIG.year || (year === CALENDAR_CONFIG.year && month < 12)) return 0;
    if (year > CALENDAR_CONFIG.year) return 0;
    return Math.min(24, day);
  },
  // Convierte medianoche de Santiago a UTC; Intl aplica su horario de verano real.
  midnight(year, month, day) {
    const wanted = Date.UTC(year, month - 1, day);
    let result = wanted;
    for (let attempt = 0; attempt < 4; attempt++) {
      const p = this.parts(new Date(result));
      const actual = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
      const correction = wanted - actual;
      result += correction;
      if (!correction) break;
    }
    return result;
  },
  next(date = new Date()) {
    const unlocked = this.unlocked(date);
    if (unlocked >= 24) return null;
    return this.midnight(CALENDAR_CONFIG.year, 12, unlocked + 1);
  }
});

(() => {
  const $ = selector => document.querySelector(selector);
  const localHost = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname) || location.protocol === 'file:';
  const dev = localHost && CALENDAR_CONFIG.development.enabled === true;
  const simulatedDay = Math.max(1, Math.min(24, Math.trunc(Number(CALENDAR_CONFIG.development.simulatedDay) || 1)));
  const storageKey = `miranda-advent-${CALENDAR_CONFIG.year}-${dev ? 'development' : 'real'}-v1`;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const grid = $('#calendar-grid');
  const giftDialog = $('#gift-dialog');
  const finalDialog = $('#final-dialog');
  let soundOn = false;
  let audioContext;
  let busy = false;
  let entered = false;
  let toastTimer;
  let returnFocus;
  let storageWarningShown = false;
  let opened = readProgress();
  let lastUnlocked = availableDay();

  function readProgress() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
      return new Set(Array.isArray(saved) ? saved.filter(day => Number.isInteger(day) && day >= 1 && day <= 24 && GIFTS[day]?.configured) : []);
    } catch { return new Set(); }
  }
  function saveProgress() {
    try { localStorage.setItem(storageKey, JSON.stringify([...opened])); }
    catch {
      if (!storageWarningShown) {
        toast('Este navegador no permite guardar recuerdos. Tu progreso durará mientras esta página siga abierta.');
        storageWarningShown = true;
      }
    }
  }
  function availableDay() { return dev ? simulatedDay : AdventTime.unlocked(); }
  function stateFor(day) {
    if (day > availableDay()) return 'locked';
    if (GIFTS[day]?.configured !== true) return 'preparing';
    return opened.has(day) ? 'opened' : 'available';
  }
  function icon(name, className = '') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `assets/illustrations/motifs.svg#${name}`);
    svg.append(use);
    return svg;
  }
  // Ornamentación independiente del contenido: no anticipa el regalo del día.
  const tileDesign = {
    1: ['cream', 'bow'], 2: ['blush', 'snowflake'], 3: ['red', 'star'],
    4: ['red', null], 5: ['red', 'candy'], 6: ['cream', null],
    7: ['blush', 'tree'], 8: ['cream', 'candy'], 9: ['red', 'bow'],
    10: ['pink', 'gingerbread'], 11: ['blush', 'bow'], 12: ['red', 'heart'],
    13: ['cream', 'star'], 14: ['pink', 'snowflake'], 15: ['pink', 'candy'],
    16: ['blush', 'gift'], 17: ['pink', 'gift'], 18: ['cream', 'bear'],
    19: ['blush', 'tree'], 20: ['red', 'star'], 21: ['cream', 'gingerbread'],
    22: ['red', 'snowflake'], 23: ['blush', 'heart'], 24: ['red', null]
  };

  function renderCalendar() {
    const fragment = document.createDocumentFragment();
    Object.keys(GIFTS).map(Number).sort((a,b) => a-b).forEach(day => {
      if (day < 1 || day > 24) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `compartment${day === 24? ' special' : ''}`;
      button.dataset.day = day;
      button.dataset.theme = tileDesign[day][0];
      button.setAttribute('aria-haspopup', 'dialog');
      const lid = document.createElement('span'); lid.className = 'lid'; lid.setAttribute('aria-hidden', 'true');
      const number = document.createElement('span'); number.className = 'tile-number'; number.textContent = day;
      lid.append(number);
      if (tileDesign[day][1]) lid.append(icon(tileDesign[day][1], 'tile-art'));
      if (day === 24) {
        ['ribbon-v', 'ribbon-h'].forEach(className => {
          const ribbon = document.createElement('span'); ribbon.className = className; lid.append(ribbon);
        });
        lid.append(icon('bow', 'ribbon-bow'));
        const note = document.createElement('span'); note.className = 'special-note'; note.textContent = 'La noche más bonita'; lid.append(note);
      }
      const status = document.createElement('span'); status.className = 'tile-status'; lid.append(status);
      const label = document.createElement('span'); label.className = 'tile-state-label'; lid.append(label);
      button.append(lid);
      button.addEventListener('click', () => openDay(day, button));
      fragment.append(button);
    });
    grid.replaceChildren(fragment);
    refreshStates();
  }
  function refreshStates() {
    const states = {
      locked: 'Sorpresa bloqueada', available: 'Sorpresa disponible. Abrir',
      opened: 'Sorpresa abierta. Volver a consultar', preparing: 'Sorpresa todavía en preparación'
    };
    grid.querySelectorAll('button').forEach(button => {
      const day = Number(button.dataset.day), state = stateFor(day);
      button.dataset.state = state;
      button.setAttribute('aria-label', `Día ${day} de diciembre. ${states[state]}`);
      // Se mantiene enfocable para que teclado y lectores reciban el mensaje romántico.
      button.setAttribute('aria-disabled', state === 'locked' ? 'true' : 'false');
      const status = button.querySelector('.tile-status'); status.replaceChildren();
      status.classList.toggle('open-heart', state === 'opened');
      status.append(icon(state === 'locked' ? 'lock' : state === 'opened' ? 'heart' : state === 'available' ? 'star' : 'bow'));
      button.querySelector('.tile-state-label').textContent = state === 'available' ? 'para ti' : '';
    });
    const total = [...opened].filter(day => GIFTS[day]?.configured).length;
    $('#progress-text').textContent = `${total} de 20 sorpresas abiertas`;
    $('#progress').setAttribute('aria-valuenow', total);
    $('#progress span').style.width = `${total / 12 * 100}%`;
    $('#final-button').hidden = total !== 24;
  }
  function toast(message) {
    clearTimeout(toastTimer);
    $('#toast').textContent = message; $('#toast').classList.add('visible');
    toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 4800);
  }
  function chime() {
    if (!soundOn) return;
    try {
      const AudioEngine = window.AudioContext || window.webkitAudioContext;
      if (!AudioEngine) return;
      audioContext ||= new AudioEngine();
      if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
      [880, 1108.73, 1318.51].forEach((frequency, index) => {
        const oscillator = audioContext.createOscillator(), gain = audioContext.createGain();
        const start = audioContext.currentTime + index * .11;
        oscillator.type = 'sine'; oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(.045, start + .015);
        gain.gain.exponentialRampToValueAtTime(.0001, start + .85);
        oscillator.connect(gain); gain.connect(audioContext.destination);
        oscillator.start(start); oscillator.stop(start + .9);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
      });
    } catch { /* El sonido es opcional; el regalo siempre se puede abrir. */ }
  }
  const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
  async function enterCalendar(animate = true) {
    if (entered || busy) return;
    busy = true;
    if (animate) {
      $('#door-frame').classList.add('entering'); chime();
      await wait(reducedMotion.matches ? 0 : 1200);
    }
    $('#welcome').hidden = true; $('#calendar-page').hidden = false;
    entered = true; busy = false;
    $('#calendar-heading').focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  async function openDay(day, button) {
    if (busy || giftDialog.open || finalDialog.open) return;
    const state = stateFor(day);
    if (state === 'locked') { toast('Todavía no. Esta sorpresa aún no está disponible.'); return; }
    busy = true; returnFocus = button;
    const gift = GIFTS[day];
    if (state !== 'opened') {
      button.classList.add('opening'); chime();
      await wait(reducedMotion.matches ? 0 : 700);
    }
    // Vuelve a comprobar las reglas al finalizar la animación.
    if (day > availableDay()) { button.classList.remove('opening'); busy = false; refreshStates(); return; }
    fillPostcard(day, gift);
    giftDialog.showModal();
    if (gift.configured === true) {
      opened.add(day); saveProgress();
    }
    refreshStates();
    button.classList.remove('opening'); busy = false;
    giftDialog.querySelector('.close-dialog').focus({ preventScroll: true });
    giftDialog.scrollTop = 0;
  }
  function fillPostcard(day, gift) {
    const configured = gift.configured === true;
    $('#gift-day').textContent = `DÍA ${String(day).padStart(2, '0')} · DICIEMBRE`;
    $('#gift-kicker').textContent = configured ? 'UNA PEQUEÑA SORPRESA PARA TI' : 'LA MAGIA SE TOMA SU TIEMPO';
    $('#gift-title').textContent = configured ? gift.title || 'Una sorpresa para ti' : 'Esta sorpresa todavía se está preparando';
    $('#gift-message').textContent = configured ? gift.message || '' : 'La estoy preparando con mucho cariño. Vuelve pronto para descubrirla.';
    const visual = $('#gift-visual');
    const fallback = () => visual.replaceChildren(icon(configured && gift.emoji === '🧸' ? 'bear' : 'gift'));
    fallback();
    if (configured && typeof gift.image === 'string' && gift.image.trim()) {
      const image = new Image(); image.alt = gift.title || 'Tu sorpresa de Navidad';
      // La imagen entra a la postal solamente cuando terminó de cargar.
      image.onload = () => { if (visual.dataset.day === String(day)) visual.replaceChildren(image); };
      image.onerror = () => { if (visual.dataset.day === String(day)) fallback(); };
      visual.dataset.day = day;
      image.src = gift.image;
    } else visual.dataset.day = day;
    const link = $('#gift-link'); link.hidden = true; link.removeAttribute('href');
    if (configured && gift.link) {
      try {
        const url = new URL(gift.link, location.href);
        if (['https:', 'http:'].includes(url.protocol)) { link.href = url.href; link.hidden = false; }
      } catch { /* Un enlace mal configurado no interrumpe la postal. */ }
    }
  }
  function showFinal() {
    if (giftDialog.open || finalDialog.open) return;
    const message = CALENDAR_CONFIG.finalMessage;
    $('#final-title').textContent = message.title;
    $('#final-message').textContent = message.message;
    $('#final-signature').textContent = message.signature;
    finalDialog.showModal(); finalDialog.querySelector('.close-dialog').focus({ preventScroll: true }); finalDialog.scrollTop = 0; chime();
  }
  function updateClock() {
    const available = availableDay();
    if (available !== lastUnlocked) { lastUnlocked = available; refreshStates(); }
    const next = dev ? (simulatedDay < 24 ? AdventTime.midnight(CALENDAR_CONFIG.year, 12, simulatedDay + 1) : null) : AdventTime.next();
    if (next === null) {
      $('#countdown-label').textContent = 'Todas las ventanitas están disponibles';
      $('#countdown').textContent = 'Feliz Navidad'; return;
    }
    const now = dev ? AdventTime.midnight(CALENDAR_CONFIG.year, 12, simulatedDay) : Date.now();
    const seconds = Math.max(0, Math.ceil((next - now) / 1000));
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor(seconds % 86400 / 3600);
    const minutes = Math.floor(seconds % 3600 / 60);
    $('#countdown-label').textContent = available === 0 ? 'Nuestra primera sorpresa llega en' : 'La próxima sorpresa llega en';
    $('#countdown').textContent = `${days ? `${days}d · ` : ''}${String(hours).padStart(2,'0')}h · ${String(minutes).padStart(2,'0')}m · ${String(seconds % 60).padStart(2,'0')}s`;
  }

  $('#enter-button').addEventListener('click', () => enterCalendar());
  $('#door').addEventListener('click', () => enterCalendar());
  $('.skip-link').addEventListener('click', event => { event.preventDefault(); enterCalendar(false); });
  $('#home-link').addEventListener('click', event => {
    event.preventDefault(); if (busy) return;
    $('#welcome').hidden = false; $('#calendar-page').hidden = true;
    $('#door-frame').classList.remove('entering'); entered = false;
    $('#enter-button').focus({ preventScroll: true }); window.scrollTo({ top: 0, behavior: 'instant' });
  });
  $('#sound-toggle').addEventListener('click', () => {
    soundOn = !soundOn;
    $('#sound-toggle').setAttribute('aria-pressed', String(soundOn));
    $('#sound-toggle span').textContent = `Sonido ${soundOn ? 'activado' : 'apagado'}`;
    if (soundOn) chime();
  });
  for (const dialog of [giftDialog, finalDialog]) {
    dialog.querySelector('.close-dialog').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
      const bounds = dialog.getBoundingClientRect();
      if (event.target === dialog && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)) dialog.close();
    });
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const focusable = [...dialog.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter(element => !element.disabled && element.getClientRects().length > 0);
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    dialog.addEventListener('close', () => {
      document.body.style.overflow = '';
      if (returnFocus?.isConnected && !$('#calendar-page').hidden) returnFocus.focus({ preventScroll: true });
      if (dialog === giftDialog && opened.size === 12) {
        let shown = false;
        try { shown = localStorage.getItem(`${storageKey}-final`) === 'true'; } catch { /* memoria local opcional */ }
        if (!shown) {
          try { localStorage.setItem(`${storageKey}-final`, 'true'); } catch { /* la carta sigue disponible */ }
          showFinal();
        }
      }
    });
    const observer = new MutationObserver(() => { document.body.style.overflow = giftDialog.open || finalDialog.open ? 'hidden' : ''; });
    observer.observe(dialog, { attributes: true, attributeFilter: ['open'] });
  }
  $('#close-gift').addEventListener('click', () => giftDialog.close());
  $('#close-final').addEventListener('click', () => finalDialog.close());
  $('#final-button').addEventListener('click', () => { returnFocus = $('#final-button'); showFinal(); });
  window.addEventListener('storage', event => { if (event.key === storageKey || event.key === null) { opened = readProgress(); refreshStates(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) updateClock(); });

  if (!reducedMotion.matches) {
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < 22; i++) {
      const flake = document.createElement('i');
      flake.style.cssText = `left:${i * 4.7}%;--size:${2 + i % 3}px;--duration:${15 + i % 11}s;--delay:-${i * 1.7}s`;
      fragment.append(flake);
    }
    $('#snow').append(fragment);
  }
  renderCalendar(); updateClock(); setInterval(updateClock, 1000);
})();
