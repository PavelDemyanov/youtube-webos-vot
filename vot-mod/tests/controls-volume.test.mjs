import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { JSDOM } from 'jsdom';

function code(name) {
  return ts.transpileModule(
    fs.readFileSync(new URL(`../src/vot/${name}.ts`, import.meta.url), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020
      }
    }
  ).outputText;
}

function toggleStub() {
  const state = { on: false, toggles: 0 };
  return {
    state,
    isOn: () => state.on,
    toggle: () => {
      state.toggles++;
      state.on = !state.on;
    }
  };
}

test('translation entry is mounted beside Settings, survives controls replacement and never floats over video', async () => {
  const dom = new JSDOM(
    '<body><yt-focus-container idomkey="controls"><ytlr-player-actions-container><ytlr-button-renderer><button aria-label="Настройки">gear</button></ytlr-button-renderer></ytlr-player-actions-container></yt-focus-container></body>',
    { runScripts: 'outside-only' }
  );
  const w = dom.window;
  w.exports = {};
  w.require = () => ({ default: 'data:image/png;base64,test' });
  w.eval(code('controls-button'));
  let opened = 0;
  const toggle = toggleStub();
  const dispose = w.exports.installTranslationButton(() => opened++, toggle);
  let button = w.document.querySelector('.ytaf-vot-controls-button');
  assert.equal(button.textContent, '');
  assert.ok(button.querySelector('img'));
  assert.equal(
    button.parentElement.nextElementSibling.firstElementChild.getAttribute(
      'aria-label'
    ),
    'Перевод выключен'
  );
  assert.equal(button.parentElement.nextElementSibling.textContent, '');
  assert.equal(
    button.parentElement.nextElementSibling.nextElementSibling.tagName,
    'YTLR-BUTTON-RENDERER'
  );
  button.click();
  assert.equal(opened, 1);
  const gear = w.document.querySelector('[aria-label="Настройки"]');
  gear.focus();
  gear.dispatchEvent(
    new w.KeyboardEvent('keydown', { keyCode: 37, bubbles: true })
  );
  assert.equal(
    w.document.activeElement.getAttribute('aria-label'),
    'Перевод выключен'
  );
  w.document.activeElement.dispatchEvent(
    new w.KeyboardEvent('keydown', { keyCode: 37, bubbles: true })
  );
  assert.equal(w.document.activeElement, button);
  // A separate press: OK right after the click would be the same press.
  await new Promise((resolve) => setTimeout(resolve, 650));
  button.dispatchEvent(
    new w.KeyboardEvent('keydown', { keyCode: 13, bubbles: true })
  );
  assert.equal(opened, 2);
  assert.equal(w.document.activeElement, gear);
  button.focus();
  button.dispatchEvent(
    new w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true })
  );
  assert.equal(
    w.document.activeElement.getAttribute('aria-label'),
    'Перевод выключен'
  );
  w.document.activeElement.dispatchEvent(
    new w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true })
  );
  assert.equal(w.document.activeElement, gear);
  const controls = w.document.querySelector('yt-focus-container');
  controls.style.display = 'none';
  assert.ok(controls.contains(button));
  controls.innerHTML =
    '<ytlr-player-actions-container><button aria-label="Settings">gear</button></ytlr-player-actions-container>';
  w.dispatchEvent(new w.Event('ytaf-page-update'));
  button = w.document.querySelector('.ytaf-vot-controls-button');
  assert.equal(
    button.parentElement.nextElementSibling.nextElementSibling.getAttribute(
      'aria-label'
    ),
    'Settings'
  );
  w.dispatchEvent(new w.Event('ytaf-page-update'));
  assert.equal(
    w.document.querySelectorAll('.ytaf-vot-controls-button').length,
    2
  );
  dispose();
  assert.equal(w.document.querySelector('.ytaf-vot-controls-button'), null);
  w.close();
});

