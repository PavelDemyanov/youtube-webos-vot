import './vot.css';
import closeSign from './close.png';
import { installTranslationButton, TRANSLATION_STATE_EVENT } from './controls-button';
import { configRead, configWrite } from '../config';
import {
  startTranslation,
  stopTranslation,
  stopTranslationManually,
  isTranslationActive,
  isTranslationInProgress,
  setVolumeTranslation,
  setOriginalVolumeReduction,
  setStatusCallback,
  setManuallyStopped
} from './translation';
import { getPlayerManager } from './player';
import { showTranslationProgress } from './progress-badge';
import {
  isAuthServerConfigured,
  startDeviceAuth,
  waitForDeviceToken,
  qrImageUrl
} from './auth';
import type { VotTranslationStatus } from './types';
import { SOURCE_LANGS, TARGET_LANGS } from './langs';
import { SUBTITLE_MODES, onSubtitlesStatus, subtitlesStatus } from './subtitles';

const KEY_LEFT = 37;
const KEY_UP = 38;
const KEY_RIGHT = 39;
const KEY_DOWN = 40;
const KEY_ENTER = 13;
const BACK_KEYS = [27, 461, 8];


const LANG_NAMES_RU: Record<string, string> = {
  auto: 'Авто',
  ru: 'Русский',
  en: 'Английский',
  zh: 'Китайский',
  ko: 'Корейский',
  ar: 'Арабский',
  fr: 'Французский',
  it: 'Итальянский',
  es: 'Испанский',
  de: 'Немецкий',
  ja: 'Японский',
  kk: 'Казахский'
};

type MenuRow = {
  label: string;
  value: () => string;
  change?: (step: number) => void;
  activate?: () => void;
};

let root: HTMLDivElement | null = null;
let bar: HTMLDivElement | null = null;
let mainBtn: HTMLButtonElement | null = null;
let mainLabel: HTMLSpanElement | null = null;
let voiceBtn: HTMLButtonElement | null = null;
let menuBtn: HTMLButtonElement | null = null;
let ccBtn: HTMLButtonElement | null = null;
let closeBtn: HTMLButtonElement | null = null;
let menu: HTMLDivElement | null = null;
let menuRows: { row: MenuRow; el: HTMLDivElement; valueEl: HTMLSpanElement }[] = [];

let visible = false;
let focused = false;
let menuOpen = false;
let menuIndex = 0;
let focusBeforeOpen: HTMLElement | null = null;
let lastStatus: VotTranslationStatus = 'idle';
let lastMessage = '';
let toggleEpoch = 0;
let startPending = false;
let enterPressed = false;
let enterTarget: HTMLElement | null = null;
let dispatchingEnterClick = false;
let lastEnterOn: HTMLElement | null = null;
let lastEnterAt = 0;
// The element of the panel that the Magic Remote cursor was last over. While it
// is set, OK, arrows and the wheel belong to the panel, not to YouTube behind it.
let pointerOver: HTMLElement | null = null;
let lastWheelAt = 0;

const DUPLICATE_CLICK_MS = 400;
const WHEEL_STEP_MS = 80;

// One remote OK press can produce repeated keydowns and a native click; with the
// cursor shown it can also arrive as OK on the hovered item and as a pointer click.
// Keep the manually dispatched activation, but consume its duplicate events.
function isDuplicateEnterClick(evt: MouseEvent, target: HTMLElement): boolean {
  if (dispatchingEnterClick) return false;
  if (!evt.detail && enterTarget === target) return true;
  return lastEnterOn === target && Date.now() - lastEnterAt < DUPLICATE_CLICK_MS;
}

function resetEnterActivation() {
  enterPressed = false;
  enterTarget = null;
  // A pointer press (mousedown) is a new gesture, not the echo of an OK press.
  lastEnterOn = null;
}

function langName(code: string): string {
  return LANG_NAMES_RU[code] ?? code;
}

function cycle(options: [string, string][], current: string, step: number): string {
  const idx = Math.max(0, options.findIndex(([c]) => c === current));
  return options[(idx + step + options.length) % options.length]![0];
}

