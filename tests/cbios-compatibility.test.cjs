'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { context, frames, root } = require('./helpers.cjs');

const stock = fs.readFileSync(path.join(root, 'firmware/cbios/upstream/roms/cbios_main_msx1_eu.rom'));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'firmware/cbios/manifest.json'), 'utf8'));
const digest = data => crypto.createHash('sha256').update(data).digest('hex');

test('rebuilt C-BIOS confines changes to padding and the reviewed initializer PUSH relocation', () => {
  const { MsxMachine } = context();
  const machine = new MsxMachine();
  const fixed = machine.memory.bios;
  assert.equal(digest(stock), manifest.stockSha256);
  assert.equal(digest(fixed), manifest.patchedSha256);
  assert.equal(machine.memory.biosName, manifest.name);
  assert.equal(fixed.length, 32768);
  let changes = 0;
  for (let i = 0; i < fixed.length; i++) {
    const padded = manifest.paddingRanges.some(([start, end]) => i >= start && i < end);
    if (padded) {
      assert.equal(stock[i], 0);
      assert.equal(fixed[i], ((i * 73) ^ (i >> 3) ^ (i >> 8) ^ 0xA7) & 255);
    } else {
      const code = manifest.codePatches.find(patch => i >= patch.offset && i < patch.offset + patch.after.length);
      if (code) {
        assert.equal(stock[i], code.before[i - code.offset]);
        assert.equal(fixed[i], code.after[i - code.offset]);
      } else assert.equal(fixed[i], stock[i], `Unreviewed byte $${i.toString(16)} changed`);
    }
    if (fixed[i] !== stock[i]) changes++;
  }
  assert.equal(changes, manifest.changedBytes);
  assert.equal(new Set(Array.from(fixed.slice(0x3300, 0x3380), value => value & 15)).size, 16);
});

test('legacy ESNAP files retain their original C-BIOS and can explicitly restore the fixed default', () => {
  const { MsxMachine, MsxMemory, MsxSnapshot } = context();
  const legacy = new MsxMachine();
  legacy.memory.bios.set(stock); legacy.memory.biosName = 'C-BIOS 0.29a';
  const snapshot = MsxSnapshot.parse(MsxSnapshot.create(legacy));
  const target = new MsxMachine();
  MsxSnapshot.apply(target, snapshot);
  assert.equal(digest(target.memory.bios), manifest.stockSha256);
  assert.equal(MsxMemory.isBundledBios(target.memory.bios), false);
  assert.equal(MsxMemory.isBundledBios(target.memory.bios, true), true);
  target.memory.restoreCBios(); target.reset();
  assert.equal(digest(target.memory.bios), manifest.patchedSha256);
});

test('RNG-only ESNAP firmware is also accepted without silently replacing saved code', () => {
  const { MsxMachine, MsxMemory, MsxSnapshot } = context();
  const m = new MsxMachine();
  for (const patch of manifest.codePatches) m.memory.bios.set(patch.before, patch.offset);
  m.memory.biosName = 'C-BIOS 0.29a + RNG fix';
  assert.equal(digest(m.memory.bios), manifest.rngOnlySha256);
  const target = new MsxMachine();
  MsxSnapshot.apply(target, MsxSnapshot.parse(MsxSnapshot.create(m)));
  assert.equal(digest(target.memory.bios), manifest.rngOnlySha256);
  assert.equal(MsxMemory.isBundledBios(target.memory.bios), false);
  target.memory.restoreCBios();
  assert.equal(digest(target.memory.bios), manifest.patchedSha256);
});

function returningInitializer() {
  // Original fixture: return from INIT, then run via H.STKE after ROM scanning.
  const rom = new Uint8Array(32768).fill(255);
  rom.set([65, 66, 16, 64, 0, 0, 0, 0, 0, 0]);
  rom.set([0x79, 0xD3, 0xEE, // Emit the initializer's C=slot argument to a test port.
    0x21, 0x40, 0x40, 0x11, 0xDA, 0xFE, 0x01, 5, 0, 0xED, 0xB0, 0xC9], 0x10);
  rom.set([0x3E, 0xA5, 0x32, 2, 0xC5, 0xFB, 0x76, 0x18, 0xFD], 0x30);
  rom.set([0xF7, 1, 0x30, 0x40, 0xC9], 0x40);
  return rom;
}

