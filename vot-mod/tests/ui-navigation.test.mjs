import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { JSDOM, VirtualConsole } from 'jsdom';

function boot({ pendingPlayer = false } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (error) => errors.push(error));
  const dom = new JSDOM('<!doctype html><button id="player">Player</button>', {
    url: 'https://www.youtube.com/tv', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc
  });
  const win = dom.window;
  const config = { votFromLang: 'auto', votToLang: 'ru', votLivelyVoice: false,
    votSubtitles: 'off', votTranslationVolume: 0.9, votOriginalVolume: 0.15, enableVot: true };
  let statusCallback;
  let authCalls = 0;
  let active = false, inProgress = false;
  const calls = { starts: [], stops: 0 };
  const controls = {};
  const progress = [];
  let resolvePlayer;
  const manager = { currentVideoID: 'test' };
  const playerPromise = pendingPlayer ? new Promise(resolve => { resolvePlayer = resolve; }) : Promise.resolve(manager);
  const mocks = {
    './vot.css': {},
    './close.png': { default: 'data:close' },
    './controls-button': {
      TRANSLATION_STATE_EVENT: 'ytaf-vot-translation-state',
      installTranslationButton: (open, toggle) => { controls.open = open; controls.toggle = toggle; return () => {}; }
    },
    '../config': { configRead: (key) => config[key], configWrite: (key, value) => { config[key] = value; } },
    './translation': { isTranslationActive: () => active, isTranslationInProgress: () => inProgress,
      setManuallyStopped() {},
      startTranslation: async id => { calls.starts.push(id); active = true; statusCallback('playing'); },
      stopTranslation: async () => { calls.stops++; active = false; inProgress = false; statusCallback('idle'); },
      stopTranslationManually: async () => { calls.stops++; active = false; inProgress = false; statusCallback('idle'); },
      setStatusCallback: (cb) => { statusCallback = cb; }, setVolumeTranslation() {}, setOriginalVolumeReduction() {} },
    './player': { getPlayerManager: () => playerPromise },
    './progress-badge': { showTranslationProgress: (...args) => progress.push(args) },
    './auth': { isAuthServerConfigured: () => true, startDeviceAuth: () => { authCalls++; return new Promise(() => {}); } },
    './langs': { SOURCE_LANGS: [['auto', 'Auto'], ['en', 'English']], TARGET_LANGS: [['ru', 'Russian'], ['en', 'English'], ['kk', 'Kazakh']] },
    './subtitles': { SUBTITLE_MODES: [['off', 'Выкл'], ['translated', 'Переведённые']], onSubtitlesStatus() {}, subtitlesStatus: () => '' }
  };
  win.exports = {};
  win.require = (name) => {
    assert.ok(Object.hasOwn(mocks, name), name);
    return mocks[name];
  };
  const source = fs.readFileSync(process.env.VOT_UI_SOURCE || new URL('../src/vot/ui.ts', import.meta.url), 'utf8');
  win.eval(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText);
  win.document.getElementById('player').focus();
  win.exports.initVotPanel();
  const rows = () => [...win.document.querySelectorAll('.ytaf-vot-row')];
  const selected = () => rows().findIndex((el) => el.classList.contains('ytaf-vot-row--focused'));
  const keydown = (code, repeat = false) => win.document.activeElement.dispatchEvent(new win.KeyboardEvent('keydown', {
    keyCode: code, repeat, bubbles: true, cancelable: true
  }));
  const keyup = code => win.document.activeElement.dispatchEvent(new win.KeyboardEvent('keyup', {
    keyCode: code, bubbles: true, cancelable: true
  }));
  const key = code => { keydown(code); keyup(code); };
  return { win, config, rows, selected, key, keydown, keyup, errors, calls, controls, progress, api: win.exports,
    status: (...args) => statusCallback(...args),
    setActive: value => { active = value; statusCallback(value ? 'playing' : 'idle'); },
    resolvePlayer: () => resolvePlayer(manager),
    playing: () => statusCallback('playing'), authCalls: () => authCalls,
    close: () => { assert.deepEqual(errors, []); win.close(); } };
}

test('pointer-opened menu owns arrow keys and changes the selected setting once', () => {
  const b = boot();
  b.playing();
  assert.equal(b.api.isVotUiFocused(), false);
  b.win.document.querySelector('.ytaf-vot-seg--menu').click();
  assert.equal(b.api.isVotUiFocused(), true);
  let leaked = 0;
  b.win.addEventListener('keydown', () => leaked++);
  b.key(40);
  assert.equal(b.selected(), 1);
  b.key(39);
  assert.equal(b.config.votToLang, 'en');
  assert.equal(leaked, 0);
  b.close();
});

