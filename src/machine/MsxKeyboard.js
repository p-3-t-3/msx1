'use strict';

class MsxKeyboard {
  static KEYS = (() => {
    const map = {};
    const row = (index, codes) => codes.split(' ').forEach((code, bit) => { if (code !== '-') map[code] = [index, bit]; });
    row(0, 'Digit0 Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7');
    row(1, 'Digit8 Digit9 Minus Equal Backslash BracketLeft BracketRight Semicolon');
    row(2, 'Quote Backquote Comma Period Slash - KeyA KeyB');
    row(3, 'KeyC KeyD KeyE KeyF KeyG KeyH KeyI KeyJ');
    row(4, 'KeyK KeyL KeyM KeyN KeyO KeyP KeyQ KeyR');
    row(5, 'KeyS KeyT KeyU KeyV KeyW KeyX KeyY KeyZ');
    row(6, 'ShiftLeft ControlLeft AltLeft CapsLock AltRight F1 F2 F3');
    row(7, 'F4 F5 Escape Tab Pause Backspace End Enter');
    row(8, 'Space Home Insert Delete ArrowLeft ArrowUp ArrowDown ArrowRight');
    map.ShiftRight = map.ShiftLeft;
    map.ControlRight = map.ControlLeft;
    map.PrintScreen = map.Pause;
    map.IntlBackslash = map.Backslash;
    map.NumpadEnter = map.Enter;
    for (let i = 0; i <= 9; i++) map[`Numpad${i}`] = map[`Digit${i}`];
    map.NumpadDecimal = map.Period;
    return Object.freeze(map);
  })();

  constructor() { this.pressed = new Set(); }
  reset() { this.pressed.clear(); }
  keyDown(event) { if (!this.handles(event.code)) return false; this.pressed.add(event.code); return true; }
  keyUp(event) { return this.pressed.delete(event.code); }
  handles(code) { return !!MsxKeyboard.KEYS[code] || /^F(6|7|8|9|10)$/.test(code); }

  readRow(row) {
    if (row < 0 || row >= 11) return 0xFF;
    let value = 0xFF;
    for (const code of this.pressed) {
      let key = MsxKeyboard.KEYS[code];
      if (/^F(6|7|8|9|10)$/.test(code)) {
        if (row === 6) value &= ~1; // F6-F10 = SHIFT + F1-F5.
        key = MsxKeyboard.KEYS[`F${Number(code.slice(1)) - 5}`];
      }
      if (key && key[0] === row) value &= ~(1 << key[1]);
    }
    return value;
  }
}

window.MsxKeyboard = MsxKeyboard;
