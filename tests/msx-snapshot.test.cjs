'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { context, frames } = require('./helpers.cjs');
const { buildDemo } = require('../tools/build-demo.cjs');

function fingerprint(m) {
  return JSON.stringify({ cpu: m.cpu.getState(), ram: Array.from(m.memory.ram),
    bios: Array.from(m.memory.bios), biosName: m.memory.biosName, customBios: m.memory.customBios,
    slots: [m.memory.primary, m.memory.secondary, m.ppiC, m.ppiControl],
    cart: m.memory.cartridge && { name: m.memory.cartridge.name, mapper: m.memory.cartridge.mapper,
      requested: m.memory.cartridge.requested, banks: Array.from(m.memory.cartridge.banks),
      sccSelected: m.memory.cartridge.sccSelected, scc: Array.from(m.memory.cartridge.scc) },
    vdp: { vram: Array.from(m.vdp.vram), regs: Array.from(m.vdp.registers),
      status: m.vdp.status, address: m.vdp.address, controlLatch: m.vdp.controlLatch,
      controlFirstByte: m.vdp.controlFirstByte, readAhead: m.vdp.readAhead },
    psg: m.psg.getState(), time: [m.totalCycles, m.totalFrames, m.cycleDebt, m.interruptCount] });
}

test('ESNAP restores the diagnostic and continued execution exactly', () => {
  const { MsxMachine, MsxSnapshot } = context();
  const original = new MsxMachine();
  original.memory.loadCartridge(buildDemo(), 'diagnostic.rom'); frames(original, 223);
  original.keyboard.keyDown({ code: 'Space' }); frames(original, 3);
  original.keyboard.reset(); frames(original, 1);
  original.psg.setRegister(8, 16); original.psg.setRegister(11, 33); original.psg.setRegister(13, 10);
  original.psg.render(new Float32Array(731), 48000);
  original.vdp.writeControl(0xAD); // Save half of a VDP address write.
  const before = fingerprint(original);
  const bytes = MsxSnapshot.create(original, { paused: true });
  const parsed = MsxSnapshot.parse(bytes);
  assert.equal(parsed.paused, true);
  assert.equal(parsed.cartridgeName, 'diagnostic.rom');
  const restored = new MsxMachine();
  restored.keyboard.keyDown({ code: 'Space' });
  MsxSnapshot.apply(restored, parsed);
  assert.equal(fingerprint(restored), before);
  assert.equal(restored.keyboard.readRow(8), 0xFF);
  frames(original, 37); frames(restored, 37);
  assert.equal(fingerprint(restored), fingerprint(original));
  const a = new Float32Array(1024), b = new Float32Array(1024);
  original.psg.render(a, 48000); restored.psg.render(b, 48000);
  assert.deepEqual(a, b);
  // Parsed media is reusable even after a previously restored machine ran.
  MsxSnapshot.apply(restored, parsed);
  assert.equal(fingerprint(restored), before);
});

test('each MegaROM mapper preserves switched banks, SCC storage, and personal firmware', () => {
  const { MsxMachine, MsxSnapshot } = context();
  for (const mapper of ['ASCII8', 'ASCII16', 'Konami', 'KonamiSCC']) {
    const m = new MsxMachine();
    const rom = new Uint8Array(128 * 1024);
    for (let i = 0; i < 16; i++) rom.fill(i, i * 8192, (i + 1) * 8192);
    m.memory.loadCartridge(rom, `game [${mapper}].rom`, 'Auto');
    m.memory.loadBios(new Uint8Array(32768).fill(0xA5), 'my-msx.rom');
    m.memory.cartridge.write(0x6000, 5);
    m.memory.cartridge.write(0x7000, 6);
    if (mapper === 'KonamiSCC') {
      m.memory.cartridge.write(0x9000, 0x3F);
      m.memory.cartridge.write(0x9800, 0xAB);
    }
    const restored = new MsxMachine();
    MsxSnapshot.apply(restored, MsxSnapshot.parse(MsxSnapshot.create(m)));
    assert.equal(fingerprint(restored), fingerprint(m), mapper);
  }
});

test('a bare snapshot ejects the current cartridge and reinstates bundled C-BIOS', () => {
  const { MsxMachine, MsxSnapshot } = context();
  const bare = new MsxMachine(); frames(bare, 210);
  const other = new MsxMachine();
  other.memory.loadCartridge(buildDemo(), 'diagnostic.rom');
  other.memory.loadBios(new Uint8Array(32768), 'private.rom');
  MsxSnapshot.apply(other, MsxSnapshot.parse(MsxSnapshot.create(bare)));
  assert.equal(other.memory.cartridge, null);
  assert.equal(other.memory.customBios, false);
  assert.equal(fingerprint(other), fingerprint(bare));
});

