'use strict';

// Register interface and envelope behavior follow picoM8's ay8910.c (MIT).
// This file runs both as a browser script and inside an AudioWorklet.
class AY8910 {
  static CLOCK_HZ = 3_579_545 / 2;
  // Measured AY-3-8910 DAC levels (ayumi's AY table), full channel = 2048.
  // The steps are uneven, 1.5 to 4 dB, not an ideal 3 dB ladder.
  static LEVELS = [0, 20, 30, 43, 63, 93, 132, 220, 259, 420, 598, 764, 1009, 1301, 1650, 2048];
  static MASKS = [255, 15, 255, 15, 255, 15, 31, 255, 31, 31, 31, 255, 255, 15, 255, 255];

  constructor() { this.regs = new Uint8Array(16); this.reset(); }

  reset() {
    // The chip clears every register: tones and noise enabled at volume 0
    // (silent), both I/O ports inputs.
    this.regs.fill(0);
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
  // Port B pins: the output latch when R7 bit 7 makes it an output,
  // otherwise nothing drives them and they float high.
  portBPins() { return this.regs[7] & 0x80 ? this.regs[15] : 0xFF; }
  read() {
    if (this.address === 14 && !(this.regs[7] & 0x40)) return this.readPortA?.(this.portBPins()) ?? 0xFF;
    if (this.address === 15 && !(this.regs[7] & 0x80)) return 0xFF;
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

  // Share of the sample the tone output is high (0..1; the phase runs 0..1
  // with the first half high). The square wave is box-filtered: the step is
  // under half a cycle, so at most one edge falls inside the sample. An
  // ultrasonic tone (period <= 7 on MSX) is held high like a disabled one, so
  // volume sample playback over a period-0 tone keeps working.
  toneFraction(ch, step) {
    if (step >= 0.5) return 1;
    const oldPhase = this.tonePhase[ch];
    let phase = oldPhase + step;
    let high;
    if (phase < 0.5) high = 1;
    else if (oldPhase < 0.5) high = 1 - (phase - 0.5) / step;
    else if (phase < 1) high = 0;
    else high = (phase - 1) / step;
    if (phase >= 1) phase -= 1;
    this.tonePhase[ch] = phase;
    return high;
  }

  render(output, sampleRate) {
    // Tone, noise and envelope steps all run at clock / (16 * period);
    // period 0 behaves as 1.
    const clock = AY8910.CLOCK_HZ / (16 * sampleRate);
    const tones = [0, 1, 2].map(ch => clock / Math.max(1, this.regs[ch * 2] | this.regs[ch * 2 + 1] << 8));
    const noiseStep = clock / Math.max(1, this.regs[6]);
    const envStep = clock / Math.max(1, this.regs[11] | this.regs[12] << 8);
    const mixer = this.regs[7];
    for (let i = 0; i < output.length; i++) {
      // Noise: 17-bit LFSR, taps 0 and 3. Several shifts can fall in one
      // sample (periods 1-3); the output is the average of the levels.
      this.noisePhase += noiseStep;
      let shifts = 0;
      let noiseHigh = this.lfsr & 1;
      while (this.noisePhase >= 1) {
        this.noisePhase--;
        this.lfsr = (this.lfsr >>> 1) | (((this.lfsr ^ (this.lfsr >>> 3)) & 1) << 16);
        noiseHigh += this.lfsr & 1;
        shifts++;
      }
      const noiseFraction = noiseHigh / (shifts + 1);

      // Envelope: one of the sixteen steps, or the mean of several when more
      // fall in one sample (small periods, the "buzzer" effect).
      this.envPhase += envStep;
      let steps = 0;
      let envSum = AY8910.LEVELS[this.envLevel];
      while (this.envPhase >= 1) {
        this.envPhase--;
        this.advanceEnvelope();
        envSum += AY8910.LEVELS[this.envLevel];
        steps++;
      }
      const envAmp = envSum / (steps + 1);

      let sum = 0;
      for (let ch = 0; ch < 3; ch++) {
        let tone = this.toneFraction(ch, tones[ch]);      // phase always runs
        // A channel switched off in the mixer holds 1, so both are ANDed.
        if (mixer & 1 << ch) tone = 1;
        const noise = mixer & 1 << (ch + 3) ? 1 : noiseFraction;
        const level = tone * noise;
        const volume = this.regs[8 + ch];
        const amp = volume & 16 ? envAmp : AY8910.LEVELS[volume & 15];
        sum += amp * (2 * level - 1);                     // high = +amp, low = -amp
      }
      output[i] = sum / 24576;
    }
  }
}

globalThis.AY8910 = AY8910;