test('the menu returns native focus, the switch keeps it; Up/Down from a custom button reach YouTube once', () => {
  const dom = new JSDOM(
    '<body><ytlr-player-actions-container><button aria-label="Settings">gear</button></ytlr-player-actions-container></body>',
    { runScripts: 'outside-only' }
  );
  const w = dom.window;
  w.exports = {};
  w.require = () => ({ default: 'data:image/png;base64,test' });
  w.eval(code('controls-button'));
  const gear = w.document.querySelector('[aria-label="Settings"]');
  let appOpened = 0,
    translationOpened = 0;
  w.ytaf_showOptionsPanel = () => appOpened++;
  const toggle = toggleStub();
  const dispose = w.exports.installTranslationButton(() => {
    assert.equal(w.document.activeElement, gear);
    translationOpened++;
  }, toggle);
  const buttons = [...w.document.querySelectorAll('.ytaf-vot-controls-button')];
  buttons[1].focus();
  buttons[1].dispatchEvent(
    new w.KeyboardEvent('keydown', {
      keyCode: 13,
      bubbles: true,
      cancelable: true
    })
  );
  assert.equal(toggle.state.toggles, 1);
  assert.equal(appOpened, 0, 'the app settings are no longer opened from the player');
  assert.equal(w.document.activeElement, buttons[1]);
  buttons[0].focus();
  buttons[0].click();
  assert.equal(translationOpened, 1);
  const nativeKeys = [];
  gear.addEventListener('keydown', (event) => nativeKeys.push(event.keyCode));
  for (const keyCode of [38, 40]) {
    buttons[0].focus();
    buttons[0].dispatchEvent(
      new w.KeyboardEvent('keydown', {
        keyCode,
        bubbles: true,
        cancelable: true
      })
    );
    assert.equal(w.document.activeElement, gear);
  }
  assert.deepEqual(nativeKeys, [38, 40]);
  w.document.body.focus();
  w.dispatchEvent(new w.Event('ytaf-options-closed'));
  assert.equal(w.document.activeElement, gear);
  dispose();
  w.close();
});

test('focus redraw restores the same icons before the next frame without a timer or page event', async () => {
  const markup =
    '<button aria-label="Like">like</button><button aria-label="Dislike">dislike</button><ytlr-button-renderer><button aria-label="Settings">gear</button></ytlr-button-renderer>';
  const dom = new JSDOM(
    `<body><ytlr-player-actions-container>${markup}</ytlr-player-actions-container></body>`,
    { runScripts: 'outside-only', pretendToBeVisual: true }
  );
  const w = dom.window;
  w.exports = {};
  w.require = () => ({ default: 'data:image/png;base64,test' });
  w.eval(code('controls-button'));
  let opened = 0;
  const dispose = w.exports.installTranslationButton(
    () => opened++,
    toggleStub()
  );
  try {
    const host = w.document.querySelector('ytlr-player-actions-container');
    const originals = [...host.querySelectorAll('.ytaf-vot-controls-button')];
    const images = originals.map((button) => button.firstElementChild);
    for (let i = 0; i < 8; i++) {
      // Mimic YouTube reconciling the row when focus moves between native items.
      host.innerHTML = markup;
      const focused = host.querySelector(
        `[aria-label="${i % 2 ? 'Like' : 'Dislike'}"]`
      );
      focused.focus();
      await Promise.resolve(); // MutationObserver delivery, not the 1000ms fallback.
      assert.deepEqual(
        [...host.querySelectorAll('.ytaf-vot-controls-button')],
        originals
      );
      assert.equal(
        w.document.activeElement,
        focused,
        'repair must not steal native focus'
      );
      originals.forEach((button, index) =>
        assert.equal(button.firstElementChild, images[index])
      );
    }
    await new Promise((resolve) => w.requestAnimationFrame(resolve));
    assert.equal(host.querySelectorAll('.ytaf-vot-controls-button').length, 2);
    originals[0].click();
    assert.equal(opened, 1, 'reattaching does not duplicate click listeners');
    dispose();
    host.innerHTML = markup;
    await Promise.resolve();
    assert.equal(
      host.querySelector('.ytaf-vot-controls-button'),
      null,
      'disposed observer stays disconnected'
    );
  } finally {
    dispose();
    w.close();
  }
});