function stepVolume(key: string, step: number, apply: (v: number) => void) {
  const next = Math.min(1, Math.max(0, Math.round((configRead(key) + step * 0.1) * 10) / 10));
  configWrite(key, next);
  apply(next);
}

function livelyAvailable(): boolean {
  return configRead('votToLang') === 'ru';
}

function voiceText(): string {
  if (!livelyAvailable()) return 'Обычный';
  return configRead('votLivelyVoice') ? 'Живой' : 'Обычный';
}

function subtitlesText(): string {
  const mode = String(configRead('votSubtitles'));
  const name = SUBTITLE_MODES.find(([m]) => m === mode)?.[1] ?? 'Выкл';
  const extra = mode !== 'off' ? subtitlesStatus() : '';
  return extra ? `${name} (${extra})` : name;
}

function cycleSubtitles(step: number) {
  configWrite('votSubtitles', cycle(SUBTITLE_MODES, String(configRead('votSubtitles')), step));
  render();
}

function isBusy(): boolean {
  return isTranslationActive() || isTranslationInProgress();
}

function statusLabel(status: VotTranslationStatus, message: string): string {
  switch (status) {
    case 'loading':
      return 'Перевод…';
    case 'retrying':
      return 'Обработка…';
    case 'waiting': {
      const upload = /^upload (\d+)\/(\d+)$/.exec(message);
      if (upload) return `Загрузка аудио ${upload[1]}/${upload[2]}`;
      const download = /^download (\d+)%$/.exec(message);
      if (download) return `Скачивание аудио ${download[1]}%`;
      const eta = /^~(\d+)s$/.exec(message);
      if (eta) {
        const seconds = Number(eta[1]);
        return seconds >= 90
          ? `Перевод через ~${Math.round(seconds / 60)} мин`
          : `Перевод через ~${seconds} с`;
      }
      if (message.startsWith('lively')) return 'Живой голос недоступен, обычный…';
      return 'Перевод…';
    }
    case 'playing':
      return 'Выключить перевод';
    case 'error':
      return message ? `Ошибка: ${message}` : 'Ошибка перевода';
    default:
      return 'Перевести видео';
  }
}

function render() {
  if (!bar || !mainLabel || !voiceBtn) return;
  bar.className = `ytaf-vot-bar ytaf-vot-bar--${lastStatus}`;
  mainLabel.textContent = statusLabel(lastStatus, lastMessage);
  voiceBtn.textContent = voiceText();
  if (ccBtn) ccBtn.classList.toggle('ytaf-vot-seg--on', configRead('votSubtitles') !== 'off');
  for (const { row, valueEl } of menuRows) valueEl.textContent = row.value();
  window.dispatchEvent(new Event(TRANSLATION_STATE_EVENT));
}

function setVisible(next: boolean, takeFocus = false) {
  if (!root) return;
  if (!document.body.contains(root)) document.body.appendChild(root);
  visible = next;
  root.style.display = next ? 'block' : 'none';
  if (!next) {
    pointerOver = null;
    setMenuOpen(false);
    if (focused) {
      focused = false;
      (document.activeElement as HTMLElement | null)?.blur?.();
      if (focusBeforeOpen && document.body.contains(focusBeforeOpen)) focusBeforeOpen.focus();
      focusBeforeOpen = null;
    }
    return;
  }
  if (takeFocus) {
    if (!focused) {
      const active = document.activeElement as HTMLElement | null;
      focusBeforeOpen = active && !root.contains(active) ? active : null;
    }
    focused = true;
    mainBtn?.focus();
    setTimeout(() => {
      if (focused && root && !root.contains(document.activeElement)) mainBtn?.focus();
    }, 100);
  }
}

function setMenuOpen(next: boolean) {
  if (!menu) return;
  // Pointer clicks can open the panel before a remote
  // shortcut has given it keyboard ownership.
  if (next && !focused) setVisible(true, true);
  menuOpen = next;
  menu.style.display = next ? 'block' : 'none';
  if (next) {
    menuIndex = 0;
    focusMenuRow();
  } else if (focused) {
    menuBtn?.focus();
  }
}

