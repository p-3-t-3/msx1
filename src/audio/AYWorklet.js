import './AY8910.js';

class AYProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.psg = new globalThis.AY8910();
    this.enabled = false;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'write') this.psg.setRegister(data.reg, data.value);
      else if (data.type === 'reset') {
        if (data.state) this.psg.setState(data.state);
        else {
          this.psg.reset();
          data.regs.forEach((value, reg) => this.psg.setRegister(reg, value));
        }
      } else if (data.type === 'capture') {
        this.port.postMessage({ type: 'state', requestId: data.requestId, state: this.psg.getState() });
      } else if (data.type === 'enabled') this.enabled = data.value;
    };
  }
  process(inputs, outputs) {
    const output = outputs[0][0];
    if (this.enabled) this.psg.render(output, sampleRate);
    else output.fill(0);
    return true;
  }
}

registerProcessor('msx-ay8910', AYProcessor);
