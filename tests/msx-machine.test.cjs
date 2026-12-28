'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { context, frames, root } = require('./helpers.cjs');
const { buildDemo } = require('../tools/build-demo.cjs');

test('all four pages switch independently and expanded RAM cannot overwrite ROM', () => {
  const { MsxMemory } = context();
  const m = new MsxMemory();
  assert.equal(m.bios.length, 32768);
  assert.equal(m.read8(0), 0xF3);
  m.write8(0, 99);
  assert.equal(m.read8(0), 0xF3);
  assert.equal(m.read8(0x8000), 0xFF);
  m.primary = 0xFF;
  assert.equal(m.read8(0xFFFF), 0xFF);
  m.write8(0xFFFF, 0xAA);
  assert.equal(m.read8(0xFFFF), 0x55);
  for (const address of [0x123, 0x4123, 0x8123, 0xC123]) {
    m.write8(address, address >> 8);
    assert.equal(m.read8(address), address >> 8);
  }
  m.primary = 0xC0;
  assert.equal(m.read8(0x123), m.bios[0x123]);
  assert.equal(m.read8(0xC123), 0xC1);
  m.primary = 0xAA;
  assert.equal(m.read8(0), 0xFF); // Empty slot 2.
  m.reset(false);
  assert.equal(m.ram[0x123], 1);
  m.reset(true);
  assert.equal(m.ram[0x123], 0xFF);
  assert.equal(m.ram[0x124], 0);
});

test('PPI port decoding, mode set, bit set/reset, keyboard and held modifiers', () => {
  const { MsxMachine } = context();
  const m = new MsxMachine();
  m.ioWrite(0x12A8, 0xF4);
  assert.equal(m.ioRead(0x33A8), 0xF4);
  m.ioWrite(0xAA, 8);
  assert.equal(m.ioRead(0xA9), 0xFF);
  m.keyboard.keyDown({ code: 'ArrowLeft' });
  assert.equal(m.ioRead(0xA9), 0xEF);
  m.ioWrite(0xAA, 0xA8);
  m.ioWrite(0xAB, 0x0D); // Set C6.
  assert.equal(m.ioRead(0xAA), 0xE8);
  m.ioWrite(0xAB, 0x0C); // Reset C6.
  assert.equal(m.ioRead(0xAA), 0xA8);
  m.ioWrite(0xAB, 0x82);
  assert.equal(m.ioRead(0xAA), 0);
  assert.equal(m.ioRead(0xA8), 0);
  assert.equal(m.ioRead(0xAB), 0x82);
  m.keyboard.keyDown({ code: 'ShiftLeft' });
  m.keyboard.keyDown({ code: 'ShiftRight' });
  m.keyboard.keyUp({ code: 'ShiftLeft' });
  assert.equal(m.keyboard.readRow(6) & 1, 0);
  m.keyboard.reset();
  m.keyboard.keyDown({ code: 'F6' });
  assert.equal(m.keyboard.readRow(6) & 0x21, 0);
  assert.equal(m.keyboard.readRow(15), 0xFF);
  assert.equal(m.ioRead(0x40), 0xFF);
});

test('PSG I/O selects joystick connector and respects direction/common/trigger outputs', () => {
  const { MsxMachine } = context();
  const m = new MsxMachine();
  const write = (reg, value) => { m.ioWrite(0xA0, reg); m.ioWrite(0xA1, value); };
  write(7, 0xBF); write(15, 3); // Port B output: it selects the connector.
  m.joystick.keyDown({ code: 'ArrowUp' });
  m.joystick.keyDown({ code: 'Space' });
  m.ioWrite(0xA0, 14);
  assert.equal(m.ioRead(0xA2), 0xEE);
  write(15, 0x43); m.ioWrite(0xA0, 14);
  assert.equal(m.ioRead(0xA2), 0xCF); // Connector 2 trigger outputs pulled low.
  write(15, 0x1F); m.ioWrite(0xA0, 14);
  assert.equal(m.ioRead(0xA2), 0xFF); // Common high disconnects joystick 1.
  write(14, 0xA5); write(7, 0x7F); m.ioWrite(0xA0, 14);
  assert.equal(m.ioRead(0xA2), 0xA5); // Output direction reads the latch.
});

