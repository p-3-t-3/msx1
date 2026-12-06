'use strict';

class AYAudio {
  constructor(psg) {
    this.psg = psg;
    this.enabled = false;
    this.context = null;
    this.node = null;
    this.filter = null;
    this.backend = 'not-created';
    this.fallbackReason = '';
    this.initializing = null;
    this.captureId = 0;
    this.captures = new Map();
    psg.onWrite = (reg, value) => {
      if (this.backend === 'worklet') this.node.port.postMessage({ type: 'write', reg, value });
    };
  }
  async setEnabled(value) {
    this.enabled = value;
    this.sendEnabled();
    if (!value) return;
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) throw new Error('Web Audio není k dispozici.');
    if (!this.context) {
      this.context = new AudioContext({ latencyHint: 'interactive' });
      // Browsers may suspend or interrupt the context while the page is in the
      // background (Safari on app switch); bring it back once sound is wanted.
      this.context.onstatechange = () => this.ensureRunning();
    }
    // Unlock within the click, before module loading can expire user activation.
    // Bez gesta (zvuk zapnutý od startu) prohlížeč probuzení odmítne nebo odloží;
    // to není chyba — ensureRunning() to zkusí znovu při prvním kliknutí či klávese.
    const resumed = this.context.state === 'running' ? Promise.resolve()
      : this.context.resume().catch(() => {});
    if (!this.initializing) {
      this.initializing = this.initialize().catch(error => { this.initializing = null; throw error; });
    }
    await Promise.all([resumed, this.initializing]);
    this.sendEnabled();
  }
  async initialize() {
    if (!this.filter) {
      this.filter = this.context.createBiquadFilter();
      this.filter.type = 'highpass';
      this.filter.frequency.value = 20;
      this.filter.connect(this.context.destination);
    }
    try {
      if (!this.context.audioWorklet) throw new Error('AudioWorklet není k dispozici.');
      await this.context.audioWorklet.addModule('src/audio/AYWorklet.js');
      this.node = new AudioWorkletNode(this.context, 'msx-ay8910', { outputChannelCount: [1] });
      this.backend = 'worklet';
      this.node.port.onmessage = ({ data }) => {
        if (data.type !== 'state') return;
        this.captures.get(data.requestId)?.(data.state);
      };
      this.node.connect(this.filter);
      this.node.onprocessorerror = () => {
        try { this.useScriptProcessor(new Error('Procesor AudioWorklet se zastavil.')); }
        catch (error) { this.onError?.(error); }
      };
    } catch (error) {
      // File pages and HTTP hosts may reject modules. Retain the SORD
      // template's legacy audio path with the same AY synthesizer.
      this.useScriptProcessor(error);
    }
    this.reset();
  }
  useScriptProcessor(reason) {
    if (!this.context.createScriptProcessor) throw new Error('Není k dispozici žádný podporovaný zvukový výstup.');
    this.node?.disconnect();
    this.node = this.context.createScriptProcessor(1024, 0, 1);
    this.backend = 'script';
    this.fallbackReason = reason.message;
    this.node.onaudioprocess = event => {
      const output = event.outputBuffer.getChannelData(0);
      if (this.enabled) this.psg.render(output, event.outputBuffer.sampleRate);
      else output.fill(0);
    };
    this.node.connect(this.filter);
  }
  // Safe to call from any user gesture: resumes a context the browser suspended.
  ensureRunning() {
    const context = this.context;
    if (!this.enabled || !context || context.state === 'running' || context.state === 'closed') return;
    context.resume().catch(() => { /* Retried on the next gesture or state change. */ });
  }
  sendEnabled() {
    if (this.backend === 'worklet') this.node.port.postMessage({ type: 'enabled', value: this.enabled });
  }
  reset() {
    if (this.backend === 'worklet') this.node.port.postMessage({
      type: 'reset', regs: Array.from(this.psg.regs), state: this.psg.getState()
    });
  }
  captureState() {
    if (this.backend !== 'worklet') return Promise.resolve(this.psg.getState());
    // Call after disabling audio. The reply follows all prior register writes
    // and the disable message, preserving the live worklet's oscillator state.
    const requestId = ++this.captureId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.captures.delete(requestId);
        reject(new Error('Zachycení stavu zvuku vypršelo; zkuste snapshot uložit znovu.'));
      }, 2000);
      this.captures.set(requestId, state => {
        clearTimeout(timer);
        this.captures.delete(requestId);
        try {
          AY8910.validateState(state);
          // Register selection belongs to the CPU, while phases belong to the
          // renderer. Worklet writes do not update its selected-register latch.
          resolve({ ...state, regs: Array.from(this.psg.regs),
            address: this.psg.address, writeCount: this.psg.writeCount });
        }
        catch (error) { reject(error); }
      });
      this.node.port.postMessage({ type: 'capture', requestId });
    });
  }
  getState() {
    return { backend: this.backend, context: this.context?.state || 'not-created', enabled: this.enabled };
  }
}

window.AYAudio = AYAudio;
