import { configWrite } from '../config';
import { initVotTranslation } from './translation';
import { initVotPanel } from './ui';
import { initVotSubtitles } from './subtitles';
import { installSabrCapture } from './sabr';

/** Translation starts switched off on every launch; the player switch turns it on. */
function switchTranslationOff() {
  configWrite('enableVot', false);
}

export function initVot() {
  switchTranslationOff();
  // A per-account settings profile may still hold the old "on" value.
  window.addEventListener('ytaf-profile-change', switchTranslationOff);
  installSabrCapture();
  const start = () => {
    void initVotTranslation();
    void initVotSubtitles();
    initVotPanel();
  };
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
}