test('partial reconciliation repairs a missing icon and rebinds a replaced native Settings target', async () => {
  const dom = new JSDOM(
    '<body><ytlr-player-actions-container><ytlr-button-renderer><button aria-label="Settings">gear</button></ytlr-button-renderer></ytlr-player-actions-container></body>',
    { runScripts: 'outside-only' }
  );
  const w = dom.window;
  w.exports = {};
  w.require = () => ({ default: 'data:image/png;base64,test' });
  w.eval(code('controls-button'));
  const dispose = w.exports.installTranslationButton(() => {}, toggleStub());
  try {
    const buttons = [
      ...w.document.querySelectorAll('.ytaf-vot-controls-button')
    ];
    const image = buttons[0].firstElementChild;
    image.remove();
    const renderer = w.document.querySelector('ytlr-button-renderer');
    renderer.innerHTML = '<button aria-label="Settings">new gear</button>';
    await Promise.resolve();
    assert.equal(buttons[0].firstElementChild, image);
    const gear = renderer.firstElementChild;
    gear.focus();
    gear.dispatchEvent(
      new w.KeyboardEvent('keydown', { keyCode: 37, bubbles: true })
    );
    assert.equal(w.document.activeElement, buttons[1]);
    buttons[1].dispatchEvent(
      new w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true })
    );
    assert.equal(w.document.activeElement, gear);
  } finally {
    dispose();
    w.close();
  }
});

function mountSwitch(toggle = toggleStub()) {
  const dom = new JSDOM(
    '<body><ytlr-player-actions-container><ytlr-button-renderer><button aria-label="Settings">gear</button></ytlr-button-renderer></ytlr-player-actions-container></body>',
    { runScripts: 'outside-only' }
  );
  const w = dom.window;
  w.exports = {};
  w.require = (name) => ({ default: `data:${name}` });
  w.eval(code('controls-button'));
  const dispose = w.exports.installTranslationButton(() => {}, toggle);
  const button = w.document.querySelectorAll('.ytaf-vot-controls-button')[1];
  const key = (type, keyCode, init = {}) => {
    const event = new w.KeyboardEvent(type, {
      keyCode,
      bubbles: true,
      cancelable: true,
      ...init
    });
    w.document.activeElement.dispatchEvent(event);
    return event;
  };
  return { w, toggle, dispose, button, key, image: () => button.firstElementChild.getAttribute('src') };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('the switch starts off and shows the state it toggles to', async () => {
  const { w, toggle, dispose, button, image } = mountSwitch();
  try {
    assert.equal(image(), 'data:./translation-off.png');
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    button.dispatchEvent(new w.MouseEvent('click', { detail: 1, bubbles: true }));
    assert.equal(toggle.state.toggles, 1);
    assert.equal(image(), 'data:./translation-on.png');
    assert.equal(button.getAttribute('aria-label'), 'Перевод включён');
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    await pause(400);
    button.dispatchEvent(new w.MouseEvent('click', { detail: 1, bubbles: true }));
    assert.equal(toggle.state.toggles, 2);
    assert.equal(image(), 'data:./translation-off.png');
  } finally {
    dispose();
    w.close();
  }
});

test('one OK press toggles once: repeats, the synthesized click and the release are owned', async () => {
  const { w, toggle, dispose, button, key, image } = mountSwitch();
  try {
    const nativeKeys = [];
    w.addEventListener('keydown', (event) => nativeKeys.push(event.type));
    w.addEventListener('keyup', (event) => nativeKeys.push(event.type));
    button.focus();
    key('keydown', 13);
    key('keydown', 13, { repeat: true });
    key('keydown', 13);
    button.click(); // The click synthesized for the same press has detail 0.
    button.dispatchEvent(new w.Event('click', { bubbles: true })); // Cobalt's polyfill: no detail.
    const release = key('keyup', 13);
    assert.equal(toggle.state.toggles, 1);
    assert.equal(image(), 'data:./translation-on.png');
    assert.equal(release.defaultPrevented, true);
    assert.deepEqual(nativeKeys, []);
    assert.equal(w.document.activeElement, button);
    await pause(400);
    key('keydown', 13);
    key('keyup', 13);
    assert.equal(toggle.state.toggles, 2, 'a separate press toggles back');
  } finally {
    dispose();
    w.close();
  }
});

test('OK and a pointer click from the same Magic Remote press toggle once', () => {
  const { w, toggle, dispose, button, key } = mountSwitch();
  try {
    button.focus();
    key('keydown', 13);
    button.dispatchEvent(new w.MouseEvent('click', { detail: 1, bubbles: true }));
    key('keyup', 13);
    assert.equal(toggle.state.toggles, 1);
  } finally {
    dispose();
    w.close();
  }
});

test('a missing OK release does not block the next press', async () => {
  const { w, toggle, dispose, button, key } = mountSwitch();
  try {
    button.focus();
    key('keydown', 13);
    await new Promise((resolve) => setTimeout(resolve, 650));
    key('keydown', 13);
    assert.equal(toggle.state.toggles, 2);
  } finally {
    dispose();
    w.close();
  }
});

// YouTube's player beside our buttons: play/pause keeps the focus, the video
// area is not focusable. Everything YouTube would hear is recorded.
function mountPlayer() {
  const dom = new JSDOM(
    '<body><div id="video">video</div><ytlr-player-actions-container id="controls"><ytlr-button-renderer><button id="play" aria-label="Pause">pause</button></ytlr-button-renderer><ytlr-button-renderer><button aria-label="Settings">gear</button></ytlr-button-renderer></ytlr-player-actions-container></body>',
    { runScripts: 'outside-only' }
  );
  const w = dom.window;
  w.exports = {};
  w.require = (name) => ({ default: `data:${name}` });
  w.eval(code('controls-button'));
  const toggle = toggleStub();
  let menus = 0;
  const dispose = w.exports.installTranslationButton(() => menus++, toggle);
  const youtube = [];
  const types = ['keydown', 'keypress', 'keyup', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  for (const type of types) {
    w.addEventListener(type, (event) => youtube.push(event.type), true);
    w.document.addEventListener(type, (event) => youtube.push(event.type), true);
  }
  const [menu, button] = w.document.querySelectorAll('.ytaf-vot-controls-button');
  const play = w.document.getElementById('play');
  const gear = w.document.querySelector('[aria-label="Settings"]');
  const move = (target) => target.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true }));
  const key = (type, keyCode) => {
    const event = new w.KeyboardEvent(type, { keyCode, bubbles: true, cancelable: true });
    w.document.activeElement.dispatchEvent(event);
    return event;
  };
  const press = (target) => {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup'])
      target.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true }));
    target.dispatchEvent(new w.MouseEvent('click', { detail: 1, bubbles: true, cancelable: true }));
  };
  return { w, toggle, dispose, menu, button, play, gear, youtube, move, key, press, menus: () => menus };
}

