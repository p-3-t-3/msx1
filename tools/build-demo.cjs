'use strict';

// Original diagnostic ROM. The small emitter below generates real Z80 code;
// the browser never draws the demo screen on behalf of the emulated machine.
const fs = require('node:fs');
const path = require('node:path');

function buildDemo() {
  const rom = new Uint8Array(0x4000).fill(0xFF);
  rom.set([0x41, 0x42, 0x10, 0x40, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  let pc = 0x4010;
  const labels = {}, fixups = [];
  const emit = (...bytes) => { for (const byte of bytes) rom[pc++ - 0x4000] = byte; };
  const label = name => { labels[name] = pc; };
  const word = value => emit(value & 255, value >> 8);
  const ref = name => { fixups.push([pc, name]); word(0); };
  const jp = name => { emit(0xC3); ref(name); };
  const call = name => { emit(0xCD); ref(name); };
  const address = (opcode, value) => { emit(opcode); word(value); };
  const a = value => emit(0x3E, value);
  const out = port => emit(0xD3, port);
  const writePsg = (reg, value) => { a(reg); out(0xA0); a(value); out(0xA1); };
  const copy = (source, destination, count) => {
    emit(0x21); ref(source); address(0x11, destination); address(0x01, count); call('copy');
  };

  emit(0xF3);                         // DI
  address(0x31, 0xF000);              // LD SP,$F000; BIOS has discovered RAM.
  emit(0x21); ref('registers');
  emit(0x06, 16, 0x0E, 0x99, 0xED, 0xB3); // OTIR, 8 VDP register pairs.
  copy('patterns', 0x0000, 2048);
  copy('colors', 0x2000, 32);
  copy('screen', 0x1800, 768);
  address(0x11, 0x1B00); call('vramAddress'); a(0xD0); out(0x98); // End sprites.
  address(0x21, 0x19D0); address(0x22, 0xC100); // Cursor address.
  emit(0xAF); address(0x32, 0xC102); // Frame counter.
  // R7: tone A only, port A input, port B output (it selects the joystick).
  writePsg(0, 0xFE); writePsg(1, 0); writePsg(7, 0xBE);
  writePsg(8, 0); writePsg(15, 0x03); // Joystick 1, common low, triggers high.
  emit(0xFB);                        // EI; BIOS services IM1, keyboard and VDP.
  label('loop');
  emit(0x76);                        // HALT until the next frame interrupt.
  address(0x21, 0xC102); emit(0x34); // INC (HL).
  emit(0xF3);                        // Protect two-byte VDP accesses from BIOS IRQ.
  address(0x2A, 0xC100); emit(0xEB); call('vramAddress'); a(32); out(0x98);
  emit(0xDB, 0xAA, 0xE6, 0xF0, 0xF6, 8); out(0xAA); // Select keyboard row 8.
  emit(0xDB, 0xA9); address(0x32, 0xC103); emit(0x47); // B = row state.
  a(14); out(0xA0); emit(0xDB, 0xA2); address(0x32, 0xC104);
  // Combine joystick 1 left/right/fire with the keyboard's active-low bits.
  emit(0x4F); // LD C,A
  emit(0xCB, 0x51, 0x20, 2, 0xCB, 0xA0); // BIT 2,C; JR NZ,+2; RES 4,B.
  emit(0xCB, 0x59, 0x20, 2, 0xCB, 0xB8); // BIT 3,C; JR NZ,+2; RES 7,B.
  emit(0xCB, 0x61, 0x20, 2, 0xCB, 0x80); // BIT 4,C; JR NZ,+2; RES 0,B.
  address(0x2A, 0xC100);
  emit(0xCB, 0x60, 0x20, 0x01, 0x2B); // BIT 4,B; JR NZ,+1; DEC HL (left).
  emit(0xCB, 0x78, 0x20, 0x01, 0x23); // BIT 7,B; JR NZ,+1; INC HL (right).
  // Wrap horizontally within row 14.
  emit(0x7D, 0xE6, 0x1F, 0xF6, 0xC0, 0x6F, 0x26, 0x19);
  address(0x22, 0xC100); emit(0xEB); call('vramAddress'); a(0x7F); out(0x98);
  // SPACE controls the tone; holding it is visible in the color register too.
  emit(0x78, 0xE6, 1, 0x3D, 0xE6, 12, 0x4F); // C = SPACE ? 12 : 0.
  a(8); out(0xA0); emit(0x79); out(0xA1);
  emit(0x79, 0xF6, 0xF4); out(0x99); a(0x87); out(0x99);
  emit(0xFB); jp('loop');

  label('vramAddress');
  emit(0x7B); out(0x99); emit(0x7A, 0xF6, 0x40); out(0x99); emit(0xC9);
  label('copy'); call('vramAddress');
  label('copyLoop'); emit(0x7E); out(0x98); emit(0x23, 0x0B, 0x78, 0xB1, 0x20, 0xF7, 0xC9);
  label('registers');
  [0, 0xE0, 6, 0x80, 0, 0x36, 7, 0xF4].forEach((v, i) => emit(v, 0x80 | i));

  // Hand-authored 5x7 glyphs; rows are padded into the VDP's 8x8 patterns.
  const font = {
    A: ['01110','10001','10001','11111','10001','10001','10001'],
    B: ['11110','10001','10001','11110','10001','10001','11110'],
    C: ['01111','10000','10000','10000','10000','10000','01111'],
    D: ['11110','10001','10001','10001','10001','10001','11110'],
    E: ['11111','10000','10000','11110','10000','10000','11111'],
    F: ['11111','10000','10000','11110','10000','10000','10000'],
    G: ['01111','10000','10000','10111','10001','10001','01111'],
    H: ['10001','10001','10001','11111','10001','10001','10001'],
    I: ['11111','00100','00100','00100','00100','00100','11111'],
    J: ['00111','00010','00010','00010','10010','10010','01100'],
    K: ['10001','10010','10100','11000','10100','10010','10001'],
    L: ['10000','10000','10000','10000','10000','10000','11111'],
    M: ['10001','11011','10101','10101','10001','10001','10001'],
    N: ['10001','11001','10101','10011','10001','10001','10001'],
    O: ['01110','10001','10001','10001','10001','10001','01110'],
    P: ['11110','10001','10001','11110','10000','10000','10000'],
    Q: ['01110','10001','10001','10001','10101','10010','01101'],
    R: ['11110','10001','10001','11110','10100','10010','10001'],
    S: ['01111','10000','10000','01110','00001','00001','11110'],
    T: ['11111','00100','00100','00100','00100','00100','00100'],
    U: ['10001','10001','10001','10001','10001','10001','01110'],
    V: ['10001','10001','10001','10001','10001','01010','00100'],
    W: ['10001','10001','10001','10101','10101','10101','01010'],
    X: ['10001','10001','01010','00100','01010','10001','10001'],
    Y: ['10001','10001','01010','00100','00100','00100','00100'],
    Z: ['11111','00001','00010','00100','01000','10000','11111'],
    '0': ['01110','10001','10011','10101','11001','10001','01110'],
    '1': ['00100','01100','00100','00100','00100','00100','01110'],
    '2': ['01110','10001','00001','00010','00100','01000','11111'],
    '3': ['11110','00001','00001','01110','00001','00001','11110'],
    '4': ['00010','00110','01010','10010','11111','00010','00010'],
    '5': ['11111','10000','10000','11110','00001','00001','11110'],
    '6': ['01110','10000','10000','11110','10001','10001','01110'],
    '7': ['11111','00001','00010','00100','01000','01000','01000'],
    '8': ['01110','10001','10001','01110','10001','10001','01110'],
    '9': ['01110','10001','10001','01111','00001','00001','01110'],
    '-': ['00000','00000','00000','11111','00000','00000','00000'],
    '.': ['00000','00000','00000','00000','00000','00110','00110'],
    '/': ['00001','00001','00010','00100','01000','10000','10000']
  };
  label('patterns');
  for (let ch = 0; ch < 256; ch++) {
    const rows = font[String.fromCharCode(ch)] || [];
    for (let y = 0; y < 8; y++) emit(y < 7 && rows[y] ? parseInt(rows[y], 2) << 2 : 0);
  }
  // Cursor is a small diamond.
  const cursor = labels.patterns - 0x4000 + 0x7F * 8;
  rom.set([0x10, 0x38, 0x7C, 0xFE, 0x7C, 0x38, 0x10, 0], cursor);
  label('colors'); for (let i = 0; i < 32; i++) emit(0xF4);
  label('screen');
  const screen = new Uint8Array(768).fill(32);
  const line = (row, text) => screen.set(Buffer.from(text), row * 32 + Math.floor((32 - text.length) / 2));
  line(3, 'MSX1 WEBULATOR');
  line(5, 'C-BIOS / PAL / 64K RAM');
  line(8, 'ORIGINAL DIAGNOSTIC CARTRIDGE');
  line(11, 'ARROWS OR GAMEPAD TO MOVE');
  line(17, 'HOLD SPACE TO PLAY A TONE');
  line(20, 'Z80 - TMS9918 - AY-3-8910');
  screen[14 * 32 + 16] = 0x7F;
  emit(...screen);
  for (const [position, name] of fixups) {
    if (!(name in labels)) throw new Error(`Undefined label: ${name}`);
    rom[position - 0x4000] = labels[name] & 255;
    rom[position + 1 - 0x4000] = labels[name] >> 8;
  }
  return rom;
}

module.exports = { buildDemo };
if (require.main === module) {
  const rom = buildDemo();
  const root = path.join(__dirname, '..');
  fs.writeFileSync(path.join(root, 'carts/diagnostic.rom'), rom);
  fs.writeFileSync(path.join(root, 'src/machine/DemoRom.js'),
    "'use strict';\n\n// Generated by tools/build-demo.cjs. Original project diagnostic cartridge.\n" +
    `window.MSX_DEMO_BASE64 = '${Buffer.from(rom).toString('base64')}';\n`);
  console.log(`Generated original diagnostic cartridge (${rom.length} bytes).`);
}
