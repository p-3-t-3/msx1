'use strict';

// Slot layout and cold RAM pattern follow picoM8's MSX1 PAL machine (MIT).
class MsxMemory {
  static isBundledBios(bytes, allowLegacy = false) {
    if (bytes.length !== 0x8000) return false;
    const current = atob(window.MSX_CBIOS_BASE64);
    if (bytes.every((value, i) => value === current.charCodeAt(i))) return true;
    if (!allowLegacy || !window.MSX_CBIOS_PADDING_RANGES) return false;
    // Retain both the unmodified release and the earlier RNG-only build in
    // saved states; firmware must not be replaced inside running execution.
    const previous = Uint8Array.from(current, ch => ch.charCodeAt(0));
    for (const patch of window.MSX_CBIOS_LEGACY_CODE_PATCHES || []) previous.set(patch.before, patch.offset);
    if (bytes.every((value, i) => value === previous[i])) return true;
    for (const [start, end] of window.MSX_CBIOS_PADDING_RANGES) previous.fill(0, start, end);
    return bytes.every((value, i) => value === previous[i]);
  }

  constructor() {
    this.ram = new Uint8Array(0x10000);
    this.restoreCBios();
    this.cartridge = null;
    this.reset();
  }

  reset(cold = true) {
    this.primary = 0;
    this.secondary = 0;
    if (cold) for (let i = 0; i < this.ram.length; i++) this.ram[i] = i & 1 ? 0xFF : 0;
    this.cartridge?.reset();
  }

  slot(address) { return this.primary >> ((address >> 14) * 2) & 3; }

  read8(address) {
    address &= 0xFFFF;
    const slot = this.slot(address);
    if (address === 0xFFFF && slot === 3) return this.secondary ^ 0xFF;
    if (slot === 0) return this.bios[address] ?? 0xFF;
    if (slot === 1) return this.cartridge?.read(address) ?? 0xFF;
    if (slot === 3 && (this.secondary >> ((address >> 14) * 2) & 3) === 2) return this.ram[address];
    return 0xFF;
  }

  write8(address, value) {
    address &= 0xFFFF;
    value &= 255;
    const slot = this.slot(address);
    if (address === 0xFFFF && slot === 3) { this.secondary = value; return; }
    if (slot === 1) this.cartridge?.write(address, value);
    else if (slot === 3 && (this.secondary >> ((address >> 14) * 2) & 3) === 2) this.ram[address] = value;
  }

  loadCartridge(bytes, name, mapper = 'Auto') {
    // Construct first, so a rejected ROM leaves the inserted cartridge intact.
    const cartridge = new MsxCartridge(bytes, name, mapper);
    this.cartridge = cartridge;
    return cartridge;
  }

  loadBios(bytes, name = 'Personal MSX BIOS') {
    if (bytes.length !== 0x8000) throw new Error('BIOS MSX1 musí mít přesně 32 KiB.');
    const copy = new Uint8Array(bytes);
    this.bios = copy;
    this.biosName = name;
    this.customBios = true;
  }

  restoreCBios() {
    this.bios = Uint8Array.from(atob(window.MSX_CBIOS_BASE64), ch => ch.charCodeAt(0));
    this.biosName = window.MSX_CBIOS_NAME || 'C-BIOS 0.29a';
    this.customBios = false;
  }
}

window.MsxMemory = MsxMemory;