function focusMenuRow() {
  menuRows.forEach(({ el }, i) => el.classList.toggle('ytaf-vot-row--focused', i === menuIndex));
  menuRows[menuIndex]?.el.focus();
}

function releaseMenuFocus(restore = false) {
  if (!focused || qrOverlay) return;
  focused = false;
  menuRows.forEach(({ el }) => el.classList.remove('ytaf-vot-row--focused'));
  const active = document.activeElement as HTMLElement | null;
  if (active && root?.contains(active)) active.blur();
  if (restore && focusBeforeOpen && document.body.contains(focusBeforeOpen)) {
    focusBeforeOpen.focus();
  }
}

async function restartIfRunning() {
  if (!isBusy()) return;
  const manager = await getPlayerManager();
  const videoId = manager.currentVideoID;
  await stopTranslation();
  if (videoId) {
    setManuallyStopped(null);
    await startTranslation(videoId);
  }
}

async function toggleTranslation() {
  const epoch = ++toggleEpoch;
  try {
    if (isBusy() || startPending) {
      startPending = false;
      // The translation owns the video's identity, even while YouTube's
      // currentVideoID is temporarily unavailable. Stop before awaiting UI data.
      await stopTranslationManually();
      return;
    }
    startPending = true;
    setManuallyStopped(null);
    onStatus('loading');
    const manager = await Promise.race([
      getPlayerManager(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('плеер не отвечает')), 5000)
      )
    ]);
    if (epoch !== toggleEpoch) return;
    const videoId = manager.currentVideoID;
    if (!videoId) {
      onStatus('error', 'видео не открыто');
      return;
    }
    await startTranslation(videoId);
  } catch (err) {
    if (epoch === toggleEpoch) onStatus('error', err instanceof Error ? err.message : String(err));
  } finally {
    if (epoch === toggleEpoch) startPending = false;
  }
}

/**
 * The switch shows what happens to this video: a translation running or
 * starting. After an error, a stop or a video already in the target language it
 * is off, even though new videos may still be translated, and pressing it
 * translates this video.
 */
function isTranslationOn(): boolean {
  return isBusy() || startPending;
}

/**
 * The quick switch (and the bar's main button): on translates this video and
 * the following ones, off stops the current translation and keeps new videos
 * untranslated.
 */
function toggleTranslationOnOff() {
  configWrite('enableVot', !isTranslationOn());
  void toggleTranslation();
  render();
}

function openAppSettings() {
  setVisible(false);
  (
    window as Window & { ytaf_showOptionsPanel?: (show: boolean) => void }
  ).ytaf_showOptionsPanel?.(true);
}

function toggleVoice() {
  if (!livelyAvailable()) return;
  configWrite('votLivelyVoice', !configRead('votLivelyVoice'));
  render();
  void restartIfRunning();
}

function buildMenuRows(): MenuRow[] {
  const rows: MenuRow[] = [
    {
      label: 'Язык видео',
      value: () => langName(configRead('votFromLang')),
      change: (step) => {
        configWrite('votFromLang', cycle(SOURCE_LANGS, configRead('votFromLang'), step));
        void restartIfRunning();
      }
    },
    {
      label: 'Язык перевода',
      value: () => langName(configRead('votToLang')),
      change: (step) => {
        configWrite('votToLang', cycle(TARGET_LANGS, configRead('votToLang'), step));
        void restartIfRunning();
      }
    },
    {
      label: 'Голос',
      value: () => (livelyAvailable() ? voiceText() : 'Обычный (живой — только на русский)'),
      change: () => toggleVoice(),
      activate: () => toggleVoice()
    },
    {
      label: 'Субтитры',
      value: subtitlesText,
      change: (step) => cycleSubtitles(step),
      activate: () => cycleSubtitles(1)
    },
    {
      label: 'Громкость перевода',
      value: () => `${Math.round(configRead('votTranslationVolume') * 100)}%`,
      change: (step) => stepVolume('votTranslationVolume', step, setVolumeTranslation)
    },
    {
      label: 'Громкость видео',
      value: () => `${Math.round(configRead('votOriginalVolume') * 100)}%`,
      change: (step) => stepVolume('votOriginalVolume', step, setOriginalVolumeReduction)
    },
    {
      label: 'Перевод',
      value: () => (isTranslationOn() ? 'Вкл' : 'Выкл'),
      change: () => toggleTranslationOnOff(),
      activate: () => toggleTranslationOnOff()
    }
  ];
  if (isAuthServerConfigured()) {
    rows.push({
      label: 'Аккаунт Яндекса',
      value: () => (configRead('votAccountToken') ? 'Войти заново (QR)' : 'Войти (QR)'),
      activate: () => void runQrLogin(render)
    });
  }
  // The player no longer has a button for the app settings, and the Magic
  // Remote may have no colour keys: keep them reachable from this menu.
  rows.push({
    label: 'Настройки приложения',
    value: () => 'Открыть',
    activate: openAppSettings
  });
  return rows;
}

