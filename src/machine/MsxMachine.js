'use strict';

// Device wiring follows picoM8's msx1_bus.c (MIT).
class MsxMachine {
  static CPU_HZ = 3_579_545;
  static FPS = 50;

  constructor() {
    this.memory = new MsxMemory();
    this.vdp = new TMS9918();
    this.keyboard = new MsxKeyboard();
    this.joystick = new MsxJoystick();
    this.psg = new AY8910();
    this.psg.readPortA = value => this.joystick.read(value);
    this.unusedBios = new Uint8Array(0x8000);
    for (const [start, end] of window.MSX_CBIOS_PADDING_RANGES || []) this.unusedBios.fill(1, start, end);
    this.bus = {
      mem_read: address => this.memory.read8(address),
      mem_write: (address, value) => this.memory.write8(address, value),
      io_read: port => this.ioRead(port),
      io_write: (port, value) => this.ioWrite(port, value)
    };
    this.cpu = new Z80(this.bus);
    this.reset();
  }

  reset(cold = true) {
    this.memory.reset(cold);
    this.vdp.vram.fill(0);
    this.vdp.reset();
    this.psg.reset();
    this.keyboard.reset();
    this.joystick.reset();
    this.ppiC = 0;
    this.ppiControl = 0x9B;
    this.totalCycles = this.totalFrames = this.interruptCount = this.cycleDebt = 0;
    this.cpu.reset();
    this.audio?.reset();
  }

  ioRead(port) {
    switch (port & 255) {
      case 0x98: return this.vdp.readData();
      case 0x99: return this.vdp.readStatus();
      case 0xA2: return this.psg.read();
      case 0xA8: return this.memory.primary;
      case 0xA9: return this.keyboard.readRow(this.ppiC & 15);
      case 0xAA: return this.ppiC;
      case 0xAB: return this.ppiControl;
      default: return 0xFF;
    }
  }

  ioWrite(port, value) {
    value &= 255;
    switch (port & 255) {
      case 0x98: this.vdp.writeData(value); break;
      case 0x99: this.vdp.writeControl(value); break;
      case 0xA0: this.psg.select(value); break;
      case 0xA1: this.psg.write(value); break;
      case 0xA8: this.memory.primary = value; break;
      case 0xAA: this.ppiC = value; break;
      case 0xAB:
        if (value & 0x80) {
          this.ppiControl = value;
          this.memory.primary = this.ppiC = 0;
        } else {
          const mask = 1 << (value >> 1 & 7);
          this.ppiC = value & 1 ? this.ppiC | mask : this.ppiC & ~mask;
        }
        break;
    }
  }

  serviceInterrupt() {
    if (!(this.vdp.status & 0x80) || !this.vdp.interruptEnabled) return;
    const state = this.cpu.getState();
    if (!state.iff1 || state.do_delayed_ei) return;
    this.cpu.interrupt(false, 0xFF);
    this.interruptCount++;
  }

  runCpuFrame() {
    // Carry instruction overshoot into the next frame rather than losing it.
    const target = Math.round((this.totalFrames + 1) * MsxMachine.CPU_HZ / MsxMachine.FPS)
      - Math.round(this.totalFrames * MsxMachine.CPU_HZ / MsxMachine.FPS);
    let cycles = this.cycleDebt;
    while (cycles < target) {
      if (!this.memory.customBios) {
        const pc = this.cpu.getPC();
        if (this.unusedBios[pc] && this.memory.slot(pc) === 0) {
          const message = this.memory.cartridge?.runtime === 'MSXBAS2ROM'
            ? 'Tato cartridge potřebuje BIOS MSX s BASICem. Tlačítkem Nahrát BIOS vyberte svůj vlastní 32KB dump.'
            : 'Cartridge narazila na neimplementovanou část C-BIOS. Tlačítkem Nahrát BIOS nahrajte vlastní firmware MSX.';
          const error = new Error(message);
          error.firmwareAddress = pc;
          throw error;
        }
      }
      cycles += this.cpu.run_instruction();
      this.serviceInterrupt();
    }
    this.totalCycles += cycles - this.cycleDebt;
    this.cycleDebt = cycles - target;
    this.totalFrames++;
    // Sprite status must advance even if the browser skips presentation.
    this.vdp.renderFrame();
    this.vdp.beginVBlank();
    this.serviceInterrupt();
    return cycles;
  }
}

window.MsxMachine = MsxMachine;