test('returning cartridge initializers are called once and their post-scan hook runs', () => {
  const { MsxMachine } = context();
  for (const previous of [true, false]) {
    const m = new MsxMachine();
    if (previous) {
      const bios = m.memory.bios.slice();
      for (const patch of manifest.codePatches) bios.set(patch.before, patch.offset);
      m.memory.loadBios(bios, 'Previous C-BIOS');
    }
    m.memory.loadCartridge(returningInitializer(), 'returning-init.rom');
    const calls = [];
    const write = m.ioWrite.bind(m);
    m.ioWrite = (port, value) => { if ((port & 255) === 0xEE) calls.push(value); write(port, value); };
    frames(m, 220);
    // The stock C-BIOS reads the VDP status before saving A in its ISR, so
    // the status value leaks into A. Its repeated initialization only showed
    // while status reads cleared the sprite number bits (bits 0-4); a real
    // TMS9918A keeps them and the loop does not appear here. The patch stays,
    // so only the patched BIOS is checked.
    if (!previous) {
      assert.deepEqual(calls, [1]);
      assert.equal(m.memory.ram[0xC502], 0xA5);
      assert.ok(m.interruptCount > 200);
    }
  }
});

test('executing absent C-BIOS routines stops clearly while cartridge and personal BIOS code remain allowed', () => {
  const { MsxMachine } = context();
  const m = new MsxMachine();
  const rom = new Uint8Array(16384);
  rom.set(Buffer.from('MSXB2R'), 10);
  m.memory.loadCartridge(rom, 'basic-runtime.rom');
  m.cpu.setState({ ...m.cpu.getState(), pc: 0x629A });
  assert.throws(() => m.runCpuFrame(), error => error.firmwareAddress === 0x629A && /BIOS MSX s BASICem/.test(error.message));
  assert.equal(m.cpu.getPC(), 0x629A);
  const personal = new Uint8Array(32768); personal[0x629A] = 0x76;
  m.memory.loadBios(personal, 'personal test BIOS');
  assert.doesNotThrow(() => m.runCpuFrame());
  assert.equal(m.cpu.getState().halted, true);
  m.memory.restoreCBios(); m.reset();
  rom[0x229A] = 0x76;
  m.memory.loadCartridge(rom, 'cartridge-code.rom'); m.memory.primary = 4;
  m.cpu.setState({ ...m.cpu.getState(), pc: 0x629A });
  assert.doesNotThrow(() => m.runCpuFrame());
  assert.equal(m.cpu.getState().halted, true);
});

// User-provided game, never included or downloaded by this test. Different
// revisions can have different timing; pin the observed local reproduction.
const MONKEY_SHA256 = 'bccdb84d1966f69af7d7fac559244e68c01ae2f2eb764feced7647cd10fa349b';
const explicit = process.env.MSX_MONKEY_ROM;
const localRoms = pattern => ['carts', 'private/carts'].map(dir => path.join(root, dir)).filter(dir => fs.existsSync(dir))
  .flatMap(dir => fs.readdirSync(dir).filter(name => pattern.test(name)).map(name => path.join(dir, name)));
const candidates = explicit ? [explicit] : localRoms(/monkey.*\.(rom|bin)$/i);
const fixture = candidates.find(filename => fs.statSync(filename).size === 16384 && digest(fs.readFileSync(filename)) === MONKEY_SHA256);
const skip = fixture ? false : 'The user-provided Monkey Academy revision is not present; no game ROM is bundled.';

function machineForGame(sandbox, bytes) {
  const machine = new sandbox.MsxMachine();
  if (bytes) machine.memory.loadBios(bytes, 'Unmodified C-BIOS comparison');
  machine.memory.loadCartridge(fs.readFileSync(fixture), 'Monkey Academy.rom');
  return machine;
}
function runGame(machine, limit, schedule = [250, 500, 1000], stopOnStall = false) {
  let lastInterrupt = machine.interruptCount, lastFrame = 0;
  for (let frame = 0; frame < limit; frame++) {
    if (schedule.includes(frame)) machine.keyboard.keyDown({ code: 'Space' });
    if (schedule.some(start => frame === start + 10)) machine.keyboard.keyUp({ code: 'Space' });
    machine.runCpuFrame();
    if (machine.interruptCount !== lastInterrupt) { lastInterrupt = machine.interruptCount; lastFrame = frame; }
    if (stopOnStall && frame > 300 && frame - lastFrame >= 150) return { stalled: true, frame, lastFrame };
  }
  return { stalled: limit - 1 - lastFrame >= 150, lastFrame };
}