test('C-BIOS boots without a cartridge and reports the expected configuration', () => {
  const { MsxMachine } = context();
  const m = new MsxMachine();
  frames(m, 220);
  const screen = Buffer.from(m.vdp.vram.slice(0x1800, 0x1B00)).toString('ascii');
  assert.match(screen, /C-BIOS 0\.29/);
  assert.match(screen, /50Hz/);
  assert.match(screen, /No cartridge found/);
  assert.ok(m.interruptCount > 150);
  assert.equal(m.memory.ram[0xFCC4], 0x80); // BIOS found expanded slot 3.
});

test('real diagnostic cartridge boots, draws pixels, handles input, sounds, and resets', () => {
  const { MsxMachine } = context();
  const m = new MsxMachine();
  const rom = buildDemo();
  assert.deepEqual(Buffer.from(rom), fs.readFileSync(path.join(root, 'carts/diagnostic.rom')));
  m.memory.loadCartridge(rom, 'diagnostic.rom');
  frames(m, 220);
  const screen = Buffer.from(m.vdp.vram.slice(0x1800, 0x1B00)).toString('ascii');
  assert.match(screen, /MSX1 WEBULATOR/);
  assert.match(screen, /ORIGINAL DIAGNOSTIC CARTRIDGE/);
  assert.equal(m.memory.ram[0xC101], 0x19);
  assert.ok(new Set(m.vdp.framebuffer).size > 1);
  const oldX = m.memory.ram[0xC100];
  const counter = m.memory.ram[0xC102];
  m.keyboard.keyDown({ code: 'ArrowRight' });
  m.keyboard.keyDown({ code: 'Space' });
  m.joystick.keyDown({ code: 'Space' });
  frames(m, 4);
  assert.notEqual(m.memory.ram[0xC100], oldX);
  assert.notEqual(m.memory.ram[0xC102], counter);
  assert.equal(m.memory.ram[0xC103] & 0x81, 0);
  assert.equal(m.memory.ram[0xC104] & 0x10, 0);
  assert.equal(m.psg.regs[8], 12);
  m.keyboard.reset(); m.joystick.reset(); frames(m, 2);
  assert.equal(m.psg.regs[8], 0);
  const cart = m.memory.cartridge;
  m.reset();
  assert.equal(m.memory.cartridge, cart);
  frames(m, 220);
  assert.equal(m.memory.ram[0xC100], oldX);
  assert.ok(Math.abs(m.totalCycles - Math.round(m.totalFrames * 3579545 / 50)) < 30);
  const digest = crypto.createHash('sha256').update(Buffer.from(m.vdp.framebuffer.buffer)).digest('hex');
  console.log(`Diagnostic framebuffer SHA-256: ${digest}`);
});

test('level-sensitive VDP IRQ is retried after EI and cleared by reading status', () => {
  const { MsxMachine } = context();
  const m = new MsxMachine();
  m.vdp.setRegister(1, 0x20);
  m.vdp.beginVBlank(); m.serviceInterrupt();
  assert.equal(m.interruptCount, 0);
  m.cpu.setState({ ...m.cpu.getState(), iff1: 1, iff2: 1, do_delayed_ei: true });
  m.serviceInterrupt(); assert.equal(m.interruptCount, 0);
  m.cpu.setState({ ...m.cpu.getState(), do_delayed_ei: false });
  m.serviceInterrupt(); assert.equal(m.interruptCount, 1);
  assert.equal(m.cpu.getState().pc, 0x38);
  assert.ok(m.ioRead(0x99) & 0x80);
  assert.equal(m.ioRead(0x99) & 0x80, 0);
  m.cpu.setState({ ...m.cpu.getState(), iff1: 1 });
  m.serviceInterrupt(); assert.equal(m.interruptCount, 1);
});

test('CPU HALT consumes four T-states and DI cancels delayed EI', () => {
  const { Z80 } = context();
  for (const prefix of [[], [0xDD], [0xFD]]) {
    const bytes = [0xFB, ...prefix, 0xF3, 0x76];
    const memory = new Uint8Array(65536); memory.set(bytes);
    const cpu = new Z80({ mem_read: a => memory[a], mem_write: (a, v) => { memory[a] = v; }, io_read: () => 255, io_write: () => {} });
    cpu.run_instruction(); cpu.run_instruction();
    assert.equal(cpu.getState().iff1, 0);
    assert.equal(cpu.getState().iff2, 0);
    cpu.run_instruction();
    const before = cpu.getState().r;
    assert.equal(cpu.run_instruction(), 4);
    assert.equal(cpu.getState().r & 127, (before + 1) & 127);
  }
});