function onKey(evt: KeyboardEvent) {
  const code = evt.keyCode;
  // Navigation or another key starts a separate gesture even if a remote
  // omitted the preceding OK release. Pointer input and window blur reset too.
  if (code !== KEY_ENTER) resetEnterActivation();
  const handled = [KEY_LEFT, KEY_UP, KEY_RIGHT, KEY_DOWN, KEY_ENTER, ...BACK_KEYS].includes(code);
  if (!handled) return;
  evt.preventDefault();
  evt.stopImmediatePropagation();
  if (code === KEY_ENTER) {
    if (evt.repeat || enterPressed) return;
    enterPressed = true;
    enterTarget = document.activeElement as HTMLElement | null;
    lastEnterOn = enterTarget;
    lastEnterAt = Date.now();
  }

  if (menuOpen && menu?.contains(document.activeElement)) {
    const current = menuRows[menuIndex];
    if (code === KEY_UP && menuIndex === 0) {
      setMenuOpen(false);
    } else if (code === KEY_DOWN && menuIndex === menuRows.length - 1) {
      pointerOver = null;
      releaseMenuFocus(true);
    } else if (code === KEY_UP || code === KEY_DOWN) {
      menuIndex = Math.min(menuRows.length - 1, menuIndex + (code === KEY_DOWN ? 1 : -1));
      focusMenuRow();
    } else if (code === KEY_LEFT || code === KEY_RIGHT) {
      current?.row.change?.(code === KEY_RIGHT ? 1 : -1);
    } else if (code === KEY_ENTER) {
      (current?.row.activate ?? (() => current?.row.change?.(1)))();
    } else {
      setMenuOpen(false);
    }
    render();
    return;
  }

  const segments = [mainBtn, voiceBtn, ccBtn, menuBtn, closeBtn].filter(Boolean) as HTMLElement[];
  const at = Math.max(0, segments.indexOf(document.activeElement as HTMLElement));
  if (code === KEY_LEFT || code === KEY_RIGHT) {
    segments[(at + (code === KEY_RIGHT ? 1 : -1) + segments.length) % segments.length]?.focus();
  } else if (code === KEY_DOWN) {
    setMenuOpen(true);
  } else if (code === KEY_ENTER) {
    dispatchingEnterClick = true;
    try {
      (document.activeElement as HTMLElement | null)?.click?.();
    } finally {
      dispatchingEnterClick = false;
    }
  } else if (code !== KEY_UP) {
    setVisible(false);
  }
}

function onStatus(status: VotTranslationStatus, message?: string) {
  lastStatus = status;
  lastMessage = message ?? '';
  showTranslationProgress(status, message);
  render();
}

function ancestorIn(node: Node | null, within: Node | null, className: string): HTMLElement | null {
  for (let n = node; n && n !== within; n = n.parentNode) {
    if ((n as HTMLElement).classList?.contains(className)) return n as HTMLElement;
  }
  return null;
}

/** The row or button under the cursor (the menu or bar itself between them). */
function hoverItem(target: Node | null): Node | null {
  if (!target) return null;
  if (menu && menu.contains(target)) return ancestorIn(target, menu, 'ytaf-vot-row') ?? menu;
  if (bar && bar.contains(target)) return ancestorIn(target, bar, 'ytaf-vot-seg') ?? bar;
  return null;
}

