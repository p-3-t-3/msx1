'use strict';

// Tests the actual UI script with simulated DOM/storage/audio host APIs.
// This checks behavior; layout and real browser audio still require browser QA.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { context, frames, root } = require('./helpers.cjs');

function shell(options = {}) {
  class Target {
    constructor(id) {
      this.id = id; this.events = {}; this.value = ''; this.dataset = {};
      this.style = {}; this.attributes = {}; this.textContent = ''; this.open = false;
      this.clientWidth = 800; this.classes = new Set();
      this.classList = {
        add: name => this.classes.add(name), remove: name => this.classes.delete(name),
        contains: name => this.classes.has(name),
        toggle: (name, force) => { const next = force ?? !this.classes.has(name); if (next) this.classes.add(name); else this.classes.delete(name); return next; }
      };
    }
    addEventListener(name, callback) { (this.events[name] ??= []).push(callback); }
    dispatch(name, extra = {}) { for (const callback of this.events[name] || []) callback({ target: this, preventDefault() {}, ...extra }); }
    setAttribute(name, value) { this.attributes[name] = value; }
    closest() { return ['mapper', 'btn-help', 'btn-sound'].includes(this.id); }
    focus() { document.activeElement = this; }
    getContext() { return { createImageData: () => ({ data: new Uint8ClampedArray(256 * 192 * 4) }), putImageData() {}, clearRect() {}, fillRect() {} }; }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatch('close'); }
  }
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const elements = new Map(Array.from(html.matchAll(/\bid="([^"]+)"/g), match => [match[1], new Target(match[1])]));
  elements.get('mapper').value = 'Auto';
  const document = new Target('document');
  document.hidden = false;
  document.getElementById = id => {
    assert.ok(elements.has(id), `UI requested unknown element ${id}`);
    return elements.get(id);
  };
  document.querySelectorAll = () => [];
  const storage = options.storage || new Map();
  const windowTarget = new Target('window');
  const callbacks = [];
  class Audio {
    constructor(psg) { this.enabled = false; this.psg = psg; }
    async setEnabled(value) { this.enabled = value; }
    async captureState() { return options.captureState ? options.captureState(this.psg) : this.psg.getState(); }
    reset() {}
  }
  const downloads = [];
  const s = context({
    document, AYAudio: Audio, location: { search: options.search || '' }, URLSearchParams, Blob,
    URL: { createObjectURL: blob => { downloads.push(blob); return 'blob:test'; }, revokeObjectURL() {} },
    setTimeout: callback => { callback(); return 0; },
    btoa: text => Buffer.from(text, 'binary').toString('base64'),
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { if (options.noStorage) throw new Error('Storage unavailable'); storage.set(key, value); },
      removeItem: key => storage.delete(key)
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    ResizeObserver: class { observe() {} },
    requestAnimationFrame: callback => { callbacks.push(callback); },
    addEventListener: windowTarget.addEventListener.bind(windowTarget),
    innerWidth: 1360, innerHeight: 900,
    fetch: options.fetch || (() => { throw new Error('Unexpected fetch'); })
  });
  document.body = { appendChild() {} };
  document.createElement = () => ({ click() {}, remove() {} });
  vm.runInContext(fs.readFileSync(path.join(root, 'src/machine/DemoRom.js'), 'utf8'), s);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/ui/app.js'), 'utf8'), s);
  const $ = id => elements.get(id);
  return { s, $, storage, document, windowTarget, callbacks, downloads };
}

test('UI demo insertion, pause, reset, media persistence, restore, and eject', () => {
  const { s, $, storage } = shell();
  assert.equal(s.msx.machine.memory.cartridge, null);
  $('btn-demo').dispatch('click');
  assert.equal(s.msx.machine.memory.cartridge.name, 'diagnostic.rom');
  assert.equal($('cart-eject').disabled, false);
  assert.equal($('mapper').value, 'Normal');
  assert.ok(storage.has('msx1.cartridge.v1'));
  frames(s.msx.machine, 220);
  $('btn-pause').dispatch('click');
  assert.equal(s.msx.paused, true);
  $('btn-reset').dispatch('click');
  assert.equal(s.msx.paused, false);
  assert.equal(s.msx.machine.totalFrames, 0);
  assert.equal(s.msx.machine.memory.cartridge.name, 'diagnostic.rom');
  const restored = shell({ storage });
  assert.equal(restored.s.msx.machine.memory.cartridge.name, 'diagnostic.rom');
  restored.$('cart-eject').dispatch('click');
  assert.equal(restored.s.msx.machine.memory.cartridge, null);
  assert.equal(restored.$('cart-eject').disabled, true);
  assert.equal(storage.has('msx1.cartridge.v1'), false);
});

