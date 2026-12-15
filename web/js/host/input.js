// The ST's keyboard, joystick and mouse from the browser, for STEmu (from PCEmu's, by HEWCO).
// GPL v2 or later, see LICENSE.
//
// Every key goes to the ST's keyboard (as its IKBD scan codes; keys.js says which key is
// which, with Undo and Help on F11 and F12), except the page's hotkeys. Keys can also move the
// joystick in port 1 (config `joystick.keys`), as can gamepads (the d-pad and left stick, the
// south or west button as fire; a second gamepad is the joystick in port 0, where the mouse
// is, for the games that read two) and the touch controls. The mouse: captured (pointer lock:
// its movements as the IKBD's counts), or followed over the picture.

import { SCAN } from '../emu/keys.js';
import { JOY } from '../emu/st.js';

export const JOY_BUTTONS = ['up', 'down', 'left', 'right', 'fire1'];
export const JOY_LABELS = { up: 'Up', down: 'Down', left: 'Left', right: 'Right', fire1: 'Fire' };
export const JOY_BITS = { up: JOY.UP, down: JOY.DOWN, left: JOY.LEFT, right: JOY.RIGHT, fire1: JOY.FIRE1 };
// no keys move the joystick unless the config says so (they all go to the keyboard)
export const DEFAULT_JOY_KEYS = { up: [], down: [], left: [], right: [], fire1: [] };

export function keyLabel(code) {
  const names = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: 'Space',
    ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl', ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift',
    AltLeft: 'Left Alt', AltRight: 'Right Alt', Enter: 'Return', NumpadEnter: 'Enter', Backspace: 'Backspace',
    F11: 'Undo (F11)', F12: 'Help (F12)',
  };
  if (names[code]) return names[code];
  let m = /^Key([A-Z])$/.exec(code) || /^Digit([0-9])$/.exec(code);
  if (m) return m[1];
  m = /^Numpad(.+)$/.exec(code);
  if (m) return 'Num ' + m[1];
  return code;
}

export class Input {
  constructor(opts = {}) {
    this.machine = null;
    this.setJoyKeys(opts.joyKeys || DEFAULT_JOY_KEYS);
    this.joyKeysOnly = !!opts.joyKeysOnly; // keys that move the joystick don't also type
    this.gamepadEnabled = opts.gamepad !== false;
    this.down = new Set(); // keys held, by code
    this.keyBits = 0; this.touchBits = 0; this.padBits = 0; this.padBits0 = 0;
    this.hotkeys = {};
    this.enabled = true;
    this.mouseButtons = 0;
    this.mouseMode = opts.mouse || 'capture'; // 'capture', 'absolute' or 'off'
    this.renderer = null;
    this.rest = { x: 0, y: 0 }; // the parts of a count not yet sent
  }

  setMachine(m) {
    this.machine = m;
    this.down.clear();
    this.keyBits = 0;
    this.mouseButtons = 0;
    this.pushJoystick();
  }

  setJoyKeys(map) {
    this.joyConfig = map;
    this.joyMap = new Map();
    for (const [name, codes] of Object.entries(map)) for (const c of [].concat(codes || [])) if (c) this.joyMap.set(c, JOY_BITS[name] || 0);
  }

  attach(target = window) {
    target.addEventListener('keydown', (e) => this.keyDown(e));
    target.addEventListener('keyup', (e) => this.keyUp(e));
    window.addEventListener('blur', () => this.releaseAll());
  }

  keyDown(e) {
    if (!this.enabled) return;
    const hk = (e.shiftKey && this.hotkeys['Shift+' + e.code]) || this.hotkeys[e.code];
    if (hk && !e.repeat) { e.preventDefault(); hk(); return; }
    if (e.metaKey) return;
    const known = SCAN[e.code] !== undefined, joy = this.joyMap.get(e.code);
    if (!known && joy === undefined) return;
    e.preventDefault();
    // (a key held is sent once, as the ST's keyboard sends it: the browser's repeats are left out)
    if (this.down.has(e.code)) return;
    this.down.add(e.code);
    if (joy !== undefined) { this.keyBits |= joy; this.pushJoystick(); }
    if (known && !(joy !== undefined && this.joyKeysOnly) && this.machine) this.machine.key(e.code, true);
  }

  keyUp(e) {
    if (!this.down.has(e.code)) return;
    e.preventDefault();
    this.down.delete(e.code);
    this.updateJoyKeys();
    const joy = this.joyMap.get(e.code);
    if (SCAN[e.code] !== undefined && !(joy !== undefined && this.joyKeysOnly) && this.machine) this.machine.key(e.code, false);
  }

  updateJoyKeys() {
    let bits = 0;
    for (const c of this.down) bits |= this.joyMap.get(c) || 0;
    this.keyBits = bits;
    this.pushJoystick();
  }

