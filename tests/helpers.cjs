'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const sources = ['cpu/Z80', 'video/TMS9918', 'machine/CBios', 'machine/MsxCartridge',
  'machine/MsxMemory', 'machine/MsxKeyboard', 'machine/MsxJoystick', 'audio/AY8910', 'machine/MsxMachine',
  'snapshot/ESnap', 'snapshot/MsxSnapshot'];

function context(extra = {}) {
  const sandbox = { console, TextEncoder, TextDecoder, setTimeout, clearTimeout,
    atob: b => Buffer.from(b, 'base64').toString('binary'), ...extra };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const name of sources) vm.runInContext(fs.readFileSync(path.join(root, 'src', name + '.js'), 'utf8'), sandbox, { filename: name });
  return sandbox;
}
function frames(machine, count) { for (let i = 0; i < count; i++) machine.runCpuFrame(); }
module.exports = { context, frames, root };
