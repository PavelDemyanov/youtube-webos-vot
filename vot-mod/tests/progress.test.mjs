import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { JSDOM } from 'jsdom';
import { createProgress } from '../src/vot/progress-core.js';

// --- the scale ---

test('a full preparation only grows and reaches 100 only when it plays', () => {
  const p = createProgress();
  const seen = [];
  let now = 0;
  const step = (status, message = '', ms = 1000) => {
    now += ms;
    p.report(status, message, now);
    seen.push(p.value(now));
  };
  assert.equal(p.value(0), null);
  step('loading');
  for (let i = 0; i <= 99; i += 11) step('waiting', `download ${i}%`);
  const downloaded = seen.at(-1);
  for (let i = 1; i <= 3; i++) step('waiting', `upload ${i}/3`);
  const uploaded = seen.at(-1);
  for (let left = 59; left >= 0; left--) step('waiting', `~${left}s`);
  const processed = seen.at(-1);
  for (let i = 0; i < 60; i++) step('retrying');
  step('waiting', 'standard voice');
  step('loading');
  step('loading', '', 60_000);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1], `${seen[i - 1]} -> ${seen[i]}`);
  assert.ok(downloaded > 30 && downloaded < 50, `download ${downloaded}`);
  assert.ok(uploaded > downloaded && uploaded < 60, `upload ${uploaded}`);
  assert.equal(processed, 95);
  assert.equal(seen.at(-1), 98);
  step('playing');
  assert.equal(seen.at(-1), 100);
});

test('a countdown alone fills the scale evenly, and a longer estimate does not step back', () => {
  const p = createProgress();
  p.report('loading', '', 0);
  for (let left = 99; left >= 50; left--) p.report('waiting', `~${left}s`, 0);
  const half = p.value(0);
  assert.ok(half >= 45 && half <= 50, String(half));
  p.report('waiting', '~200s', 0);
  assert.equal(p.value(0), half);
  for (let left = 199; left >= 100; left--) p.report('waiting', `~${left}s`, 0);
  assert.ok(p.value(0) > half && p.value(0) < 95);
});

test('the audio request after a countdown still moves the number', () => {
  const p = createProgress();
  p.report('loading', '', 0);
  for (let left = 9; left >= 2; left--) p.report('waiting', `~${left}s`, 0);
  const before = p.value(0);
  assert.ok(before > 45);
  p.report('waiting', 'download 50%', 0);
  assert.ok(p.value(0) > before);
  assert.ok(p.value(0) < 95);
});

test('a server restart keeps the progress, a new start and a stop reset it', () => {
  const p = createProgress();
  p.report('loading', '', 0);
  p.report('waiting', 'download 90%', 0);
  const before = p.value(0);
  p.report('idle', '', 0);
  assert.equal(p.value(0), null);
  p.report('loading', 'restart', 0);
  p.report('idle', '', 0);
  p.report('loading', 'restart', 0);
  assert.equal(p.value(0), before);
  p.report('idle', '', 0);
  p.report('loading', '', 0);
  assert.equal(p.value(0), 0);
  p.report('error', 'x', 0);
  assert.equal(p.value(0), null);
  p.report('playing', '', 0);
  assert.equal(p.value(0), null, 'playing without a preparation is not a finish');
});

// --- the badge ---

function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://www.youtube.com/tv', runScripts: 'outside-only' });
  const win = dom.window;
  let now = 1000;
  let nextId = 1;
  const timers = new Map();
  const add = (every) => (fn, ms = 0) => {
    timers.set(nextId, { fn, at: now + ms, every: every ? ms : 0 });
    return nextId++;
  };
  win.setTimeout = add(false);
  win.setInterval = add(true);
  win.clearTimeout = win.clearInterval = (id) => { timers.delete(id); };
  win.Date.now = () => now;
  const run = (ms) => {
    const end = now + ms;
    for (;;) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, timer] = next;
      now = timer.at;
      if (timer.every) timer.at += timer.every;
      else timers.delete(id);
      timer.fn();
    }
    now = end;
  };
  win.exports = {};
  win.require = (name) => {
    assert.equal(name, './progress-core');
    return { createProgress };
  };
  const source = fs.readFileSync(new URL('../src/vot/progress-badge.ts', import.meta.url), 'utf8');
  win.eval(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText);
  const el = () => win.document.querySelector('.ytaf-vot-progress');
  const has = (name) => el().classList.contains(`ytaf-vot-progress--${name}`);
  return {
    win, run, el, has, timers,
    status: win.exports.showTranslationProgress,
    text: () => el().querySelector('.ytaf-vot-progress-digits').textContent,
    visible: () => !!el() && el().style.display === 'block' && !has('hidden')
  };
}

test('a slow translation shows the percentage, turns green at 100% and fades away', () => {
  const b = boot();
  b.status('idle');
  b.status('loading');
  b.run(700);
  assert.equal(b.el(), null, 'nothing yet: the translation may start at once');
  b.run(200);
  assert.ok(b.visible());
  b.status('waiting', 'download 50%');
  assert.equal(b.text(), '19%');
  assert.equal(b.has('done'), false);
  b.status('playing');
  assert.equal(b.text(), '100%');
  assert.ok(b.visible() && b.has('done'));
  b.run(850);
  assert.ok(b.visible(), 'the green 100% can be read');
  b.run(100);
  assert.ok(b.has('hidden') && b.has('done'), 'fades out while green');
  assert.equal(b.el().style.display, 'block');
  b.run(1400);
  assert.equal(b.el().style.display, 'none');
  assert.equal(b.timers.size, 0, 'no timers are left behind');
});

test('an immediate start shows nothing', () => {
  const b = boot();
  b.status('loading');
  b.run(400);
  b.status('playing');
  b.run(5000);
  assert.equal(b.el(), null);
  assert.equal(b.timers.size, 0);
});

test('a stop or an error fades the number out without green', () => {
  for (const status of ['idle', 'error']) {
    const b = boot();
    b.status('loading');
    b.run(1000);
    assert.ok(b.visible());
    b.status(status);
    b.run(350);
    assert.ok(b.has('hidden') && !b.has('done'));
    b.run(300);
    assert.equal(b.el().style.display, 'none');
    assert.equal(b.timers.size, 0);
  }
});

test('the idle between two starts does not blink, and the next video resets the green', () => {
  const b = boot();
  b.status('loading');
  b.run(1000);
  b.status('waiting', 'download 80%');
  const before = b.text();
  b.status('idle');
  b.status('loading', 'restart');
  b.run(1000);
  assert.ok(b.visible());
  assert.equal(b.text(), before);
  b.status('playing');
  b.run(500);
  b.status('idle');
  b.status('loading');
  assert.ok(b.has('done'), 'the finish is not interrupted at once');
  b.run(900);
  assert.ok(b.visible() && !b.has('done'));
  assert.match(b.text(), /^\d%$/);
});

test('the badge stays below the optional clock', () => {
  const b = boot();
  const clock = b.win.document.createElement('div');
  clock.className = 'webOs-watch';
  clock.getBoundingClientRect = () => ({ height: 40, bottom: 56 });
  b.win.document.body.appendChild(clock);
  b.status('loading');
  b.run(1000);
  assert.equal(b.el().style.marginTop, '56px');
});