test('pointer can select and activate each row, including QR login', () => {
  const b = boot();
  b.setActive(true);
  b.win.document.querySelector('.ytaf-vot-seg--menu').click();
  b.rows()[3].dispatchEvent(new b.win.MouseEvent('mouseenter'));
  assert.equal(b.selected(), 3);
  b.rows()[3].querySelector('.ytaf-vot-row-value').click();
  assert.equal(b.config.votSubtitles, 'translated');
  b.rows()[6].click();
  assert.equal(b.config.enableVot, false);
  b.rows()[7].click();
  assert.equal(b.authCalls(), 1);
  b.close();
});

test('remote-opened menu supports arrows, OK and Back without leaving the video', () => {
  const b = boot();
  b.setActive(true);
  b.api.showVotPanel(true);
  b.key(40);
  assert.equal(b.selected(), 0);
  b.key(39);
  assert.equal(b.config.votFromLang, 'en');
  b.key(37);
  assert.equal(b.config.votFromLang, 'auto');
  for (let i = 0; i < 6; i++) b.key(40);
  b.key(13);
  assert.equal(b.config.enableVot, false);
  b.key(461);
  assert.equal(b.win.document.querySelector('.ytaf-vot-menu').style.display, 'none');
  b.key(461);
  assert.equal(b.api.isVotUiFocused(), false);
  assert.equal(b.win.document.activeElement.id, 'player');
  b.close();
});

test('translation status updates do not reopen a closed panel or steal menu focus', () => {
  const b = boot();
  b.playing();
  assert.equal(b.win.document.querySelector('.ytaf-vot-root').style.display, 'none');
  b.api.showVotPanel(true);
  b.key(40);
  b.key(40);
  b.playing();
  assert.equal(b.selected(), 1);
  assert.equal(b.win.document.activeElement, b.rows()[1]);
  b.key(461);
  b.key(461);
  b.playing();
  assert.equal(b.win.document.querySelector('.ytaf-vot-root').style.display, 'none');
  b.api.showVotPanel(true);
  assert.equal(b.api.isVotUiFocused(), true);
  b.close();
});

test('moving the Magic Remote pointer into YouTube releases menu selection and OK', () => {
  const b = boot();
  b.setActive(true);
  b.api.showVotPanel(true); b.key(40);
  b.rows()[6].dispatchEvent(new b.win.MouseEvent('mouseenter'));
  const player = b.win.document.getElementById('player');
  player.dispatchEvent(new b.win.MouseEvent('mousemove', { bubbles: true }));
  assert.equal(b.api.isVotUiFocused(), false);
  assert.equal(b.selected(), -1);
  assert.equal(b.win.document.activeElement, player);
  let nativeOK = 0;
  player.addEventListener('keydown', () => nativeOK++);
  b.key(13);
  assert.equal(nativeOK, 1);
  assert.equal(b.config.enableVot, true);
  b.rows()[6].dispatchEvent(new b.win.MouseEvent('mouseenter'));
  b.key(13);
  assert.equal(b.config.enableVot, false);
  b.close();
});

test('native focus and Down after the last row can leave the menu without being pulled back', async () => {
  const b = boot();
  b.api.showVotPanel(true); b.key(40);
  b.win.document.getElementById('player').focus();
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(b.api.isVotUiFocused(), false);
  assert.equal(b.win.document.activeElement.id, 'player');
  b.api.showVotPanel(true); b.key(40);
  for (let i = 0; i < b.rows().length; i++) b.key(40);
  assert.equal(b.api.isVotUiFocused(), false);
  assert.equal(b.win.document.activeElement.id, 'player');
  b.close();
});

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test('a held remote OK stops once; a separate OK press can intentionally restart', async () => {
  const b = boot();
  b.setActive(true); b.api.showVotPanel(true);
  b.keydown(13); await flush();
  assert.equal(b.calls.stops, 1);
  assert.match(b.win.document.querySelector('.ytaf-vot-seg--main').textContent, /Перевести видео/);
  b.keydown(13, true); b.keydown(13); await flush();
  assert.deepEqual(b.calls.starts, []);
  b.keyup(13);
  b.key(13); await flush();
  assert.deepEqual(b.calls.starts, ['test']);
  b.close();
});

