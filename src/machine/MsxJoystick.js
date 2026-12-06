'use strict';

class MsxJoystick {
  static KEYS = { ArrowUp: 0, ArrowDown: 1, ArrowLeft: 2, ArrowRight: 3, Space: 4, KeyN: 5 };
  constructor() {
    this.pressed = new Set(); this.gamepads = [0, 0]; this.gamepadSlots = [null, null];
  }
  reset() { this.pressed.clear(); this.gamepads.fill(0); }
  keyDown(event) {
    if (!(event.code in MsxJoystick.KEYS)) return false;
    this.pressed.add(event.code);
    return true;
  }
  keyUp(event) { return this.pressed.delete(event.code); }
  pollGamepads(pads = []) {
    this.gamepads.fill(0);
    const connected = new Map();
    Array.from(pads).forEach((pad, position) => {
      if (pad && pad.connected !== false) connected.set(pad.index ?? position, pad);
    });
    this.gamepadSlots = this.gamepadSlots.map(index => connected.has(index) ? index : null);
    for (const index of connected.keys()) {
      if (this.gamepadSlots.includes(index)) continue;
      const available = this.gamepadSlots.indexOf(null);
      if (available >= 0) this.gamepadSlots[available] = index;
    }
    const assigned = this.gamepadSlots.map(index => connected.get(index) || null);
    for (let port = 0; port < 2; port++) {
      const pad = assigned[port];
      if (!pad) continue;
      const pressed = i => !!pad.buttons?.[i]?.pressed;
      const x = pad.axes?.[0] || 0, y = pad.axes?.[1] || 0;
      let bits = 0;
      if (y < -0.35 || pressed(12)) bits |= 1;
      if (y > 0.35 || pressed(13)) bits |= 2;
      if (x < -0.35 || pressed(14)) bits |= 4;
      if (x > 0.35 || pressed(15)) bits |= 8;
      if (pressed(0)) bits |= 16;
      if (pressed(1)) bits |= 32;
      this.gamepads[port] = bits;
    }
    return assigned;
  }
  read(portB) {
    const connector = portB >> 6 & 1;
    let value = 0xFF;
    if (!(portB & (connector ? 0x20 : 0x10))) {
      value &= ~this.gamepads[connector];
      if (!connector) for (const code of this.pressed) value &= ~(1 << MsxJoystick.KEYS[code]);
    }
    // Port B's open-collector trigger outputs also pull input lines low.
    value &= 0xCF | ((portB >> (connector * 2) & 3) << 4);
    return value;
  }
}

window.MsxJoystick = MsxJoystick;
