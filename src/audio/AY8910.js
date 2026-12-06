'use strict';

// Register interface and envelope behavior follow picoM8's ay8910.c (MIT).
// This file runs both as a browser script and inside an AudioWorklet.
class AY8910 {
  static CLOCK_HZ = 3_579_545 / 2;
  static LEVELS = [0, 18, 25, 36, 51, 72, 102, 145, 205, 290, 410, 579, 819, 1159, 1638, 2048];
  static MASKS = [255, 15, 255, 15, 255, 15, 31, 255, 31, 31, 31, 255, 255, 15, 255, 255];

  constructor() { this.regs = new Uint8Array(16); this.reset(); }

  reset() {
    this.regs.fill(0);
    this.regs[7] = 0x3F;
    this.regs[14] = this.regs[15] = 0xFF;
    this.address = 0;
    this.tonePhase = [0, 0, 0];
    this.noisePhase = 0;
    this.lfsr = 1;
    this.envPhase = 0;
    this.envIndex = 0;
    this.envLevel = 0;
    this.envAttack = false;
    this.envHolding = true;
    this.writeCount = 0;
  }

  select(value) { this.address = value & 15; }
  getState() {
    return {
      regs: Array.from(this.regs), address: this.address,
      tonePhase: this.tonePhase.slice(), noisePhase: this.noisePhase,
      lfsr: this.lfsr, envPhase: this.envPhase, envIndex: this.envIndex,
      envLevel: this.envLevel, envAttack: this.envAttack, envHolding: this.envHolding,
      writeCount: this.writeCount
    };
  }
  static validateState(state) {
    const integer = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
    const phase = n => Number.isFinite(n) && n >= 0 && n < 1;
    if (!state || !Array.isArray(state.regs) || state.regs.length !== 16 ||
        !state.regs.every((n, reg) => integer(n, AY8910.MASKS[reg])) ||
        !integer(state.address, 15) || !Array.isArray(state.tonePhase) ||
        state.tonePhase.length !== 3 || !state.tonePhase.every(phase) ||
        !phase(state.noisePhase) || !phase(state.envPhase) ||
        !integer(state.lfsr, 0x1FFFF) || !state.lfsr ||
        !integer(state.envIndex, 15) || !integer(state.envLevel, 15) ||
        typeof state.envAttack !== 'boolean' || typeof state.envHolding !== 'boolean' ||
        !Number.isSafeInteger(state.writeCount) || state.writeCount < 0) {
      throw new Error('Neplatný stav AY-3-8910 ve snapshotu.');
    }
  }
  setState(state) {
    AY8910.validateState(state);
    this.regs.set(state.regs);
    this.tonePhase = state.tonePhase.slice();
    for (const field of ['address', 'noisePhase', 'lfsr', 'envPhase', 'envIndex',
      'envLevel', 'envAttack', 'envHolding', 'writeCount']) this[field] = state[field];
  }
  read() {
    if (this.address === 14 && !(this.regs[7] & 0x40)) return this.readPortA?.(this.regs[15]) ?? 0xFF;
    return this.regs[this.address];
  }
  write(value) { this.setRegister(this.address, value); }
  setRegister(reg, value) {
    value &= AY8910.MASKS[reg];
    this.regs[reg] = value;
    this.writeCount++;
    if (reg === 13) {
      this.envPhase = this.envIndex = 0;
      this.envAttack = !!(value & 4);
      this.envHolding = false;
      this.envLevel = this.envAttack ? 0 : 15;
    }
    this.onWrite?.(reg, value);
  }

  advanceEnvelope() {
    if (this.envHolding) return;
    const shape = this.regs[13];
    if (this.envIndex < 15) this.envIndex++;
    else {
      if (!(shape & 8)) { this.envLevel = 0; this.envHolding = true; return; }
      if (shape & 1) {
        if (shape & 2) this.envLevel = 15 - this.envLevel;
        this.envHolding = true;
        return;
      }
      this.envIndex = 0;
      if (shape & 2) this.envAttack = !this.envAttack;
    }
    this.envLevel = this.envAttack ? this.envIndex : 15 - this.envIndex;
  }

  render(output, sampleRate) {
    const clock = AY8910.CLOCK_HZ / (16 * sampleRate);
    const tones = [0, 1, 2].map(ch => clock / Math.max(1, this.regs[ch * 2] | this.regs[ch * 2 + 1] << 8));
    const noiseStep = clock / Math.max(1, this.regs[6]);
    const envStep = clock / Math.max(1, this.regs[11] | this.regs[12] << 8);
    for (let i = 0; i < output.length; i++) {
      this.noisePhase += noiseStep;
      while (this.noisePhase >= 1) {
        this.noisePhase--;
        this.lfsr = (this.lfsr >>> 1) | (((this.lfsr ^ (this.lfsr >>> 3)) & 1) << 16);
      }
      this.envPhase += envStep;
      while (this.envPhase >= 1) { this.envPhase--; this.advanceEnvelope(); }
      let sum = 0;
      for (let ch = 0; ch < 3; ch++) {
        this.tonePhase[ch] = (this.tonePhase[ch] + tones[ch]) % 1;
        const tone = (this.regs[7] & 1 << ch) || this.tonePhase[ch] < 0.5;
        const noise = (this.regs[7] & 1 << (ch + 3)) || (this.lfsr & 1);
        const volume = this.regs[8 + ch];
        const amp = AY8910.LEVELS[volume & 16 ? this.envLevel : volume & 15];
        sum += tone && noise ? amp : -amp;
      }
      output[i] = sum / 24576;
    }
  }
}

globalThis.AY8910 = AY8910;
