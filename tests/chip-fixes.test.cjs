'use strict';

// AY-3-8910 and TMS9918A behaviour ported from the picoM8 fixes:
// measured DAC table, register reset, port B input, ultrasonic tones held
// high, box-filtered tones, averaged noise and envelope at small periods,
// Graphics II masks and the TMS9918A status/control details.

const test = require('node:test');
const assert = require('node:assert/strict');
const { context } = require('./helpers.cjs');

const RATE = 48000;
const mean = buffer => buffer.reduce((sum, value) => sum + value, 0) / buffer.length;
const near = (actual, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`);

test('AY: measured DAC table', () => {
  const { AY8910 } = context();
  assert.deepEqual(Array.from(AY8910.LEVELS),
    [0, 20, 30, 43, 63, 93, 132, 220, 259, 420, 598, 764, 1009, 1301, 1650, 2048]);
});

test('AY: reset clears every register, port B input reads FFh', () => {
  const { AY8910 } = context();
  const ay = new AY8910();
  ay.setRegister(7, 0xFF); ay.setRegister(15, 0x12);
  ay.reset();
  assert.ok(ay.regs.every(value => value === 0));
  ay.setRegister(15, 0x40);                // latch, but port B is an input
  ay.select(15);
  assert.equal(ay.read(), 0xFF);
  ay.setRegister(7, 0x80);                 // port B output: reads the latch
  assert.equal(ay.read(), 0x40);
});

test('AY: port A reader sees the port B pins, not the latch', () => {
  const { AY8910 } = context();
  const ay = new AY8910();
  let seen = null;
  ay.readPortA = pins => { seen = pins; return 0x3F; };
  ay.setRegister(15, 0x40);
  ay.select(14);
  assert.equal(ay.read(), 0x3F);
  assert.equal(seen, 0xFF);                // port B input: pins float high
  ay.setRegister(7, 0x80);
  ay.select(14); ay.read();
  assert.equal(seen, 0x40);
});

test('AY: ultrasonic tone is held high (volume sample playback)', () => {
  const { AY8910 } = context();
  const ay = new AY8910();
  ay.setRegister(0, 1);                    // period 1: 112 kHz
  ay.setRegister(7, 0x3E);                 // tone A on, noise off
  ay.setRegister(8, 15);
  const out = new Float32Array(256);
  ay.render(out, RATE);
  // A high, B and C (volume 0) contribute nothing.
  assert.ok(out.every(value => Math.abs(value - 2048 / 24576) < 1e-6), `got ${out[0]}`);
  ay.setRegister(8, 9);
  ay.render(out, RATE);
  near(out[0], 420 / 24576);
});

test('AY: tone is box-filtered (period 8 averages out, no false tone)', () => {
  const { AY8910 } = context();
  const ay = new AY8910();
  ay.setRegister(0, 8);                    // 14 kHz, just under Nyquist at 48 kHz
  ay.setRegister(7, 0x3E);
  ay.setRegister(8, 15);
  const out = new Float32Array(4800);
  ay.render(out, RATE);
  const full = 2048 / 24576;
  assert.ok(Math.abs(mean(out)) < full * 0.02, `mean ${mean(out)}`);
  assert.ok(out.some(value => Math.abs(value) < full * 0.9), 'expected intermediate levels');
  assert.ok(out.every(value => Math.abs(value) <= full + 1e-6));
});

test('AY: noise at period 1 is averaged, envelope at period 1 too', () => {
  const { AY8910 } = context();
  const ay = new AY8910();
  ay.setRegister(6, 1);                    // several LFSR shifts per sample
  ay.setRegister(7, 0x37);                 // noise A only
  ay.setRegister(8, 15);
  const out = new Float32Array(2400);
  ay.render(out, RATE);
  const full = 2048 / 24576;
  // Point sampling gives only +-full; the average gives values in between.
  assert.ok(out.filter(value => Math.abs(Math.abs(value) - full) > 1e-6).length > out.length / 2);

  const env = new AY8910();
  env.setRegister(7, 0x3F);                // all off: channel output held high
  env.setRegister(8, 0x10);                // envelope-controlled volume
  env.setRegister(11, 1); env.setRegister(12, 0);
  env.setRegister(13, 0x0C);               // sawtooth up, repeating
  const sawtooth = new Float32Array(2400);
  env.render(sawtooth, RATE);
  // About 2.3 steps fall in each sample: the output is their mean, mostly
  // not one of the sixteen table levels that point sampling would give.
  const table = new Set(Array.from(AY8910.LEVELS, level => (level / 24576).toFixed(6)));
  const averaged = Array.from(sawtooth).filter(value => !table.has(value.toFixed(6)));
  assert.ok(averaged.length > sawtooth.length / 2, `${averaged.length} averaged samples`);
});

test('AY: an R13 write restarts the envelope', () => {
  const { AY8910 } = context();
  const ay = new AY8910();
  ay.setRegister(11, 0); ay.setRegister(12, 1);
  ay.setRegister(13, 0x00);                // decay
  ay.render(new Float32Array(2000), RATE);
  assert.notEqual(ay.envLevel, 15);
  ay.setRegister(13, 0x00);
  assert.equal(ay.envLevel, 15);
  assert.equal(ay.envHolding, false);
});

test('TMS9918: Graphics II masks, status bits and first control byte', () => {
  const { TMS9918 } = context();
  const vdp = new TMS9918();
  [0x02, 0xC0, 0x0E, 0x9F, 0x00, 0x76, 0x03, 0x01].forEach((v, r) => vdp.setRegister(r, v));
  vdp.vram.fill(0, 0x3800, 0x3B00);
  vdp.vram.fill(0xFF, 0x0000, 0x0008);
  vdp.vram.fill(0x40, 0x2000, 0x2008);
  vdp.vram.fill(0x0A, 0x2800, 0x3000);
  vdp.vram[0x3B00] = 0xD0;
  vdp.renderFrame();
  assert.equal(vdp.framebuffer[64 * 256], TMS9918.PALETTE[4]);   // mirrored third
  vdp.status = 0xC7;
  assert.equal(vdp.readStatus(), 0xC7);
  assert.equal(vdp.status, 0x07);
  vdp.setWriteAddress(0x1234);
  vdp.writeControl(0x56);
  assert.equal(vdp.address, 0x1256);
  vdp.readStatus();                        // resets the control latch
  vdp.setRegister(1, 0xD8);
  assert.equal(vdp.mode, 'ILLEGAL');
});