/** The cursor moved over the panel: a new item under it takes the input. */
function pointerAt(target: HTMLElement) {
  const changed = hoverItem(target) !== hoverItem(pointerOver);
  pointerOver = target;
  // A hand-held cursor jitters: only moving to another item reselects, so the
  // wheel and arrows are not pulled back to the row under a resting cursor.
  if (changed || !focused || !root?.contains(document.activeElement)) hoverAt(target);
}

/**
 * Gives the panel the input for what is under the Magic Remote cursor: the
 * hovered row or button gets focus. Returns false when the target is not a
 * visible part of the panel.
 */
function hoverAt(target: Node | null): boolean {
  if (!root || !visible || qrOverlay || !target || !root.contains(target)) return false;
  if (menu && menu.contains(target)) {
    if (!menuOpen) return false;
    const rowEl = ancestorIn(target, menu, 'ytaf-vot-row');
    const index = rowEl ? menuRows.findIndex(({ el }) => el === rowEl) : -1;
    if (!focused) setVisible(true, true);
    if (index >= 0) menuIndex = index;
    if (index >= 0 || !menu.contains(document.activeElement)) focusMenuRow();
    return true;
  }
  const seg = ancestorIn(target, bar, 'ytaf-vot-seg');
  if (!focused) setVisible(true, true);
  if (seg && document.activeElement !== seg) {
    menuRows.forEach(({ el }) => el.classList.remove('ytaf-vot-row--focused'));
    seg.focus();
  } else if (!seg && !root.contains(document.activeElement)) {
    mainBtn?.focus();
  }
  return true;
}

function createSegment(className: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.className = `ytaf-vot-seg ${className}`;
  btn.addEventListener('mouseenter', () => pointerAt(btn));
  btn.addEventListener('click', (evt) => {
    evt.preventDefault();
    evt.stopPropagation();
    if (isDuplicateEnterClick(evt, btn)) return;
    if (!focused) setVisible(true, true);
    btn.focus();
    onClick();
  });
  return btn;
}