  releaseAll() {
    if (this.machine) for (const c of this.down) if (SCAN[c] !== undefined) this.machine.key(c, false);
    this.down.clear();
    this.keyBits = 0;
    this.touchBits = 0;
    this.pushJoystick();
  }

  setTouch(bits) {
    this.touchBits = bits;
    this.pushJoystick();
  }

  pushJoystick() {
    const m = this.machine;
    if (!m) return;
    const bits = this.keyBits | this.padBits | this.touchBits;
    if (bits !== this.sent1) { m.setJoystick(bits, 1); this.sent1 = bits; }
    if (this.padBits0 !== this.sent0) { m.setJoystick(this.padBits0, 0); this.sent0 = this.padBits0; }
  }

  pollGamepads() {
    if (!this.gamepadEnabled || !navigator.getGamepads) return;
    const bitsOf = [0, 0];
    let n = 0;
    for (const gp of navigator.getGamepads()) {
      if (!gp || !gp.connected || n > 1) continue;
      const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      const press = (i) => gp.buttons[i] && gp.buttons[i].pressed;
      let bits = 0;
      if (press(12) || ay < -0.5) bits |= JOY.UP;
      if (press(13) || ay > 0.5) bits |= JOY.DOWN;
      if (press(14) || ax < -0.5) bits |= JOY.LEFT;
      if (press(15) || ax > 0.5) bits |= JOY.RIGHT;
      if (press(0) || press(2) || press(1) || press(3)) bits |= JOY.FIRE1;
      bitsOf[n++] = bits;
    }
    if (bitsOf[0] !== this.padBits || bitsOf[1] !== this.padBits0) {
      this.padBits = bitsOf[0];
      this.padBits0 = bitsOf[1];
      this.pushJoystick();
    }
  }

  // ---------------------------------------------------------------- the mouse
  attachMouse(canvas, renderer) {
    this.renderer = renderer;
    const buttonsOf = (e) => (e.buttons & 1 ? 1 : 0) | (e.buttons & 2 ? 2 : 0);
    canvas.addEventListener('contextmenu', (e) => { if (this.mouseMode !== 'off') e.preventDefault(); });
    canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled || this.mouseMode === 'off' || !this.machine) return;
      if (this.mouseMode === 'capture' && document.pointerLockElement !== canvas) {
        if (canvas.requestPointerLock) canvas.requestPointerLock();
        return;
      }
      this.mouseButtons = buttonsOf(e);
      this.sendMouse(e);
    });
    window.addEventListener('mouseup', (e) => {
      if (this.mouseMode === 'off' || !this.machine) return;
      if (this.mouseMode === 'capture' && document.pointerLockElement !== canvas) return;
      this.mouseButtons = buttonsOf(e);
      this.sendMouse(e);
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled || this.mouseMode === 'off' || !this.machine) return;
      if (this.mouseMode === 'capture' && document.pointerLockElement !== canvas) return;
      this.sendMouse(e);
    });
  }

  sendMouse(e) {
    const m = this.machine;
    if (this.mouseMode === 'capture') {
      // the browser's pixels to the mouse's counts (about one a low-resolution pixel at the
      // picture's size on the page), the fractions carried over
      const fw = m.video && m.video.mono ? 704 : 384;
      const scale = this.renderer && this.renderer.viewport.w ? fw / (this.renderer.viewport.w / (this.renderer.dpr || 1)) : 1;
      this.rest.x += (e.movementX || 0) * scale;
      this.rest.y += (e.movementY || 0) * scale;
      const dx = Math.trunc(this.rest.x), dy = Math.trunc(this.rest.y);
      this.rest.x -= dx; this.rest.y -= dy;
      m.moveMouse(dx, dy, this.mouseButtons);
      return;
    }
    // over the picture: its place in low resolution's 320 x 200 (the border left out), or in
    // high resolution's 640 x 400 on the monochrome monitor
    const p = this.renderer.toPicture(e.clientX, e.clientY);
    if (!p.inside && !this.mouseButtons) return;
    if (m.video && m.video.mono) {
      const x = Math.round(p.x * 704 - 32), y = Math.round(p.y * 528 - 64);
      m.setMouse(Math.max(0, Math.min(639, x)), Math.max(0, Math.min(399, y)), this.mouseButtons);
      return;
    }
    // (a frame 384 or, with the side borders open, 464 low resolution pixels wide)
    const v = m.video, bw = v ? v.width / (v.cpc || 1) : 384, left = v ? v.left / (v.cpc || 1) : 32;
    const x = Math.round(p.x * bw - left), y = Math.round(p.y * 276 - 29);
    m.setMouse(Math.max(0, Math.min(319, x)), Math.max(0, Math.min(199, y)), this.mouseButtons);
  }
}
