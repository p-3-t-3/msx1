'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { context, root } = require('./helpers.cjs');

test('Normal cartridges map headers, mirror short images and protect BASIC-only ROMs', () => {
  const { MsxCartridge } = context();
  const rom = new Uint8Array(16384).fill(0xFF);
  rom.set([65, 66, 16, 64, 0, 0, 0, 0, 0, 0]);
  let cart = new MsxCartridge(rom);
  assert.equal(cart.base, 0x4000);
  assert.equal(cart.read(0x4000), 65);
  assert.equal(cart.read(0x8000), 65);
  cart.write(0x4000, 0);
  assert.equal(cart.read(0x4000), 65);
  rom.set([65, 66, 0, 0, 0, 0, 0, 0, 0, 128]);
  cart = new MsxCartridge(rom);
  assert.equal(cart.base, 0x8000);
  assert.equal(cart.read(0x4000), 255);
  assert.equal(cart.read(0x8000), 65);
});

test('all four MegaROM mappers switch independent windows and reset their banks', () => {
  const { MsxCartridge } = context();
  for (const [mapper, unit, address, windowAddress] of [
    ['ASCII8', 8192, 0x6800, 0x6000],
    ['ASCII16', 16384, 0x7000, 0x8000],
    ['Konami', 8192, 0x8000, 0x8000],
    ['KonamiSCC', 8192, 0xB000, 0xA000]
  ]) {
    const rom = new Uint8Array(unit * 8);
    for (let bank = 0; bank < 8; bank++) rom.fill(bank, bank * unit, (bank + 1) * unit);
    const cart = new MsxCartridge(rom, 'banks.rom', mapper);
    const original = cart.read(windowAddress);
    cart.write(address, 7);
    assert.equal(cart.read(windowAddress), 7, mapper);
    assert.equal(cart.read(0x4000), 0, mapper);
    cart.reset();
    assert.equal(cart.read(windowAddress), original);
  }
});

test('SCC registers overlay ROM only when selected; mapper hints and errors are explicit', () => {
  const { MsxCartridge, MsxMemory } = context();
  const cart = new MsxCartridge(new Uint8Array(128 * 1024), 'test [K5].rom');
  assert.equal(cart.mapper, 'KonamiSCC');
  cart.write(0x9000, 0x3F); cart.write(0x9800, 0xA5);
  assert.equal(cart.read(0x9900), 0xA5);
  cart.write(0x9000, 0);
  assert.equal(cart.read(0x9800), 0);
  const m = new MsxMemory(); m.cartridge = cart;
  assert.throws(() => m.loadCartridge(new Uint8Array(1), 'bad.rom'), /Velikost/);
  assert.equal(m.cartridge, cart);
  assert.throws(() => new MsxCartridge(new Uint8Array(128 * 1024), 'large.rom', 'Normal'), /64 KiB/);
  assert.throws(() => new MsxCartridge(new Uint8Array(9000), 'odd.rom', 'ASCII8'), /celé banky/);
  assert.throws(() => new MsxCartridge(new Uint8Array(8192), 'bad.rom', 'Other'), /Neznámý/);
  const rom = new Uint8Array(128 * 1024);
  rom.set([0x32, 0, 0x60, 0x32, 0, 0x68, 0x32, 0, 0x70, 0x32, 0, 0x78]);
  assert.equal(MsxCartridge.detect(rom), 'ASCII8');
  assert.equal(MsxCartridge.hint('Game [ascii16].rom'), 'ASCII16');
});

test('AY produces a pitched waveform, silence, repeatable noise and envelope shapes', () => {
  const { AY8910 } = context();
  const ay = new AY8910();
  const out = new Float32Array(48000);
  ay.render(out, 48000);
  assert.ok(out.every(value => value === 0));
  ay.setRegister(0, 254); ay.setRegister(1, 0); ay.setRegister(7, 0x3E); ay.setRegister(8, 15);
  ay.render(out, 48000);
  let rising = 0;
  for (let i = 1; i < out.length; i++) if (out[i - 1] < 0 && out[i] > 0) rising++;
  assert.ok(Math.abs(rising - 440) <= 2, `Expected ~440 Hz, got ${rising}`);
  assert.ok(out.every(Number.isFinite));
  ay.setRegister(8, 0); ay.render(out, 48000);
  assert.ok(out.every(value => value === 0));
  for (let shape = 0; shape < 16; shape++) {
    ay.setRegister(13, shape);
    const attack = !!(shape & 4);
    assert.equal(ay.envLevel, attack ? 0 : 15);
    for (let i = 0; i < 16; i++) ay.advanceEnvelope();
    if (!(shape & 8)) assert.equal(ay.envLevel, 0);
    else if (shape & 1) assert.equal(ay.envHolding, true);
    else assert.equal(ay.envHolding, false);
    assert.ok(ay.envLevel >= 0 && ay.envLevel <= 15);
  }
  function noise() {
    ay.reset(); ay.setRegister(7, 0x37); ay.setRegister(6, 16); ay.setRegister(8, 15);
    const block = new Float32Array(1024); ay.render(block, 48000); return block;
  }
  assert.deepEqual(noise(), noise());
});

test('AudioWorklet processes writes, freezes output, and restores exact oscillator state', () => {
  const messages = [];
  class AudioWorkletProcessor { constructor() { this.port = { postMessage: m => messages.push(m) }; } }
  let Processor;
  const s = context({ AudioWorkletProcessor, sampleRate: 48000, registerProcessor: (name, value) => { Processor = value; } });
  const code = fs.readFileSync(path.join(root, 'src/audio/AYWorklet.js'), 'utf8').replace("import './AY8910.js';", '');
  vm.runInContext(code, s);
  const processor = new Processor();
  const send = data => processor.port.onmessage({ data });
  const out = new Float32Array(128);
  for (const [reg, value] of [[0, 254], [7, 0x3E], [8, 15]]) send({ type: 'write', reg, value });
  send({ type: 'enabled', value: true }); processor.process([], [[out]]);
  assert.ok(out.some(value => value !== 0));
  send({ type: 'enabled', value: false });
  const phase = processor.psg.tonePhase[0];
  processor.process([], [[out]]);
  assert.ok(out.every(value => value === 0));
  assert.equal(processor.psg.tonePhase[0], phase);
  send({ type: 'capture', requestId: 7 });
  assert.equal(messages[0].requestId, 7);
  const saved = messages[0].state;
  const expectedPsg = new s.AY8910(); expectedPsg.setState(saved);
  const expected = new Float32Array(128); expectedPsg.render(expected, 48000);
  // Restoring the full state must not restart the envelope or noise generator.
  send({ type: 'write', reg: 8, value: 0 });
  send({ type: 'reset', state: saved });
  send({ type: 'enabled', value: true });
  processor.process([], [[out]]);
  assert.deepEqual(out, expected);
});