test('native clicks accompanying remote OK do not undo stop, while a new pointer click works', async () => {
  const b = boot();
  b.setActive(true); b.api.showVotPanel(true);
  const main = b.win.document.querySelector('.ytaf-vot-seg--main');
  b.keydown(13); await flush();
  main.dispatchEvent(new b.win.MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
  b.keyup(13);
  main.dispatchEvent(new b.win.MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
  await flush();
  assert.equal(b.calls.stops, 1);
  assert.deepEqual(b.calls.starts, []);
  main.dispatchEvent(new b.win.MouseEvent('mousedown', { bubbles: true }));
  main.click(); await flush();
  assert.deepEqual(b.calls.starts, ['test']);
  b.close();
});

test('stop does not wait for player lookup when audio is already active', async () => {
  const b = boot({ pendingPlayer: true });
  b.setActive(true);
  b.win.document.querySelector('.ytaf-vot-seg--main').click();
  await flush();
  assert.equal(b.calls.stops, 1);
  assert.deepEqual(b.calls.starts, []);
  b.close();
});

test('a second intentional toggle cancels an unresolved start instead of starting after lookup', async () => {
  const b = boot({ pendingPlayer: true });
  const main = b.win.document.querySelector('.ytaf-vot-seg--main');
  main.click(); await flush();
  main.click(); await flush();
  assert.equal(b.calls.stops, 1);
  b.resolvePlayer(); await flush();
  assert.deepEqual(b.calls.starts, []);
  assert.match(main.textContent, /Перевести видео/);
  b.close();
});

test('navigation recovers OK ownership when the remote omitted the preceding release', async () => {
  const b = boot();
  b.setActive(true); b.api.showVotPanel(true);
  b.keydown(13); await flush();
  assert.equal(b.calls.stops, 1);
  b.key(39); b.key(37);
  b.key(13); await flush();
  assert.deepEqual(b.calls.starts, ['test']);
  b.close();
});

test('the player switch turns translation on for this video and off again', async () => {
  const b = boot();
  b.config.enableVot = false;
  let stateEvents = 0;
  b.win.addEventListener('ytaf-vot-translation-state', () => stateEvents++);
  assert.equal(b.controls.toggle.isOn(), false);
  b.controls.toggle.toggle();
  assert.equal(b.config.enableVot, true);
  assert.equal(b.controls.toggle.isOn(), true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(b.calls.starts, ['test']);
  b.controls.toggle.toggle();
  assert.equal(b.config.enableVot, false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(b.calls.stops, 1);
  assert.equal(b.controls.toggle.isOn(), false);
  assert.ok(stateEvents >= 2, 'the switch icon is told about each change');
  assert.equal(b.win.document.querySelector('.ytaf-vot-root').style.display, 'none',
    'the switch does not open the translation panel');
  b.close();
});

test('the switch stops a translation started from the panel while new videos stay off', async () => {
  const b = boot();
  b.config.enableVot = false;
  b.setActive(true);
  assert.equal(b.controls.toggle.isOn(), true);
  b.controls.toggle.toggle();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(b.calls.stops, 1);
  assert.equal(b.config.enableVot, false);
  assert.equal(b.controls.toggle.isOn(), false);
  b.close();
});

test('the switch shows a stopped translation as off while new videos stay on; pressing it translates', async () => {
  const b = boot(); // Switched on for new videos, nothing running for this one.
  const row = () => b.rows().find((el) => el.textContent.startsWith('Перевод')).querySelector('.ytaf-vot-row-value');
  assert.equal(b.controls.toggle.isOn(), false);
  assert.equal(row().textContent, 'Выкл');
  b.controls.toggle.toggle();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(b.calls.starts, ['test']);
  assert.equal(b.config.enableVot, true);
  assert.equal(b.controls.toggle.isOn(), true);
  assert.equal(row().textContent, 'Вкл');
  b.setActive(false); // The translation stopped by itself (error, media reload).
  assert.equal(b.controls.toggle.isOn(), false);
  assert.equal(row().textContent, 'Выкл');
  b.close();
});

test('the bar button is the same switch: starting turns new videos on, stopping turns them off', async () => {
  const b = boot();
  b.config.enableVot = false;
  const main = b.win.document.querySelector('.ytaf-vot-seg--main');
  main.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(b.calls.starts, ['test']);
  assert.equal(b.config.enableVot, true);
  assert.equal(b.controls.toggle.isOn(), true);
  main.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(b.calls.stops, 1);
  assert.equal(b.config.enableVot, false);
  assert.equal(b.controls.toggle.isOn(), false);
  b.close();
});

test('the menu keeps the app settings reachable without the old player button', () => {
  const b = boot();
  let opened = 0;
  b.win.ytaf_showOptionsPanel = (show) => { assert.equal(show, true); opened++; };
  b.api.showVotPanel(true);
  const last = b.rows().at(-1);
  assert.equal(last.querySelector('.ytaf-vot-row-label').textContent, 'Настройки приложения');
  last.click();
  assert.equal(opened, 1);
  assert.equal(b.win.document.querySelector('.ytaf-vot-root').style.display, 'none');
  b.close();
});

test('the cursor over the menu owns OK and arrows, even when YouTube takes focus behind it', () => {
  const b = boot();
  const player = b.win.document.getElementById('player');
  let leaked = 0;
  player.addEventListener('keydown', () => leaked++);
  b.api.showVotPanel(true); b.key(40);
  // Cobalt reports plain moves; no mouseenter is needed to select the row.
  const row = b.rows()[2].querySelector('.ytaf-vot-row-label');
  row.dispatchEvent(new b.win.MouseEvent('mousemove', { bubbles: true }));
  assert.equal(b.selected(), 2);
  player.focus();
  b.key(40);
  assert.equal(b.selected(), 3);
  assert.equal(leaked, 0);
  assert.ok(b.rows()[3].contains(b.win.document.activeElement));
  b.close();
});

test('hiding the cursor does not hand the menu to YouTube; a move onto YouTube does', () => {
  const b = boot();
  const player = b.win.document.getElementById('player');
  b.api.showVotPanel(true); b.key(40);
  b.rows()[1].dispatchEvent(new b.win.MouseEvent('mousemove', { bubbles: true }));
  b.win.document.querySelector('.ytaf-vot-root').dispatchEvent(new b.win.MouseEvent('mouseleave'));
  b.win.document.body.dispatchEvent(new b.win.MouseEvent('mousemove', { bubbles: true }));
  b.key(40);
  assert.equal(b.selected(), 2);
  assert.equal(b.api.isVotUiFocused(), true);
  player.dispatchEvent(new b.win.MouseEvent('mousemove', { bubbles: true }));
  assert.equal(b.api.isVotUiFocused(), false);
  let nativeKeys = 0;
  player.addEventListener('keydown', () => nativeKeys++);
  b.key(40);
  assert.equal(nativeKeys, 1);
  b.close();
});

test('a resting, jittering cursor does not pull the selection back', () => {
  const b = boot();
  b.api.showVotPanel(true); b.key(40);
  const row = b.rows()[1];
  row.dispatchEvent(new b.win.MouseEvent('mousemove', { bubbles: true }));
  b.key(40); b.key(40);
  assert.equal(b.selected(), 3);
  row.querySelector('.ytaf-vot-row-value').dispatchEvent(new b.win.MouseEvent('mousemove', { bubbles: true }));
  assert.equal(b.selected(), 3);
  b.rows()[5].dispatchEvent(new b.win.MouseEvent('mousemove', { bubbles: true }));
  assert.equal(b.selected(), 5);
  b.close();
});

test('the wheel over the menu moves its selection and never reaches YouTube', async () => {
  const b = boot();
  let leaked = 0;
  b.win.document.addEventListener('wheel', () => leaked++);
  b.api.showVotPanel(true); b.key(40);
  const row = b.rows()[0];
  row.dispatchEvent(new b.win.MouseEvent('mousemove', { bubbles: true }));
  const wheel = (deltaY) => {
    const evt = new b.win.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
    row.dispatchEvent(evt);
    return evt;
  };
  assert.equal(wheel(100).defaultPrevented, true);
  assert.equal(b.selected(), 1);
  await new Promise(resolve => setTimeout(resolve, 100));
  wheel(100);
  assert.equal(b.selected(), 2);
  await new Promise(resolve => setTimeout(resolve, 100));
  wheel(-100);
  assert.equal(b.selected(), 1);
  assert.equal(leaked, 0);
  b.close();
});

test('every engine status reaches the progress badge while the panel stays closed', () => {
  const b = boot();
  b.status('loading');
  b.status('waiting', 'download 40%');
  b.status('playing');
  assert.deepEqual(b.progress, [['loading', undefined], ['waiting', 'download 40%'], ['playing', undefined]]);
  assert.equal(b.win.document.querySelector('.ytaf-vot-root')?.style.display ?? 'none', 'none');
  b.close();
});