test('OK with the cursor on the switch toggles it, not YouTube play/pause holding the focus', () => {
  const { w, toggle, dispose, button, play, youtube, move, key, press } = mountPlayer();
  try {
    play.focus();
    move(button);
    assert.equal(w.document.activeElement, button, 'the hovered switch takes the focus');
    play.focus(); // YouTube's focus manager takes it back.
    const down = key('keydown', 13);
    key('keypress', 13);
    press(button); // The same OK press as a pointer click.
    const up = key('keyup', 13);
    assert.equal(toggle.state.toggles, 1);
    assert.equal(down.defaultPrevented, true);
    assert.equal(up.defaultPrevented, true);
    assert.deepEqual(youtube, [], 'YouTube hears nothing of the press');
  } finally {
    dispose();
    w.close();
  }
});

test('a pointer press on our buttons never reaches YouTube, the click comes before or after OK', () => {
  const { w, toggle, dispose, menu, button, youtube, move, key, press, menus } = mountPlayer();
  try {
    move(button);
    press(button);
    key('keydown', 13);
    key('keyup', 13);
    assert.equal(toggle.state.toggles, 1, 'click then OK of one press toggles once');
    move(menu);
    press(menu);
    assert.equal(menus(), 1);
    assert.deepEqual(youtube, []);
  } finally {
    dispose();
    w.close();
  }
});

test('the menu button owns the OK release after it moved focus to native Settings', () => {
  const { w, dispose, menu, gear, youtube, key, menus } = mountPlayer();
  try {
    menu.focus();
    key('keydown', 13);
    assert.equal(menus(), 1);
    assert.equal(w.document.activeElement, gear);
    const up = key('keyup', 13);
    assert.equal(up.defaultPrevented, true);
    assert.deepEqual(youtube, []);
  } finally {
    dispose();
    w.close();
  }
});

test('leaving our button returns OK to YouTube; hiding the cursor does not', () => {
  const { w, toggle, dispose, button, play, gear, youtube, move, key } = mountPlayer();
  try {
    play.focus();
    move(button);
    move(w.document.getElementById('video'));
    assert.equal(w.document.activeElement, play, 'focus goes back to what YouTube had');
    key('keydown', 13);
    assert.equal(toggle.state.toggles, 0);
    assert.deepEqual(youtube, ['keydown', 'keydown']);
    move(button);
    move(gear);
    assert.equal(w.document.activeElement, gear, 'or to the native control under the cursor');
    move(button);
    move(w.document.body); // The cursor hides.
    play.focus();
    key('keydown', 13);
    assert.equal(toggle.state.toggles, 1, 'a hidden cursor still points at the switch');
    move(button);
    play.focus();
    key('keydown', 39); // The D-pad decides again.
    youtube.length = 0;
    key('keydown', 13);
    assert.equal(toggle.state.toggles, 1);
    assert.deepEqual(youtube, ['keydown', 'keydown']);
  } finally {
    dispose();
    w.close();
  }
});