function createUi(): HTMLDivElement {
  const container = document.createElement('div');
  container.className = 'ytaf-vot-root';
  container.style.display = 'none';

  bar = document.createElement('div');
  bar.className = 'ytaf-vot-bar ytaf-vot-bar--idle';

  mainBtn = createSegment('ytaf-vot-seg--main', toggleTranslationOnOff);
  const icon = document.createElement('span');
  icon.className = 'ytaf-vot-icon';
  icon.textContent = '文A';
  mainLabel = document.createElement('span');
  mainBtn.appendChild(icon);
  mainBtn.appendChild(mainLabel);

  voiceBtn = createSegment('ytaf-vot-seg--voice', toggleVoice);
  ccBtn = createSegment('ytaf-vot-seg--cc', () => cycleSubtitles(1));
  ccBtn.textContent = 'CC';
  menuBtn = createSegment('ytaf-vot-seg--menu', () => setMenuOpen(!menuOpen));
  menuBtn.textContent = '⋮';
  closeBtn = createSegment('ytaf-vot-seg--close', () => setVisible(false));
  // Cobalt neither centres a text glyph in a flex <button> nor sizes an <img>
  // (shimmed as a background block) positioned inside one. Paint the cross as
  // the button's own background; inline longhands survive the :focus shorthand.
  closeBtn.style.backgroundImage = `url("${closeSign}")`;
  closeBtn.style.backgroundSize = '3vh 3vh';
  closeBtn.style.backgroundPosition = 'center';
  closeBtn.style.backgroundRepeat = 'no-repeat';
  closeBtn.title = 'Закрыть меню перевода';
  closeBtn.setAttribute('aria-label', 'Закрыть меню перевода');

  bar.appendChild(mainBtn);
  bar.appendChild(voiceBtn);
  bar.appendChild(ccBtn);
  bar.appendChild(menuBtn);
  bar.appendChild(closeBtn);
  container.appendChild(bar);

  menu = document.createElement('div');
  menu.className = 'ytaf-vot-menu';
  menu.style.display = 'none';
  const title = document.createElement('div');
  title.className = 'ytaf-vot-menu-title';
  title.textContent = 'Настройки перевода';
  menu.appendChild(title);
  menuRows = buildMenuRows().map((row, index) => {
    const el = document.createElement('div');
    el.className = 'ytaf-vot-row';
    el.setAttribute('tabindex', '-1');
    const labelEl = document.createElement('span');
    labelEl.className = 'ytaf-vot-row-label';
    labelEl.textContent = row.label;
    const valueEl = document.createElement('span');
    valueEl.className = 'ytaf-vot-row-value';
    el.appendChild(labelEl);
    el.appendChild(valueEl);
    const selectRow = () => {
      if (!focused) setVisible(true, true);
      menuIndex = index;
      focusMenuRow();
    };
    el.addEventListener('mouseenter', () => pointerAt(el));
    el.addEventListener('click', (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      if (isDuplicateEnterClick(evt, el)) return;
      selectRow();
      (row.activate ?? (() => row.change?.(1)))();
      render();
    });
    menu!.appendChild(el);
    return { row, el, valueEl };
  });
  container.appendChild(menu);

  window.addEventListener(
    'keydown',
    (evt) => {
      if (qrOverlay) return;
      // The cursor is over the panel: its keys belong here even if the cursor
      // hid on the key press or YouTube moved focus behind the panel.
      if (
        pointerOver &&
        ((focused && container.contains(document.activeElement)) || hoverAt(pointerOver))
      ) {
        onKey(evt);
        return;
      }
      if (focused) {
        if (!container.contains(document.activeElement)) releaseMenuFocus();
        else onKey(evt);
      }
    },
    true
  );
  window.addEventListener('keyup', (evt) => {
    if (evt.keyCode !== KEY_ENTER || !enterPressed) return;
    enterPressed = false;
    // Own the release too: Cobalt/YouTube must not synthesize a second action.
    evt.preventDefault();
    evt.stopImmediatePropagation();
  }, true);
  window.addEventListener('blur', resetEnterActivation);
  document.addEventListener('mousedown', resetEnterActivation, true);
  const releaseForPointer = (evt: MouseEvent) => {
    if (qrOverlay) return;
    const target = evt.target as HTMLElement | null;
    if (target && (bar?.contains(target) || menu?.contains(target))) {
      pointerAt(target);
      return;
    }
    // Hiding the cursor (an arrow key press) can report a move to the page
    // itself. Only a move onto a real element of YouTube leaves the panel.
    if (!target || target === document.documentElement || target === document.body) return;
    pointerOver = null;
    if (!focused) return;
    releaseMenuFocus();
    // Some Magic Remote versions send OK as Enter to the focused element.
    // Give that focus to the native control under the pointer, when available.
    const native = target?.closest?.('button, [tabindex], [role="button"]') as HTMLElement | null;
    if (native && !container.contains(native)) native.focus();
  };
  // Cobalt may not deliver mouseenter/mouseleave for this overlay: every pointer
  // move or over event is hit-tested instead. Leaving is not taken from
  // mouseleave, which also fires when the Magic Remote hides its cursor.
  for (const type of ['mousemove', 'mouseover', 'pointermove', 'pointerover', 'mousedown', 'pointerdown']) {
    document.addEventListener(type, releaseForPointer as EventListener, true);
  }
  const onWheel = (evt: Event) => {
    const target = evt.target as Node | null;
    const over = (target && container.contains(target)) || !!pointerOver;
    if (!visible || qrOverlay || !over) return;
    // The wheel over the panel scrolls its menu, never YouTube behind it.
    evt.preventDefault();
    evt.stopImmediatePropagation();
    const wheel = evt as WheelEvent & { wheelDelta?: number };
    const delta = wheel.deltaY || -(wheel.wheelDelta || 0);
    const now = Date.now();
    if (!delta || !menuOpen || now - lastWheelAt < WHEEL_STEP_MS) return;
    lastWheelAt = now;
    if (!focused) setVisible(true, true);
    menuIndex = Math.max(0, Math.min(menuRows.length - 1, menuIndex + (delta > 0 ? 1 : -1)));
    focusMenuRow();
    render();
  };
  window.addEventListener('wheel', onWheel, { capture: true, passive: false });
  window.addEventListener('mousewheel', onWheel, { capture: true, passive: false });
  container.addEventListener('focusout', (evt) => {
    if (!focused || qrOverlay) return;
    const to = evt.relatedTarget as Node | null;
    if (to && container.contains(to)) return;
    if (to) { releaseMenuFocus(); return; }
    setTimeout(() => {
      if (focused && !qrOverlay && root && !root.contains(document.activeElement)) {
        releaseMenuFocus();
      }
    }, 0);
  });

  setStatusCallback(onStatus);
  onSubtitlesStatus(render);
  return container;
}

