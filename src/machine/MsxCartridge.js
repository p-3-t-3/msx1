'use strict';

// MSX cartridge behavior ported from picoM8's msx1_cartridge.c (MIT).
class MsxCartridge {
  static MAPPERS = ['Auto', 'Normal', 'ASCII8', 'ASCII16', 'Konami', 'KonamiSCC'];
  static MAX_SIZE = 4 * 1024 * 1024;

  static hint(name) {
    const hints = { K4: 'Konami', K5: 'KonamiSCC' };
    for (const match of name.matchAll(/\[([^\]]+)\]/g)) {
      const key = match[1].toUpperCase();
      const mapper = this.MAPPERS.find(m => m.toUpperCase() === key);
      if (mapper || hints[key]) return mapper || hints[key];
    }
    return 'Auto';
  }

  static detect(rom) {
    if (rom.length <= 0x10000) return 'Normal';
    const sets = [
      ['ASCII8', [0x6000, 0x6800, 0x7000, 0x7800]],
      ['KonamiSCC', [0x5000, 0x7000, 0x9000, 0xB000]],
      ['Konami', [0x6000, 0x8000, 0xA000]],
      ['ASCII16', [0x6000, 0x7000]]
    ];
    const writes = new Map();
    for (let i = 0; i + 2 < rom.length; i++) {
      if (rom[i] !== 0x32) continue; // LD (nn),A
      const address = rom[i + 1] | rom[i + 2] << 8;
      writes.set(address, (writes.get(address) || 0) + 1);
    }
    const scores = sets.map(([mapper, regs]) => ({
      mapper, full: regs.every(r => writes.has(r)),
      covered: regs.filter(r => writes.has(r)).length,
      count: regs.length, hits: regs.reduce((sum, r) => sum + (writes.get(r) || 0), 0)
    }));
    scores.sort((a, b) => Number(b.full) - Number(a.full) || b.covered - a.covered || b.count - a.count || b.hits - a.hits);
    return scores[0].covered ? scores[0].mapper : 'ASCII8';
  }

  constructor(bytes, name = 'cartridge.rom', requested = 'Auto') {
    if (!MsxCartridge.MAPPERS.includes(requested)) throw new Error('Neznámý mapper cartridge.');
    if (bytes.length < 128 || bytes.length > MsxCartridge.MAX_SIZE) {
      throw new Error('Velikost cartridge musí být mezi 128 bajty a 4 MiB.');
    }
    this.rom = new Uint8Array(bytes);
    this.name = name;
    this.runtime = String.fromCharCode(...this.rom.subarray(10, 16)) === 'MSXB2R' ? 'MSXBAS2ROM' : null;
    this.requested = requested;
    const hint = requested === 'Auto' ? MsxCartridge.hint(name) : requested;
    this.mapper = hint === 'Auto' ? MsxCartridge.detect(this.rom) : hint;
    if (this.mapper === 'Normal' && bytes.length > 0x10000) {
      throw new Error('ROM typu Normal se musí vejít do 64 KiB. Zvolte mapper s bankami.');
    }
    this.unit = this.mapper === 'ASCII16' ? 0x4000 : 0x2000;
    if (this.mapper !== 'Normal' && bytes.length % this.unit) {
      throw new Error(`${this.mapper} vyžaduje celé banky po ${this.unit / 1024} KiB.`);
    }
    this.bankCount = Math.max(1, Math.floor(bytes.length / this.unit));
    this.banks = new Uint16Array(4);
    this.scc = new Uint8Array(256);
    this.setupNormal();
    this.reset();
  }

  setupNormal() {
    const size = this.rom.length;
    let page = size > 0x8000 ? 0 : 1;
    this.mirrored = size <= 0x8000;
    if (size <= 0x8000) {
      for (let pos = 0; pos + 10 <= size; pos += 0x4000) {
        if (this.rom[pos] !== 0x41 || this.rom[pos + 1] !== 0x42) continue;
        let lowest = 0xFFFF, basic = 0;
        for (let off = 2; off <= 8; off += 2) {
          const handler = this.rom[pos + off] | this.rom[pos + off + 1] << 8;
          if (handler) lowest = Math.min(lowest, handler);
          if (off === 8) basic = handler;
        }
        if (lowest === 0xFFFF) continue;
        const handlerPage = lowest >> 14;
        if (size > 0x4000) page = pos === 0 ? (handlerPage === 3 ? 2 : 1) : (handlerPage === 0 ? 0 : 1);
        else {
          page = handlerPage === 2 ? 2 : 1;
          this.mirrored = !(page === 2 && basic && basic >> 14 === 2);
        }
        break;
      }
    }
    this.base = page << 14;
  }

  reset() {
    for (let i = 0; i < 4; i++) this.banks[i] = i % this.bankCount;
    this.sccSelected = false;
    this.scc.fill(0);
  }

  read(address) {
    if (this.mapper === 'Normal') {
      const offset = address - this.base;
      if (offset >= 0 && offset < this.rom.length) return this.rom[offset];
      return this.mirrored ? this.rom[((offset % this.rom.length) + this.rom.length) % this.rom.length] : 0xFF;
    }
    if (address < 0x4000 || address >= 0xC000) return 0xFF;
    if (this.mapper === 'KonamiSCC' && this.sccSelected && address >= 0x9800 && address < 0xA000) {
      return this.scc[address & 255]; // SCC register storage only; no SCC audio.
    }
    const window = Math.floor((address - 0x4000) / this.unit);
    return this.rom[this.banks[window] * this.unit + address % this.unit] ?? 0xFF;
  }

  write(address, value) {
    let bank = -1;
    switch (this.mapper) {
      case 'ASCII8':
        if (address >= 0x6000 && address < 0x8000) bank = (address - 0x6000) >> 11;
        break;
      case 'ASCII16':
        if (address >= 0x6000 && address < 0x6800) bank = 0;
        if (address >= 0x7000 && address < 0x7800) bank = 1;
        break;
      case 'Konami':
        if (address >= 0x6000 && address < 0xC000) bank = (address - 0x4000) >> 13;
        break;
      case 'KonamiSCC':
        if (address >= 0x5000 && address < 0x5800) bank = 0;
        else if (address >= 0x7000 && address < 0x7800) bank = 1;
        else if (address >= 0x9000 && address < 0x9800) {
          bank = 2;
          this.sccSelected = (value & 0x3F) === 0x3F;
        } else if (this.sccSelected && address >= 0x9800 && address < 0xA000) this.scc[address & 255] = value;
        else if (address >= 0xB000 && address < 0xB800) bank = 3;
        break;
    }
    if (bank >= 0) this.banks[bank] = value % this.bankCount;
  }
}

window.MsxCartridge = MsxCartridge;