test('failed file and mapper changes retain the currently running cartridge', async () => {
  const { s, $ } = shell();
  $('btn-demo').dispatch('click');
  const cart = s.msx.machine.memory.cartridge;
  $('cart-file').files = [{ name: 'bad.rom', size: 1, arrayBuffer: async () => new Uint8Array(1).buffer }];
  $('cart-file').dispatch('change');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.msx.machine.memory.cartridge, cart);
  assert.match($('status').textContent, /Velikost/);
  $('mapper').value = 'Unknown'; $('mapper').dispatch('change');
  assert.equal(s.msx.machine.memory.cartridge, cart);
  assert.equal($('mapper').value, 'Normal');
});

test('unavailable storage and corrupt saved media leave a usable C-BIOS machine', () => {
  const storage = new Map([['msx1.cartridge.v1', '{broken']]);
  const { s, $ } = shell({ storage, noStorage: true });
  assert.equal(s.msx.machine.memory.cartridge, null);
  assert.equal(storage.has('msx1.cartridge.v1'), false);
  $('btn-demo').dispatch('click');
  assert.equal(s.msx.machine.memory.cartridge.name, 'diagnostic.rom');
  assert.match($('status').textContent, /úložiště prohlížeče nedostupné/);
});

test('keyboard controls release on focus loss, pause, visibility changes, and modal help', () => {
  const { s, $, windowTarget, document } = shell();
  const key = { code: 'ArrowLeft', target: $('screen') };
  windowTarget.dispatch('keydown', key);
  assert.equal(s.msx.machine.keyboard.readRow(8), 0xEF);
  windowTarget.dispatch('blur');
  assert.equal(s.msx.machine.keyboard.readRow(8), 0xFF);
  windowTarget.dispatch('keydown', key); $('btn-pause').dispatch('click');
  assert.equal(s.msx.machine.keyboard.readRow(8), 0xFF);
  windowTarget.dispatch('keydown', key);
  assert.equal(s.msx.machine.keyboard.readRow(8), 0xFF);
  $('btn-pause').dispatch('click');
  $('btn-help').dispatch('click'); windowTarget.dispatch('keydown', key);
  assert.equal(s.msx.machine.keyboard.readRow(8), 0xFF);
  $('help-close').dispatch('click');
  windowTarget.dispatch('keydown', key); document.hidden = true;
  document.dispatch('visibilitychange');
  assert.equal(s.msx.machine.keyboard.readRow(8), 0xFF);
});

test('sound is on but silent until the first gesture; toggling returns focus to the screen', () => {
  const { s, $, windowTarget, document } = shell();
  assert.equal($('btn-sound').attributes['aria-pressed'], 'true');
  assert.equal(s.msx.machine.audio.enabled, false);
  windowTarget.dispatch('pointerdown', { target: $('screen') });
  assert.equal(s.msx.machine.audio.enabled, true);
  $('btn-sound').focus();
  $('btn-sound').dispatch('click');
  assert.equal(document.activeElement, $('screen'));
  assert.equal($('btn-sound').attributes['aria-pressed'], 'false');
  assert.match($('btn-sound').textContent, /🔇 ZVUK/);
  $('btn-sound').dispatch('click');
  assert.equal($('btn-sound').attributes['aria-pressed'], 'true');
  windowTarget.dispatch('keydown', { code: 'Space', target: document.activeElement });
  assert.equal(s.msx.machine.keyboard.readRow(8) & 1, 0);
  assert.equal(s.msx.machine.audio.enabled, true);
  assert.match($('btn-sound').textContent, /🔊 ZVUK/);
});

