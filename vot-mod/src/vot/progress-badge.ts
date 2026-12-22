import { createProgress } from './progress-core';
import type { VotTranslationStatus } from './types';

// A translation that starts at once needs no indicator.
const SHOW_DELAY_MS = 800;
const TICK_MS = 500;
// Every start first reports 'idle' for the previous translation.
const STOP_GRACE_MS = 300;
// These follow the transitions of .ytaf-vot-progress in vot.css.
const FADE_OUT_MS = 300;
const GREEN_MS = 900;
const GREEN_FADE_MS = 1400;

const HIDDEN = 'ytaf-vot-progress--hidden';
const DONE = 'ytaf-vot-progress--done';

type Timer = ReturnType<typeof setTimeout>;

const progress = createProgress();

let badge: HTMLDivElement | null = null;
let digits: HTMLDivElement | null = null;
let fill: HTMLDivElement | null = null;
let shown = false;
let painted = -1;
let ticker: ReturnType<typeof setInterval> | null = null;
let showTimer: Timer | null = null;
let stopTimer: Timer | null = null;
let phaseTimers: Timer[] = [];

function ensureBadge(): HTMLDivElement {
  if (!badge) {
    badge = document.createElement('div');
    badge.className = `ytaf-vot-progress ${HIDDEN}`;
    digits = document.createElement('div');
    digits.className = 'ytaf-vot-progress-digits';
    const track = document.createElement('div');
    track.className = 'ytaf-vot-progress-track';
    fill = document.createElement('div');
    fill.className = 'ytaf-vot-progress-fill';
    track.appendChild(fill);
    badge.appendChild(digits);
    badge.appendChild(track);
  }
  if (!document.body.contains(badge)) document.body.appendChild(badge);
  return badge;
}

function paint(percent: number) {
  if (percent === painted || !digits || !fill) return;
  painted = percent;
  digits.textContent = `${percent}%`;
  fill.style.transform = `scaleX(${percent / 100})`;
}

function clearPhases() {
  phaseTimers.forEach((timer) => clearTimeout(timer));
  phaseTimers = [];
}

function after(ms: number, action: () => void) {
  phaseTimers.push(setTimeout(action, ms));
}

function show(percent: number) {
  clearPhases();
  const el = ensureBadge();
  shown = true;
  painted = -1;
  el.classList.remove(DONE);
  // The optional clock of the app lives in the same corner: stay below it.
  const clock = document.querySelector('.webOs-watch')?.getBoundingClientRect();
  el.style.marginTop = clock && clock.height > 0 ? `${Math.round(clock.bottom)}px` : '0';
  paint(percent);
  el.style.display = 'block';
  // Let the hidden state be rendered once, otherwise there is nothing to fade from.
  after(50, () => el.classList.remove(HIDDEN));
}

function fadeOut(ms: number) {
  badge?.classList.add(HIDDEN);
  after(ms, () => {
    if (badge) badge.style.display = 'none';
  });
}

function hide() {
  if (!shown) return;
  shown = false;
  clearPhases();
  fadeOut(FADE_OUT_MS);
}

function finish() {
  shown = false;
  clearPhases();
  badge?.classList.remove(HIDDEN);
  paint(100);
  badge?.classList.add(DONE);
  after(GREEN_MS, () => fadeOut(GREEN_FADE_MS));
}

function cancelShow() {
  if (showTimer !== null) clearTimeout(showTimer);
  showTimer = null;
}

function stopTicker() {
  if (ticker !== null) clearInterval(ticker);
  ticker = null;
}

function sync() {
  const percent = progress.value(Date.now());
  if (percent === null) {
    stopTicker();
    if (stopTimer === null) {
      stopTimer = setTimeout(() => {
        stopTimer = null;
        cancelShow();
        hide();
      }, STOP_GRACE_MS);
    }
    return;
  }
  if (stopTimer !== null) clearTimeout(stopTimer);
  stopTimer = null;
  if (percent === 100) {
    stopTicker();
    cancelShow();
    if (shown) finish();
    return;
  }
  if (ticker === null) ticker = setInterval(sync, TICK_MS);
  if (shown) {
    paint(percent);
  } else if (showTimer === null) {
    showTimer = setTimeout(() => {
      showTimer = null;
      const now = progress.value(Date.now());
      if (now !== null && now < 100) show(now);
    }, SHOW_DELAY_MS);
  }
}

/** Small percentage in the top right corner while a translation is prepared. */
export function showTranslationProgress(status: VotTranslationStatus, message?: string) {
  progress.report(status, message ?? '', Date.now());
  sync();
}