let qrOverlay: HTMLDivElement | null = null;
let qrCancelled = false;

function closeQrOverlay() {
  qrCancelled = true;
  if (qrOverlay && qrOverlay.parentNode) {
    qrOverlay.parentNode.removeChild(qrOverlay);
  }
  qrOverlay = null;
  if (focused) menuRows[menuIndex]?.el.focus();
}

async function runQrLogin(onDone: () => void) {
  if (qrOverlay) return;
  qrCancelled = false;

  const overlay = document.createElement('div');
  overlay.className = 'ytaf-vot-qr-overlay';
  overlay.setAttribute('tabindex', '0');
  qrOverlay = overlay;

  const box = document.createElement('div');
  box.className = 'ytaf-vot-qr-box';
  overlay.appendChild(box);

  const title = document.createElement('div');
  title.className = 'ytaf-vot-qr-title';
  title.textContent = 'Вход в Яндекс';
  box.appendChild(title);

  const info = document.createElement('div');
  info.className = 'ytaf-vot-qr-info';
  info.textContent = 'Подготовка…';
  box.appendChild(info);

  overlay.addEventListener(
    'keydown',
    (evt) => {
      const code = evt.keyCode;
      if (BACK_KEYS.includes(code) || code === KEY_ENTER) {
        evt.preventDefault();
        evt.stopPropagation();
        closeQrOverlay();
      }
    },
    true
  );

  document.body.appendChild(overlay);
  overlay.focus();

  try {
    const start = await startDeviceAuth();

    const img = document.createElement('img');
    img.className = 'ytaf-vot-qr-img';
    img.src = qrImageUrl(start.verification_url);
    box.insertBefore(img, info);

    const codeEl = document.createElement('div');
    codeEl.className = 'ytaf-vot-qr-code';
    codeEl.textContent = start.user_code;
    box.insertBefore(codeEl, info);

    info.innerHTML =
      `Отсканируйте QR или откройте<br><b>${start.verification_url}</b><br>` +
      'на телефоне и введите код выше.';

    const token = await waitForDeviceToken(
      start.device_code,
      start.interval,
      start.expires_in,
      (left) => {
        if (!qrCancelled)
          info.innerHTML = `Ждём подтверждения… ${left} с<br>Код: <b>${start.user_code}</b>`;
      },
      () => qrCancelled
    );

    if (qrCancelled) return;

    if (token) {
      info.textContent = 'Готово! Живой голос доступен.';
      onDone();
      setTimeout(closeQrOverlay, 1500);
    } else {
      info.textContent = 'Время ожидания истекло. Попробуйте ещё раз.';
      setTimeout(closeQrOverlay, 2500);
    }
  } catch (err) {
    info.textContent =
      'Не удалось войти: ' + (err instanceof Error ? err.message : String(err));
    setTimeout(closeQrOverlay, 3000);
  }
}

export function isVotUiFocused(): boolean {
  return visible && focused;
}

export function showVotPanel(show?: boolean): string {
  if (!root) {
    root = createUi();
    document.body.appendChild(root);
  }
  const next = show ?? !visible;
  render();
  setVisible(next, next);
  return next ? 'opened' : 'closed';
}

let votPanelInitialized = false;

export function initVotPanel() {
  if (votPanelInitialized) return;
  votPanelInitialized = true;

  root = createUi();
  document.body.appendChild(root);
  render();
  installTranslationButton(
    () => {
      if (showVotPanel() === 'opened') setMenuOpen(true);
    },
    { isOn: isTranslationOn, toggle: toggleTranslationOnOff }
  );
}