test('URL cartridges allow basenames, reject paths, and tolerate fetch errors', async () => {
  let fetched;
  const rom = fs.readFileSync(path.join(root, 'carts/diagnostic.rom'));
  const valid = shell({ search: '?cart=diagnostic', fetch: async name => {
    fetched = name;
    return { ok: true, headers: { get: () => String(rom.length) }, arrayBuffer: async () => Uint8Array.from(rom).buffer };
  } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetched, 'carts/diagnostic.rom');
  assert.equal(valid.s.msx.machine.memory.cartridge.name, 'diagnostic.rom');
  const invalid = shell({ search: '?CART=..%2Fsecret' });
  assert.match(invalid.$('status').textContent, /jen název souboru/);
  const missing = shell({ search: '?CART=missing', fetch: async () => ({ ok: false, status: 404 }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(missing.s.msx.machine.memory.cartridge, null);
  assert.match(missing.$('status').textContent, /404/);
});

test('URL BIOS loads from private/bios and CART falls back to private/carts', async () => {
  const rom = fs.readFileSync(path.join(root, 'carts/diagnostic.rom'));
  const bios = new Uint8Array(0x8000).fill(0xC9);
  const fetched = [];
  const files = { 'private/bios/mine.bin': bios, 'private/carts/game.rom': rom };
  const { s, $ } = shell({ search: '?BIOS=mine.bin&CART=game', fetch: async name => {
    fetched.push(name);
    const data = files[name];
    return data ? { ok: true, headers: { get: () => String(data.length) }, arrayBuffer: async () => Uint8Array.from(data).buffer }
      : { ok: false, status: 404 };
  } });
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fetched, ['private/bios/mine.bin', 'carts/game.rom', 'private/carts/game.rom']);
  assert.equal(s.msx.machine.memory.customBios, true);
  assert.equal(s.msx.machine.memory.biosName, 'mine.bin');
  assert.equal(s.msx.machine.memory.cartridge.name, 'game.rom');
  const bad = shell({ search: '?BIOS=..%2Fx.bin' });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(bad.$('status').textContent, /BIOS musí být jen název souboru/);
});

test('frame scheduler advances PAL time independently of display refresh rate', () => {
  for (const hz of [60, 144]) {
    const { s, callbacks } = shell();
    for (let i = 0; i <= hz; i++) callbacks.shift()(i * 1000 / hz);
    assert.ok(Math.abs(s.msx.machine.totalFrames - 51) <= 1, `${hz} Hz refresh`);
  }
});

test('BIOS controls validate files, reset with the selected dump and restore C-BIOS', async () => {
  const { s, $, storage } = shell();
  $('btn-demo').dispatch('click');
  frames(s.msx.machine, 220);
  const cart = s.msx.machine.memory.cartridge;
  const counter = s.msx.machine.totalFrames;
  $('bios-file').files = [{ name: 'bad.rom', size: 5 }];
  $('bios-file').dispatch('change');
  assert.equal(s.msx.machine.totalFrames, counter);
  assert.equal(s.msx.machine.memory.customBios, false);
  const rom = new Uint8Array(32768).fill(0xA5);
  $('bios-file').files = [{ name: 'personal.rom', size: rom.length, arrayBuffer: async () => rom.buffer }];
  $('bios-file').dispatch('change');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.msx.machine.totalFrames, 0);
  assert.equal(s.msx.machine.memory.cartridge, cart);
  assert.equal($('bios-name').textContent, 'personal.rom');
  assert.equal($('btn-bios-default').disabled, false);
  assert.equal(s.msx.machine.memory.bios[0], 0xA5);
  assert.deepEqual(Array.from(storage.keys()), ['msx1.cartridge.v1']);
  $('btn-bios-default').dispatch('click');
  assert.equal(s.msx.machine.memory.customBios, false);
  assert.equal(s.msx.machine.memory.bios[0], 0xF3);
  assert.equal($('btn-bios-default').disabled, true);
});

test('UI snapshots download and restore paused execution; invalid imports retain state', async () => {
  const { s, $, downloads } = shell();
  $('btn-demo').dispatch('click'); frames(s.msx.machine, 220);
  $('btn-pause').dispatch('click');
  const before = s.msx.machine.cpu.getState().pc;
  $('btn-snap-save').dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(downloads.length, 1);
  const bytes = await downloads[0].arrayBuffer();
  assert.equal(s.MsxSnapshot.parse(bytes).paused, true);
  $('btn-reset').dispatch('click');
  $('snapshot-file').files = [{ name: 'saved.esnap', size: bytes.byteLength, arrayBuffer: async () => bytes }];
  $('snapshot-file').dispatch('change');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.msx.paused, true);
  assert.equal(s.msx.machine.cpu.getState().pc, before);
  assert.equal(s.msx.machine.totalFrames, 220);
  $('snapshot-file').files = [{ name: 'bad.esnap', size: 1, arrayBuffer: async () => new Uint8Array(1).buffer }];
  $('snapshot-file').dispatch('change');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.msx.machine.cpu.getState().pc, before);
  assert.equal(s.msx.machine.totalFrames, 220);
});

test('reset during an audio-state capture cancels the stale snapshot download', async () => {
  let finishCapture;
  const { s, $, downloads } = shell({ captureState: psg => new Promise(resolve => { finishCapture = () => resolve(psg.getState()); }) });
  $('btn-demo').dispatch('click'); frames(s.msx.machine, 220);
  $('btn-snap-save').dispatch('click');
  $('btn-reset').dispatch('click');
  finishCapture();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(downloads.length, 0);
  assert.equal(s.msx.machine.totalFrames, 0);
  assert.equal($('btn-snap-save').disabled, false);
});

test('keyboard-only mode leaves the keyboard active and releases joystick keys', () => {
  const { s, $, windowTarget } = shell();
  const key = { code: 'Space', target: $('screen') };
  windowTarget.dispatch('keydown', key);
  assert.equal(s.msx.machine.joystick.read(0x0F) & 16, 0);
  $('joystick-keys').value = 'keyboard'; $('joystick-keys').dispatch('change');
  windowTarget.dispatch('keydown', key);
  assert.equal(s.msx.machine.joystick.read(0x0F), 255);
  assert.equal(s.msx.machine.keyboard.readRow(8) & 1, 0);
});