test('Monkey Academy reproduces the stock freeze and resumes when only BIOS padding is repaired', { skip }, () => {
  const sandbox = context();
  const machine = machineForGame(sandbox, stock);
  const result = runGame(machine, 1500, undefined, true);
  assert.equal(result.stalled, true);
  assert.equal(machine.cpu.getState().iff1, 0);
  assert.equal(machine.vdp.interruptEnabled, true);
  assert.equal(machine.memory.ram[0xE140], 0x66);
  const blockedIrqs = machine.interruptCount;
  const cpuBefore = JSON.stringify(machine.cpu.getState());
  const repairedPadding = new sandbox.MsxMachine().memory.bios.slice();
  for (const patch of manifest.codePatches) repairedPadding.set(patch.before, patch.offset);
  machine.memory.bios.set(repairedPadding);
  assert.equal(JSON.stringify(machine.cpu.getState()), cpuBefore);
  frames(machine, 300);
  assert.ok(machine.interruptCount > blockedIrqs + 250, 'Repair must leave the retry loop and resume real interrupts');
});

test('Monkey Academy keeps accepting IRQs across different start timings with the fixed default', { skip }, () => {
  const sandbox = context();
  for (const schedule of [[250, 500, 1000], [200, 400, 800], [350, 700, 1400]]) {
    const machine = machineForGame(sandbox);
    const result = runGame(machine, 4000, schedule, true);
    assert.equal(result.stalled, false, `Start schedule ${schedule} stalled`);
    assert.ok(machine.interruptCount > 3900);
    assert.ok(result.lastFrame > 3990);
  }
});

const CALEBE_SHA256 = '2194126dd87c30d4c4e418ea132e26ae2e525be49a44aa458c840ccbf83b3b55';
const calebeCandidates = process.env.MSX_CALEBE_ROM ? [process.env.MSX_CALEBE_ROM]
  : localRoms(/calebe.*\.(rom|bin)$/i);
const calebe = calebeCandidates.find(filename => digest(fs.readFileSync(filename)) === CALEBE_SHA256);
const calebeSkip = calebe ? false : 'The user-provided Calebe Adventure revision is not present.';

test('Calebe initializer no longer loops and missing BASIC produces a clear stop at the actual call', { skip: calebeSkip }, () => {
  const { MsxMachine } = context();
  const rom = fs.readFileSync(calebe);
  for (const previous of [true, false]) {
    const m = new MsxMachine();
    if (previous) {
      const bios = m.memory.bios.slice();
      for (const patch of manifest.codePatches) bios.set(patch.before, patch.offset);
      m.memory.loadBios(bios, 'Previous C-BIOS');
    }
    m.memory.loadCartridge(rom, 'Calebe Adventure.rom');
    assert.equal(m.memory.cartridge.mapper, 'ASCII8');
    assert.equal(m.memory.cartridge.runtime, 'MSXBAS2ROM');
    let initializations = 0;
    const read = m.memory.read8.bind(m.memory);
    m.memory.read8 = address => {
      if (address === 0x4010 && m.cpu.getPC() === 0x4010 && m.memory.slot(address) === 1) initializations++;
      return read(address);
    };
    // As above: the stock C-BIOS loop depended on status reads clearing
    // bits 0-4, so the previous BIOS only has to run without a check.
    if (previous) {
      frames(m, 250);
    } else {
      assert.throws(() => frames(m, 250), error => error.firmwareAddress === 0x629A && /Nahrát BIOS/.test(error.message));
      assert.equal(initializations, 1);
      assert.equal(m.cpu.getPC(), 0x629A);
    }
    assert.equal(digest(m.memory.cartridge.rom), CALEBE_SHA256);
  }
});

const personalBios = process.env.MSX_TEST_BIOS || path.join(root, 'private/bios/MSX1_PAL_WebMSX_6.0.8_32K.bin');
test('Calebe reaches its title with the locally supplied personal BIOS', {
  skip: calebe && fs.existsSync(personalBios) ? false : 'Requires local Calebe cartridge and personal BIOS; neither is bundled by this test.'
}, () => {
  const { MsxMachine } = context();
  const m = new MsxMachine();
  m.memory.loadBios(fs.readFileSync(personalBios), 'Local comparison BIOS');
  m.memory.loadCartridge(fs.readFileSync(calebe), 'Calebe Adventure.rom');
  let titleSeen = false;
  for (let frame = 0; frame < 1000; frame++) {
    m.runCpuFrame();
    if (frame > 300 && frame % 20 === 0) {
      const text = Buffer.from(m.vdp.vram.slice(0x1800, 0x1B00)).toString('ascii');
      titleSeen ||= text.includes('CALEBE ADVENTURE');
    }
  }
  assert.equal(titleSeen, true);
  assert.ok(m.interruptCount > 900);
  assert.equal(digest(m.memory.bios), digest(fs.readFileSync(personalBios)));
});