test('OK goes to YouTube when it has hidden the controls under a resting cursor', () => {
  const { w, toggle, dispose, button, play, move, key } = mountPlayer();
  try {
    move(button);
    play.focus();
    w.document.getElementById('controls').style.opacity = '0';
    const down = key('keydown', 13);
    assert.equal(toggle.state.toggles, 0);
    assert.equal(down.defaultPrevented, false);
  } finally {
    dispose();
    w.close();
  }
});

test('the switch follows translation changes made elsewhere', () => {
  const toggle = toggleStub();
  const { w, dispose, image } = mountSwitch(toggle);
  try {
    toggle.state.on = true;
    w.dispatchEvent(new w.Event('ytaf-vot-translation-state'));
    assert.equal(image(), 'data:./translation-on.png');
    toggle.state.on = false;
    w.dispatchEvent(new w.Event('ytaf-vot-translation-state'));
    assert.equal(image(), 'data:./translation-off.png');
  } finally {
    dispose();
    w.close();
  }
});

class Media extends EventTarget {
  _volume = 0.8;
  _muted = false;
  get volume() {
    return this._volume;
  }
  set volume(value) {
    this._volume = value;
    this.dispatchEvent(new Event('volumechange'));
  }
  get muted() {
    return this._muted;
  }
  set muted(value) {
    this._muted = value;
    this.dispatchEvent(new Event('volumechange'));
  }
}

function audio() {
  const exports = {};
  const timers = new Set();
  new Function(
    'exports',
    'setInterval',
    'clearInterval',
    code('original-volume')
  )(
    exports,
    (fn) => {
      timers.add(fn);
      return fn;
    },
    (fn) => timers.delete(fn)
  );
  let current = new Media();
  let volume = 80;
  const player = {
    getVolume: () => volume,
    setVolume: (v) => {
      volume = v;
      current.volume = v / 100;
    }
  };
  const guard = new exports.OriginalVolume(
    () => current,
    () => player
  );
  return {
    guard,
    timers,
    player,
    media: () => current,
    setMedia: (media) => {
      current = media;
    },
    reset: () => {
      volume = 100;
      current.volume = 1;
    },
    volume: () => volume
  };
}

test('YouTube automatic volume reset is corrected without changing the selected video level', () => {
  const b = audio();
  b.guard.start(0.15);
  assert.equal(b.media().volume, 0.15);
  b.reset();
  assert.equal(b.volume(), 15);
  assert.equal(b.media().volume, 0.15);
  b.guard.setLevel(0.4);
  assert.equal(b.volume(), 40);
  b.guard.stop();
  assert.equal(b.media().volume, 0.8);
  assert.equal(b.volume(), 80);
  assert.equal(b.timers.size, 0);
});

test('audio-track media replacement is rebound; zero mutes only YouTube and is reversible', () => {
  const b = audio();
  const previous = b.media();
  b.guard.start(0.15);
  b.setMedia(new Media());
  b.guard.refresh();
  assert.equal(previous.volume, 0.8);
  assert.equal(b.media().volume, 0.15);
  b.guard.setLevel(0);
  assert.equal(b.media().muted, true);
  assert.equal(b.volume(), 0);
  b.reset();
  assert.equal(b.media().volume, 0);
  assert.equal(b.media().muted, true);
  b.guard.setLevel(0.3);
  assert.equal(b.media().muted, false);
  assert.equal(b.media().volume, 0.3);
  b.guard.stop();
  assert.equal(b.media().volume, 0.8);
  assert.equal(b.media().muted, false);
});

test('missing or failing player volume API does not stop translation volume control', () => {
  const b = audio();
  b.player.getVolume = () => {
    throw Error('player rebuilding');
  };
  b.player.setVolume = () => {
    throw Error('player rebuilding');
  };
  b.guard.start(0.15);
  b.guard.setLevel(0);
  assert.equal(b.media().muted, true);
  b.guard.stop();
  assert.equal(b.media().volume, 0.8);
  assert.equal(b.media().muted, false);
});
