'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { context, frames, root } = require('./helpers.cjs');
const { buildDemo } = require('../tools/build-demo.cjs');

function audioHost(options = {}) {
  const calls = [];
  const nodes = [];
  let userGesture = true;
  class Node {
    constructor() {
      this.messages = [];
      this.port = { postMessage: message => this.messages.push(message) };
      this.connections = [];
      nodes.push(this);
    }
    connect(next) { this.connections.push(next); return next; }
    disconnect() { this.connections.length = 0; }
  }
  class AudioContext {
    constructor() {
      this.state = 'suspended'; this.sampleRate = 48000; this.destination = {};
      if (!options.noWorklet) this.audioWorklet = { addModule: async () => {
        calls.push('addModule');
        userGesture = false;
        if (options.failedModule) throw new Error('Cannot load file module');
      } };
    }
    resume() {
      calls.push('resume');
      if (options.requireGesture && !userGesture) return Promise.reject(new Error('Gesture expired'));
      this.state = 'running';
      return Promise.resolve();
    }
    createBiquadFilter() { const filter = new Node(); filter.frequency = {}; return filter; }
    createScriptProcessor() { calls.push('createScriptProcessor'); return new Node(); }
  }
  const s = context({ AudioContext, AudioWorkletNode: Node });
  vm.runInContext(fs.readFileSync(path.join(root, 'src/audio/AYAudio.js'), 'utf8'), s);
  return { s, calls, nodes };
}

test('audio resumes during the click before asynchronous worklet loading', async () => {
  const { s, calls } = audioHost({ requireGesture: true });
  const audio = new s.AYAudio(new s.AY8910());
  await audio.setEnabled(true);
  assert.equal(calls[0], 'resume');
  assert.equal(audio.context.state, 'running');
  assert.equal(audio.backend, 'worklet');
});

for (const options of [{ noWorklet: true }, { failedModule: true }]) {
  test(`diagnostic tone reaches audio output with ${options.noWorklet ? 'no worklet API' : 'a rejected file module'}`, async () => {
    const { s, calls } = audioHost(options);
    const machine = new s.MsxMachine();
    machine.memory.loadCartridge(buildDemo(), 'diagnostic.rom');
    frames(machine, 220);
    const audio = new s.AYAudio(machine.psg);
    await audio.setEnabled(true);
    assert.equal(audio.backend, 'script');
    assert.ok(calls.includes('createScriptProcessor'));
    const output = new Float32Array(2048);
    const process = () => audio.node.onaudioprocess({ outputBuffer: {
      sampleRate: 48000, getChannelData: () => output
    } });
    process(); assert.ok(output.every(value => value === 0));
    machine.keyboard.keyDown({ code: 'Space' }); frames(machine, 2);
    process();
    assert.ok(output.some(value => value < 0));
    assert.ok(output.some(value => value > 0));
    await audio.setEnabled(false);
    const phase = machine.psg.tonePhase[0];
    process(); assert.ok(output.every(value => value === 0));
    assert.equal(machine.psg.tonePhase[0], phase);
    await audio.setEnabled(true);
    process(); assert.ok(output.some(value => value !== 0));
    machine.reset(); process(); assert.ok(output.every(value => value === 0));
  });
}

test('worklet receives initial state and later register writes, without a late unmute', async () => {
  const { s, nodes } = audioHost();
  const psg = new s.AY8910(); psg.setRegister(8, 12);
  const audio = new s.AYAudio(psg);
  const starting = audio.setEnabled(true);
  await audio.setEnabled(false);
  await starting;
  const messages = audio.node.messages;
  assert.equal(messages.find(m => m.type === 'reset').regs[8], 12);
  assert.equal(messages.at(-1).value, false);
  psg.setRegister(8, 0);
  assert.equal(messages.at(-1).type, 'write');
  assert.equal(messages.at(-1).value, 0);
  assert.ok(nodes.some(node => node.connections.includes(audio.context.destination)));
});

test('a worklet processor failure switches to audible fallback output', async () => {
  const { s } = audioHost();
  const psg = new s.AY8910();
  psg.setRegister(0, 254); psg.setRegister(7, 0x3E); psg.setRegister(8, 15);
  const audio = new s.AYAudio(psg);
  await audio.setEnabled(true);
  const worklet = audio.node;
  worklet.onprocessorerror();
  assert.equal(audio.backend, 'script');
  assert.equal(worklet.connections.length, 0);
  const output = new Float32Array(1024);
  audio.node.onaudioprocess({ outputBuffer: { sampleRate: 48000, getChannelData: () => output } });
  assert.ok(output.some(value => value < 0) && output.some(value => value > 0));
});

test('snapshot audio capture combines live oscillator phases with CPU register selection', async () => {
  const { s } = audioHost();
  const psg = new s.AY8910();
  const audio = new s.AYAudio(psg);
  await audio.setEnabled(true);
  psg.select(14);
  await audio.setEnabled(false);
  const result = audio.captureState();
  const request = audio.node.messages.at(-1);
  assert.equal(request.type, 'capture');
  const worker = new s.AY8910();
  worker.setRegister(8, 15); worker.render(new Float32Array(333), 48000);
  const state = worker.getState();
  audio.node.port.onmessage({ data: { type: 'state', requestId: request.requestId, state } });
  const captured = await result;
  assert.equal(captured.address, 14);
  assert.equal(captured.regs[8], psg.regs[8]);
  assert.equal(captured.tonePhase[0], state.tonePhase[0]);
  psg.setState(captured); audio.reset();
  assert.equal(audio.node.messages.at(-1).state.tonePhase[0], state.tonePhase[0]);
});
