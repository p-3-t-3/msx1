'use strict';

// ESNAP MSX1 codec. Shared identity/Z80 binary encoding adapted from SORD.
(function(root) {
  const CPU_ARCH = 'Z80 ';
  const CPU_STATE_VERSION = 1;
  function encodeSystemIdentity(machineId, variant) {
    const id = new TextEncoder().encode(machineId);
    const model = new TextEncoder().encode(variant);
    const bytes = new Uint8Array(4 + id.length + model.length);
    const view = new DataView(bytes.buffer);
    view.setUint16(0, id.length, true);
    view.setUint16(2, model.length, true);
    bytes.set(id, 4);
    bytes.set(model, 4 + id.length);
    return bytes;
  }

  function decodeSystemIdentity(bytes) {
    if (bytes.length < 4) throw new Error('Blok SYS má neplatnou délku.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const idLength = view.getUint16(0, true);
    const variantLength = view.getUint16(2, true);
    if (!idLength || 4 + idLength + variantLength !== bytes.length) throw new Error('Blok SYS je poškozený.');
    return {
      machineId: new TextDecoder().decode(bytes.subarray(4, 4 + idLength)),
      variant: new TextDecoder().decode(bytes.subarray(4 + idLength))
    };
  }

  function flagsToByte(flags) {
    return ((flags.S & 1) << 7) | ((flags.Z & 1) << 6) | ((flags.Y & 1) << 5) |
           ((flags.H & 1) << 4) | ((flags.X & 1) << 3) | ((flags.P & 1) << 2) |
           ((flags.N & 1) << 1) | (flags.C & 1);
  }

  function byteToFlags(value) {
    return {
      S: (value >> 7) & 1, Z: (value >> 6) & 1, Y: (value >> 5) & 1,
      H: (value >> 4) & 1, X: (value >> 3) & 1, P: (value >> 2) & 1,
      N: (value >> 1) & 1, C: value & 1
    };
  }

  function validateCpuState(state) {
    if (!state || typeof state !== 'object') throw new Error('Ve snapshotu chybí stav CPU.');
    const byteFields = ['a','b','c','d','e','h','l','a_prime','b_prime','c_prime','d_prime','e_prime','h_prime','l_prime','i','r'];
    const wordFields = ['ix','iy','sp','pc'];
    const integerIn = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;
    if (!byteFields.every(name => integerIn(state[name], 0xFF)) ||
        !wordFields.every(name => integerIn(state[name], 0xFFFF))) {
      throw new Error('Snapshot obsahuje neplatné registry CPU.');
    }
    for (const name of ['flags', 'flags_prime']) {
      const flags = state[name];
      if (!flags || !['S','Z','Y','H','X','P','N','C'].every(flag => integerIn(flags[flag], 1))) {
        throw new Error('Snapshot obsahuje neplatné příznaky CPU.');
      }
    }
    if (!integerIn(state.imode, 2) || !integerIn(state.iff1, 1) || !integerIn(state.iff2, 1) ||
        typeof state.halted !== 'boolean' || typeof state.do_delayed_di !== 'boolean' ||
        typeof state.do_delayed_ei !== 'boolean' || !Number.isInteger(state.cycle_counter) ||
        state.cycle_counter < 0 || state.cycle_counter > 0xFFFFFFFF) {
      throw new Error('Snapshot obsahuje neplatný řídicí stav CPU.');
    }
  }

  function encodeCpuState(state) {
    validateCpuState(state);
    const bytes = new Uint8Array(40);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < 4; i++) bytes[i] = CPU_ARCH.charCodeAt(i);
    view.setUint16(4, CPU_STATE_VERSION, true);
    view.setUint16(6, 0, true);
    bytes.set([
      state.a, flagsToByte(state.flags), state.b, state.c, state.d, state.e, state.h, state.l,
      state.a_prime, flagsToByte(state.flags_prime), state.b_prime, state.c_prime,
      state.d_prime, state.e_prime, state.h_prime, state.l_prime
    ], 8);
    view.setUint16(24, state.ix, true);
    view.setUint16(26, state.iy, true);
    view.setUint16(28, state.sp, true);
    view.setUint16(30, state.pc, true);
    bytes[32] = state.i;
    bytes[33] = state.r;
    bytes[34] = state.imode;
    bytes[35] = (state.iff1 & 1) | ((state.iff2 & 1) << 1) |
      (+state.halted << 2) | (+state.do_delayed_di << 3) | (+state.do_delayed_ei << 4);
    view.setUint32(36, state.cycle_counter, true);
    return bytes;
  }

  function decodeCpuState(bytes) {
    if (bytes.length !== 40) throw new Error('Blok CPU má neplatnou délku.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const architecture = String.fromCharCode(...bytes.subarray(0, 4));
    if (architecture !== CPU_ARCH) {
      throw new Error(`Snapshot používá nepodporovaný procesor ${architecture.trim() || 'neznámý'}.`);
    }
    if (view.getUint16(4, true) !== CPU_STATE_VERSION || view.getUint16(6, true) !== 0) {
      throw new Error('Nepodporované schéma stavu Z80.');
    }
    const control = bytes[35];
    const state = {
      a: bytes[8], flags: byteToFlags(bytes[9]), b: bytes[10], c: bytes[11],
      d: bytes[12], e: bytes[13], h: bytes[14], l: bytes[15],
      a_prime: bytes[16], flags_prime: byteToFlags(bytes[17]),
      b_prime: bytes[18], c_prime: bytes[19], d_prime: bytes[20], e_prime: bytes[21],
      h_prime: bytes[22], l_prime: bytes[23],
      ix: view.getUint16(24, true), iy: view.getUint16(26, true),
      sp: view.getUint16(28, true), pc: view.getUint16(30, true),
      i: bytes[32], r: bytes[33], imode: bytes[34],
      iff1: control & 1, iff2: (control >> 1) & 1,
      halted: !!(control & 0x04), do_delayed_di: !!(control & 0x08),
      do_delayed_ei: !!(control & 0x10), cycle_counter: view.getUint32(36, true)
    };
    validateCpuState(state);
    return state;
  }


  const MACHINE_ID = 'msx1';
  const VARIANT = 'pal-slot3-2';
  const MAX_SIZE = 5 * 1024 * 1024;
  const prepared = new WeakMap();
  const integer = (n, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  const name = n => typeof n === 'string' && n.length > 0 && n.length <= 255;

  function encodeVdp(vdp) {
    const data = new Uint8Array(0x4010);
    data.set(vdp.vram);
    data.set(vdp.registers, 0x4000);
    data.set([vdp.status, vdp.controlLatch, vdp.controlFirstByte, vdp.readAhead], 0x4008);
    new DataView(data.buffer).setUint16(0x400C, vdp.address, true);
    return data;
  }

  function encodeCartridge(cart) {
    const filename = new TextEncoder().encode(cart.name);
    const data = new Uint8Array(2 + filename.length + cart.rom.length);
    new DataView(data.buffer).setUint16(0, filename.length, true);
    data.set(filename, 2);
    data.set(cart.rom, 2 + filename.length);
    return data;
  }

  function create(machine, options = {}) {
    const ES = root.ESnap;
    const raw = (type, data, media = false) => ES.rawChunk(type, data, { flags: media ? 3 : 1 });
    const json = (type, data) => ES.jsonChunk(type, data, { flags: 1 });
    const time = new Uint8Array(16);
    const view = new DataView(time.buffer);
    view.setBigUint64(0, BigInt(machine.totalCycles), true);
    view.setBigUint64(8, BigInt(machine.totalFrames), true);
    const mem = machine.memory;
    const cart = mem.cartridge;
    const chunks = [
      raw('SYS ', encodeSystemIdentity(MACHINE_ID, VARIANT)),
      ES.jsonChunk('META', { format: 'ESNAP', machineId: MACHINE_ID, variant: VARIANT, emulator: 'MSX1 Webulator' }),
      raw('CPU ', encodeCpuState(machine.cpu.getState())),
      raw('TIME', time), raw('RAM ', mem.ram), raw('ROM ', mem.bios, true),
      raw('VDP ', encodeVdp(machine.vdp)),
      raw('PPI ', new Uint8Array([mem.primary, mem.secondary, machine.ppiC, machine.ppiControl])),
      json('MACH', {
        cpuHz: root.MsxMachine.CPU_HZ, fps: root.MsxMachine.FPS,
        cycleDebt: machine.cycleDebt, interruptCount: machine.interruptCount,
        biosName: mem.biosName, customBios: mem.customBios
      }),
      json('AY  ', options.psgState || machine.psg.getState()),
      raw('EXEC', new Uint8Array([options.paused ? 1 : 0]))
    ];
    if (cart) chunks.push(
      raw('CART', encodeCartridge(cart), true),
      json('MAPR', { mapper: cart.mapper, requested: cart.requested,
        banks: Array.from(cart.banks), sccSelected: cart.sccSelected, scc: Array.from(cart.scc) })
    );
    const result = ES.encode(chunks);
    // Enforce exactly the same invariants for locally generated files.
    parse(result);
    return result;
  }

  function parse(buffer) {
    const bytes = ArrayBuffer.isView(buffer)
      ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer);
    if (bytes.byteLength > MAX_SIZE) throw new Error('Snapshot je větší než 5 MiB.');
    const ES = root.ESnap;
    const container = ES.decode(bytes);
    const known = new Set(['SYS ', 'META', 'CPU ', 'TIME', 'RAM ', 'ROM ', 'VDP ', 'PPI ', 'MACH', 'AY  ', 'EXEC', 'CART', 'MAPR']);
    for (const chunk of container.chunks) {
      if ((!known.has(chunk.type) || chunk.instance !== 0) && (chunk.flags & 1)) {
        throw new Error(`Snapshot vyžaduje nepodporovanou součást: ${chunk.type}/${chunk.instance}.`);
      }
    }
    const chunk = (type, length, json = false, required = true) => {
      const c = ES.findChunk(container, type, 0, required);
      if (!c) return null;
      if (c.schema !== 1 || c.encoding !== (json ? ES.Encoding.JSON : ES.Encoding.RAW) || (c.flags & ~3)) {
        throw new Error(`Nepodporované schéma snapshotu: ${type}.`);
      }
      if (length !== null && c.data.length !== length) throw new Error(`Neplatná délka bloku ${type} ve snapshotu.`);
      return json ? ES.parseJsonChunk(c) : c.data;
    };
    const identity = decodeSystemIdentity(chunk('SYS ', null));
    if (identity.machineId !== MACHINE_ID || identity.variant !== VARIANT) {
      throw new Error('Snapshot není pro konfiguraci MSX1 PAL.');
    }
    const meta = chunk('META', null, true, false);
    if (meta && (meta.machineId !== MACHINE_ID || meta.variant !== VARIANT || meta.format !== 'ESNAP')) {
      throw new Error('Metadata snapshotu neodpovídají konfiguraci MSX1.');
    }
    const cpuBytes = chunk('CPU ', 40);
    if (cpuBytes[35] & 0xE0) throw new Error('Neznámé řídicí příznaky Z80.');
    const cpu = decodeCpuState(cpuBytes);
    if (cpu.cycle_counter > 1_000_000) throw new Error('Nepodporovaný počet čekajících cyklů Z80.');
    const time = chunk('TIME', 16);
    const tv = new DataView(time.buffer, time.byteOffset, time.byteLength);
    const totalCycles = Number(tv.getBigUint64(0, true));
    const totalFrames = Number(tv.getBigUint64(8, true));
    if (!integer(totalCycles) || !integer(totalFrames, Math.floor(Number.MAX_SAFE_INTEGER / 71591) - 1)) {
      throw new Error('Neplatné čítače času ve snapshotu.');
    }
    const ram = chunk('RAM ', 0x10000), bios = chunk('ROM ', 0x8000);
    const vdp = chunk('VDP ', 0x4010), ppi = chunk('PPI ', 4);
    const vv = new DataView(vdp.buffer, vdp.byteOffset, vdp.byteLength);
    if (vdp[0x4009] > 1 || vv.getUint16(0x400C, true) >= 0x4000 || vv.getUint16(0x400E, true)) {
      throw new Error('Neplatný stav portů VDP.');
    }
    const mach = chunk('MACH', null, true);
    if (!mach || mach.cpuHz !== root.MsxMachine.CPU_HZ || mach.fps !== root.MsxMachine.FPS ||
        !integer(mach.cycleDebt, 1_000_000) || !integer(mach.interruptCount) ||
        !name(mach.biosName) || typeof mach.customBios !== 'boolean') {
      throw new Error('Neplatný stav počítače MSX.');
    }
    if (!mach.customBios) {
      if (!root.MsxMemory.isBundledBios(bios, true)) throw new Error('Přiložený C-BIOS neodpovídá snapshotu.');
    }
    const psg = chunk('AY  ', null, true);
    root.AY8910.validateState(psg);
    const exec = chunk('EXEC', 1);
    if (exec[0] > 1) throw new Error('Neplatný stav pauzy ve snapshotu.');
    const cartBytes = chunk('CART', null, false, false);
    const mapper = chunk('MAPR', null, true, false);
    let cartridge = null;
    if (!!cartBytes !== !!mapper) throw new Error('Data cartridge a stav mapperu musí být ve snapshotu spolu.');
    if (cartBytes) {
      if (cartBytes.length < 2) throw new Error('Neplatná cartridge ve snapshotu.');
      const length = new DataView(cartBytes.buffer, cartBytes.byteOffset, cartBytes.byteLength).getUint16(0, true);
      if (!length || 2 + length > cartBytes.length) throw new Error('Neplatný název souboru cartridge.');
      const filename = new TextDecoder('utf-8', { fatal: true }).decode(cartBytes.subarray(2, 2 + length));
      if (!name(filename) || !mapper || !root.MsxCartridge.MAPPERS.slice(1).includes(mapper.mapper) ||
          !root.MsxCartridge.MAPPERS.includes(mapper.requested)) throw new Error('Neplatná identita mapperu cartridge.');
      const rom = cartBytes.slice(2 + length);
      const candidate = new root.MsxCartridge(rom, filename, mapper.mapper);
      if (!Array.isArray(mapper.banks) || mapper.banks.length !== 4 ||
          !mapper.banks.every(n => integer(n, candidate.bankCount - 1)) ||
          typeof mapper.sccSelected !== 'boolean' || !Array.isArray(mapper.scc) ||
          mapper.scc.length !== 256 || !mapper.scc.every(n => integer(n, 255))) {
        throw new Error('Neplatný stav bank nebo SCC cartridge.');
      }
      cartridge = { rom, filename, mapper };
    }
    // Keep validated data private so callers cannot mutate it between parse/apply.
    const result = Object.freeze({ machineId: MACHINE_ID, variant: VARIANT,
      paused: !!exec[0], biosName: mach.biosName, cartridgeName: cartridge?.filename || null });
    prepared.set(result, { cpu, totalCycles, totalFrames, ram, bios, vdp, ppi, mach, psg, cartridge });
    return result;
  }

  function apply(machine, parsed) {
    const snap = prepared.get(parsed);
    if (!snap) throw new Error('Snapshot je třeba nejdřív načíst a ověřit.');
    // Stage allocations and media mapping before changing the live machine.
    const mem = new root.MsxMemory();
    mem.bios.set(snap.bios); mem.biosName = snap.mach.biosName; mem.customBios = snap.mach.customBios;
    mem.ram.set(snap.ram); mem.primary = snap.ppi[0]; mem.secondary = snap.ppi[1];
    if (snap.cartridge) {
      const { rom, filename, mapper } = snap.cartridge;
      const cart = mem.loadCartridge(rom, filename, mapper.mapper);
      cart.requested = mapper.requested; cart.banks.set(mapper.banks);
      cart.sccSelected = mapper.sccSelected; cart.scc.set(mapper.scc);
    }
    machine.memory = mem;
    machine.cpu.setState(snap.cpu);
    machine.psg.setState(snap.psg);
    machine.ppiC = snap.ppi[2]; machine.ppiControl = snap.ppi[3];
    machine.totalCycles = snap.totalCycles; machine.totalFrames = snap.totalFrames;
    machine.cycleDebt = snap.mach.cycleDebt; machine.interruptCount = snap.mach.interruptCount;
    const vdp = machine.vdp, bytes = snap.vdp;
    vdp.vram.set(bytes.subarray(0, 0x4000)); vdp.registers.set(bytes.subarray(0x4000, 0x4008));
    vdp.controlLatch = bytes[0x4009]; vdp.controlFirstByte = bytes[0x400A]; vdp.readAhead = bytes[0x400B];
    vdp.address = bytes[0x400C] | bytes[0x400D] << 8;
    vdp.status = bytes[0x4008];
    vdp.renderFrame(); // Rebuild pixels, preserving the exact saved status latch.
    vdp.status = bytes[0x4008];
    machine.keyboard.reset(); machine.joystick.reset();
    machine.audio?.reset();
  }

  root.MsxSnapshot = Object.freeze({ MACHINE_ID, VARIANT, MAX_SIZE, create, parse, apply });
})(globalThis);