test('corrupt, foreign, duplicate, malformed and unknown required states leave the machine intact', () => {
  const { MsxMachine, MsxSnapshot, ESnap: ES } = context();
  const m = new MsxMachine(); m.memory.loadCartridge(buildDemo(), 'demo.rom'); frames(m, 220);
  const bytes = MsxSnapshot.create(m);
  const before = fingerprint(m);
  const mutate = operation => { const decoded = ES.decode(bytes); operation(decoded.chunks); return ES.encode(decoded.chunks); };
  const cases = [
    (() => { const corrupt = new Uint8Array(bytes.slice(0)); corrupt[100] ^= 1; return corrupt; })(),
    mutate(chunks => chunks.push(chunks.find(c => c.type === 'RAM '))),
    mutate(chunks => chunks.push(ES.rawChunk('FUTR', new Uint8Array(0), { flags: 1 }))),
    mutate(chunks => { chunks.find(c => c.type === 'SYS ').data[4] = 0x78; }),
    mutate(chunks => { chunks.find(c => c.type === 'VDP ').data[0x4009] = 4; }),
    mutate(chunks => { const i = chunks.findIndex(c => c.type === 'AY  '); const state = ES.parseJsonChunk(chunks[i]); state.tonePhase[0] = 2; chunks[i] = ES.jsonChunk('AY  ', state); }),
    mutate(chunks => { const i = chunks.findIndex(c => c.type === 'MAPR'); const state = ES.parseJsonChunk(chunks[i]); state.banks[0] = 999; chunks[i] = ES.jsonChunk('MAPR', state); }),
    mutate(chunks => { chunks.find(c => c.type === 'EXEC').data[0] = 2; }),
    mutate(chunks => { chunks.find(c => c.type === 'ROM ').data[0] ^= 1; }),
    mutate(chunks => { const i = chunks.findIndex(c => c.type === 'MACH'); chunks[i] = ES.jsonChunk('MACH', { cpuHz: 1 }); }),
    new Uint8Array(5 * 1024 * 1024 + 1)
  ];
  for (const candidate of cases) {
    assert.throws(() => MsxSnapshot.apply(m, MsxSnapshot.parse(candidate)));
    assert.equal(fingerprint(m), before);
  }
  assert.throws(() => MsxSnapshot.apply(m, {}), /načíst a ověřit/);
  const optional = mutate(chunks => chunks.push(ES.rawChunk('FUTR', new Uint8Array(0))));
  MsxSnapshot.apply(m, MsxSnapshot.parse(optional));
  assert.equal(fingerprint(m), before);
});

test('BIOS replacement validates size, copies bytes, survives reset and restores C-BIOS', () => {
  const { MsxMachine } = context();
  const m = new MsxMachine();
  const original = m.memory.bios.slice();
  assert.throws(() => m.memory.loadBios(new Uint8Array(100), 'bad.rom'), /32 KiB/);
  assert.equal(m.memory.customBios, false);
  const personal = new Uint8Array(32768).fill(0xA5);
  m.memory.loadBios(personal, 'my-msx.rom'); personal[0] = 0;
  assert.equal(m.memory.bios[0], 0xA5);
  m.reset(); assert.equal(m.memory.bios[0], 0xA5);
  m.memory.restoreCBios();
  assert.deepEqual(m.memory.bios, original);
  assert.equal(m.memory.customBios, false);
});

test('standard gamepads support both connectors, dead zone, disconnect, and trigger wiring', () => {
  const { MsxJoystick } = context();
  const j = new MsxJoystick();
  const pad = (x, y, pressed = []) => ({ connected: true, axes: [x, y], buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: pressed.includes(i) })) });
  j.pollGamepads([null, pad(-1, 0, [0]), pad(0, -1, [1])]);
  assert.equal(j.read(0x0F), 0xEB); // Left + fire 1, common low.
  assert.equal(j.read(0x4F), 0xDE); // Connector 2: up + fire 2.
  assert.equal(j.read(0x6F), 0xFF); // Common high on connector 2.
  j.pollGamepads([pad(0.1, -0.2)]); assert.equal(j.read(0x0F), 0xFF);
  j.pollGamepads([pad(0, 0, [13, 15])]); assert.equal(j.read(0x0F), 0xF5);
  j.pollGamepads([]); assert.equal(j.read(0x0F), 0xFF);
  const one = { ...pad(-1, 0), index: 0 }, two = { ...pad(1, 0), index: 1 };
  j.pollGamepads([one, two]);
  j.pollGamepads([null, two]);
  assert.equal(j.read(0x0F), 0xFF); // Port 1 was unplugged.
  assert.equal(j.read(0x4F), 0xF7); // The remaining pad stays on port 2.
});

test('the diagnostic accepts gamepad-only movement and fire', () => {
  const { MsxMachine } = context();
  const m = new MsxMachine(); m.memory.loadCartridge(buildDemo(), 'diagnostic.rom'); frames(m, 220);
  const before = m.memory.ram[0xC100];
  m.joystick.pollGamepads([{ connected: true, axes: [1, 0], buttons: [{ pressed: true }] }]);
  frames(m, 3);
  assert.notEqual(m.memory.ram[0xC100], before);
  assert.equal(m.psg.regs[8], 12);
  assert.equal(m.keyboard.readRow(8), 0xFF);
});
