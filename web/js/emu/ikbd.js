// The keyboard's ACIA (MC6850 at $FFFC00/$FFFC02) and the keyboard processor (IKBD, a 6301
// with Atari's program) behind it, for STEmu, written for it in 2026. GPL v2 or later, see
// LICENSE.
//
// The IKBD's program is done in JavaScript, not run as 6301 code: keys as make and break scan
// codes, the mouse (relative, absolute, keycode, off; scale, threshold, Y at the top or bottom),
// the two joysticks (event reporting, interrogation, off), the clock, pause and resume, its
// status inquiries and reset ($80 $01, answered with $F1). Bytes go both ways at the serial
// line's 7812.5 baud: one each 1.28 ms (10 bits), so a program sees them come as it would on
// an ST. The MIDI ACIA ($FFFC04/$FFFC06) is there with nothing plugged in.
//
// Both ACIAs' interrupt lines go to the MFP's GPIP 4 (low when either asks).

const BYTE_SECONDS = 10 / 7812.5;

// the parameter bytes each command takes
const PARAMS = {
  0x07: 1, 0x08: 0, 0x09: 4, 0x0a: 2, 0x0b: 2, 0x0c: 2, 0x0d: 0, 0x0e: 5, 0x0f: 0, 0x10: 0, 0x11: 0, 0x12: 0,
  0x13: 0, 0x14: 0, 0x15: 0, 0x16: 0, 0x17: 1, 0x18: 0, 0x19: 6, 0x1a: 0, 0x1b: 6, 0x1c: 0, 0x20: 3, 0x21: 2,
  0x22: 2, 0x80: 1,
};

export class Acia {
  constructor() { this.reset(); }
  reset() {
    this.cr = 0; this.rdr = 0; this.rdrf = false; this.ovrn = false; this.tdre = true; this.tdr = 0;
  }
  get irq() {
    return ((this.cr & 0x80) && (this.rdrf || this.ovrn)) || ((this.cr & 0x60) === 0x20 && this.tdre);
  }
  status() {
    return (this.rdrf ? 1 : 0) | (this.tdre ? 2 : 0) | (this.ovrn ? 0x20 : 0) | (this.irq ? 0x80 : 0);
  }
}

export class Ikbd {
  // cpuHz: the CPU's clock; onIrq(): the ACIAs' interrupt line may have changed
  constructor(cpuHz, onIrq) {
    this.cpuHz = cpuHz;
    this.byteCycles = BYTE_SECONDS * cpuHz;
    this.onIrq = onIrq;
    this.acia = new Acia();
    this.midi = new Acia();
    this.startTime = new Date();
    this.reset(0);
  }

  reset(now) {
    this.acia.reset();
    this.midi.reset();
    this.out = []; // bytes for the CPU, waiting their turn on the line
    this.next = Infinity; // when the next one arrives in the ACIA
    this.lastOut = -Infinity;
    this.txAt = Infinity; // a byte from the CPU reaches the IKBD then
    this.cmd = []; // the command being received
    this.keysDown = new Set();
    this.resetIkbd();
    this.now = now;
    this.irq = false;
  }

  // the IKBD's own state as after its reset command
  resetIkbd() {
    this.mouseMode = 'relative';
    this.joyMode = 'event';
    this.joyOn = true;
    this.paused = false;
    this.mouseX = 0; this.mouseY = 0; this.xMax = 319; this.yMax = 199;
    this.scaleX = 1; this.scaleY = 1;
    this.thresholdX = 1; this.thresholdY = 1;
    this.keyDx = 1; this.keyDy = 1;
    this.yBottom = false;
    this.buttonAction = 0;
    this.buttons = 0; // 1 right, 2 left (as in the mouse packets)
    this.absButtons = 0;
    this.joy = [0, 0]; // bit 7 fire, 0 up, 1 down, 2 left, 3 right
    this.sentJoy = [0, 0];
    this.accX = 0; this.accY = 0;
    this.clockOffset = 0; // seconds added to the host's time
  }

  irqChanged() {
    const irq = !!(this.acia.irq || this.midi.irq);
    if (irq !== this.irq) { this.irq = irq; this.onIrq(); }
  }

  // ---------------------------------------------------------------- the CPU's side
  read(addr, now) {
    this.run(now);
    switch (addr & 6) {
      case 0: return this.acia.status();
      case 2: {
        const v = this.acia.rdr;
        this.acia.rdrf = false;
        this.acia.ovrn = false;
        this.irqChanged();
        return v;
      }
      case 4: return this.midi.status();
      default: { this.midi.rdrf = false; this.irqChanged(); return this.midi.rdr; }
    }
  }

  write(addr, v, now) {
    this.run(now);
    switch (addr & 6) {
      case 0:
        if ((v & 3) === 3) { this.acia.reset(); this.acia.cr = v & ~3; } else this.acia.cr = v;
        this.irqChanged();
        return;
      case 2:
        // a byte for the IKBD: there once it has crossed the line
        this.acia.tdr = v;
        this.acia.tdre = false;
        this.txAt = now + this.byteCycles;
        this.next = Math.min(this.next, this.txAt);
        this.irqChanged();
        return;
      case 4:
        if ((v & 3) === 3) { this.midi.reset(); this.midi.cr = v & ~3; } else this.midi.cr = v;
        this.irqChanged();
        return;
      default:
        // (MIDI out: nothing is plugged in; the byte is gone at once)
        return;
    }
  }

  // what is due by `now`: a byte arriving from the IKBD, a byte from the CPU reaching it
  run(now) {
    this.now = now;
    while (this.next <= now) {
      const t = this.next;
      if (this.txAt <= t) {
        this.txAt = Infinity;
        this.acia.tdre = true;
        this.command(this.acia.tdr, t);
      }
      if (this.out.length && this.outAt <= t) {
        const b = this.out.shift();
        if (this.acia.rdrf) this.acia.ovrn = true;
        else { this.acia.rdr = b; this.acia.rdrf = true; }
        this.lastOut = t;
        this.outAt = this.out.length ? t + this.byteCycles : Infinity;
      }
      this.next = Math.min(this.txAt, this.out.length ? this.outAt : Infinity);
      this.irqChanged();
    }
  }

  // bytes from the IKBD to the CPU
  send(...bytes) {
    if (this.paused && !this.resuming) return;
    const was = this.out.length;
    for (const b of bytes) this.out.push(b & 0xff);
    if (!was) {
      this.outAt = Math.max(this.now + 64, this.lastOut + this.byteCycles);
      this.next = Math.min(this.next, this.outAt);
    }
    if (this.onSchedule) this.onSchedule(this.next);
  }

}

// ---------------------------------------------------------------- the IKBD's commands
Ikbd.prototype.command = function command(b, now) {
  const c = this.cmd;
  c.push(b);
  const op = c[0];
  const status = op >= 0x87 && op <= 0x9a;
  if (!(op in PARAMS) && !status) { c.length = 0; return; }
  const need = status ? 0 : PARAMS[op];
  if (c.length <= need) return;
  const args = c.slice(1);
  c.length = 0;
  this.paused = false;
  this.execute(op, args, now);
};

Ikbd.prototype.execute = function execute(op, a, now) {
  const word = (i) => (a[i] << 8) | a[i + 1];
  switch (op) {
    case 0x80:
      if (a[0] === 1) {
        this.resetIkbd();
        this.out.length = 0;
        this.next = this.txAt;
        this.send(0xf1);
      }
      return;
    case 0x07: this.buttonAction = a[0]; return;
    case 0x08: this.mouseMode = 'relative'; return;
    case 0x09: this.mouseMode = 'absolute'; this.xMax = word(0); this.yMax = word(2); this.mouseX = 0; this.mouseY = 0; return;
    case 0x0a: this.mouseMode = 'keycode'; this.keyDx = a[0] || 1; this.keyDy = a[1] || 1; return;
    case 0x0b: this.thresholdX = a[0] || 1; this.thresholdY = a[1] || 1; return;
    case 0x0c: this.scaleX = a[0] || 1; this.scaleY = a[1] || 1; return;
    case 0x0d: {
      const y = this.yBottom ? this.yMax - this.mouseY : this.mouseY;
      this.send(0xf7, this.absButtons, this.mouseX >> 8, this.mouseX, y >> 8, y);
      this.absButtons = 0;
      return;
    }
    case 0x0e: this.mouseX = Math.min(word(1), this.xMax); this.mouseY = Math.min(word(3), this.yMax); return;
    case 0x0f: this.yBottom = true; return;
    case 0x10: this.yBottom = false; return;
    case 0x11: this.paused = false; return;
    case 0x12: this.mouseMode = 'off'; return;
    case 0x13: this.paused = true; return;
    case 0x14: this.joyMode = 'event'; this.joyOn = true; this.sentJoy = [-1, -1]; return;
    case 0x15: this.joyMode = 'interrogate'; this.joyOn = true; return;
    case 0x16: this.send(0xfd, this.joy[0], this.joy[1]); return;
    case 0x17: this.joyMode = 'monitor'; return;
    case 0x18: this.joyMode = 'fire'; return;
    case 0x19: this.joyMode = 'keycode'; return;
    case 0x1a: this.joyOn = false; return;
    case 0x1b: {
      // the clock set (BCD): kept as a difference from the host's time
      const bcd = (v) => (v >> 4) * 10 + (v & 15);
      const yy = bcd(a[0]);
      const t = new Date(yy < 80 ? 2000 + yy : 1900 + yy, bcd(a[1]) - 1, bcd(a[2]), bcd(a[3]), bcd(a[4]), bcd(a[5]));
      this.clockOffset = (t.getTime() - this.clockNow().getTime() + this.clockOffset * 1000) / 1000;
      return;
    }
    case 0x1c: {
      const d = this.clockNow();
      const bcd = (v) => ((Math.floor(v / 10) % 10) << 4) | (v % 10);
      this.send(0xfc, bcd(d.getFullYear() % 100), bcd(d.getMonth() + 1), bcd(d.getDate()), bcd(d.getHours()), bcd(d.getMinutes()), bcd(d.getSeconds()));
      return;
    }
    case 0x20: this.loading = word(2) ? a[2] : 0; return; // (memory load: the bytes that follow are taken as commands' parameters and ignored)
    case 0x21: this.send(0xf6, 0x20, 0, 0, 0, 0, 0, 0); return;
    case 0x22: return;
    default:
      // status inquiries: $F6 and the mode's parameters
      if (op === 0x88 || op === 0x89 || op === 0x8a) {
        const m = this.mouseMode === 'absolute' ? 9 : this.mouseMode === 'keycode' ? 10 : 8;
        this.send(0xf6, m, m === 9 ? this.xMax >> 8 : this.keyDx, m === 9 ? this.xMax : this.keyDy, this.yMax >> 8, this.yMax, 0, 0);
      } else if (op === 0x92) this.send(0xf6, this.mouseMode === 'off' ? 0x12 : 0, 0, 0, 0, 0, 0, 0);
      else if (op === 0x94 || op === 0x95 || op === 0x99) this.send(0xf6, this.joyMode === 'interrogate' ? 0x15 : 0x14, 0, 0, 0, 0, 0, 0);
      else if (op === 0x9a) this.send(0xf6, this.joyOn ? 0 : 0x1a, 0, 0, 0, 0, 0, 0);
      else this.send(0xf6, 0, 0, 0, 0, 0, 0, 0);
  }
};

Ikbd.prototype.clockNow = function clockNow() {
  return new Date(this.startTime.getTime() + (this.now / this.cpuHz + this.clockOffset) * 1000);
};

// ---------------------------------------------------------------- the host's side
// a key by its scan code
Ikbd.prototype.key = function key(scan, down) {
  if (down) { if (this.keysDown.has(scan)) return; this.keysDown.add(scan); } else if (!this.keysDown.delete(scan)) return;
  this.send(scan | (down ? 0 : 0x80));
};

// the mouse moved by dx, dy (its own counts) with buttons (1 left, 2 right, as the family's)
Ikbd.prototype.mouse = function mouse(dx, dy, buttons) {
  const b = (buttons & 1 ? 2 : 0) | (buttons & 2 ? 1 : 0); // the packet's: 2 left, 1 right
  const changed = b !== this.buttons;
  const pressed = b & ~this.buttons, released = this.buttons & ~b;
  this.buttons = b;
  switch (this.mouseMode) {
    case 'relative': {
      this.accX += dx; this.accY += dy;
      let x = Math.trunc(this.accX), y = Math.trunc(this.accY);
      if (!x && !y && !changed) return;
      if (Math.abs(x) < this.thresholdX && Math.abs(y) < this.thresholdY && !changed) return;
      this.accX -= x; this.accY -= y;
      if (this.yBottom) y = -y;
      do {
        const px = Math.max(-128, Math.min(127, x)), py = Math.max(-128, Math.min(127, y));
        this.send(0xf8 | b, px, py);
        x -= px; y -= py;
      } while (x || y);
      return;
    }
    case 'absolute':
      this.accX += dx / this.scaleX; this.accY += dy / this.scaleY;
      {
        const x = Math.trunc(this.accX), y = Math.trunc(this.accY);
        this.accX -= x; this.accY -= y;
        this.mouseX = Math.max(0, Math.min(this.xMax, this.mouseX + x));
        this.mouseY = Math.max(0, Math.min(this.yMax, this.mouseY + y));
      }
      // the button changes kept for the next interrogation (left 4/8, right 1/2 down/up)
      this.absButtons |= (pressed & 2 ? 4 : 0) | (released & 2 ? 8 : 0) | (pressed & 1 ? 1 : 0) | (released & 1 ? 2 : 0);
      if (this.buttonAction & 3 && changed) {
        const y = this.yBottom ? this.yMax - this.mouseY : this.mouseY;
        if ((this.buttonAction & 1 && pressed) || (this.buttonAction & 2 && released)) this.send(0xf7, this.absButtons, this.mouseX >> 8, this.mouseX, y >> 8, y);
      }
      return;
    case 'keycode': {
      this.accX += dx; this.accY += dy;
      while (Math.abs(this.accX) >= this.keyDx) { const k = this.accX > 0 ? 0x4d : 0x4b; this.send(k, k | 0x80); this.accX -= Math.sign(this.accX) * this.keyDx; }
      while (Math.abs(this.accY) >= this.keyDy) { const k = this.accY > 0 ? 0x50 : 0x48; this.send(k, k | 0x80); this.accY -= Math.sign(this.accY) * this.keyDy; }
      if (pressed & 2) this.send(0x74); if (released & 2) this.send(0xf4);
      if (pressed & 1) this.send(0x75); if (released & 1) this.send(0xf5);
      return;
    }
  }
};

// a joystick's state (bit 7 fire, 0 up, 1 down, 2 left, 3 right): n 1 is the joystick port,
// 0 the mouse port's
Ikbd.prototype.joystick = function joystick(n, state) {
  this.joy[n] = state & 0x8f;
  if (!this.joyOn) return;
  if (this.joyMode === 'event') {
    if (n === 0 && this.mouseMode !== 'off') {
      // (the mouse port's stick while the mouse is on: its fire is the left button)
      return;
    }
    if (this.sentJoy[n] !== this.joy[n]) {
      this.sentJoy[n] = this.joy[n];
      this.send(0xfe + n, this.joy[n]);
    }
  }
};

Ikbd.prototype.saveState = function saveState() {
  const { onIrq, onSchedule, acia, midi, keysDown, startTime, ...rest } = this;
  return { ...JSON.parse(JSON.stringify(rest, (k, v) => (v === Infinity ? 'Inf' : v === -Infinity ? '-Inf' : v))), acia: { ...acia }, midi: { ...midi }, keysDown: [...keysDown], startTime: startTime.getTime() };
};

Ikbd.prototype.loadState = function loadState(s) {
  const fix = (v) => (v === 'Inf' ? Infinity : v === '-Inf' ? -Infinity : v);
  for (const [k, v] of Object.entries(s)) {
    if (k === 'acia') Object.assign(this.acia, v);
    else if (k === 'midi') Object.assign(this.midi, v);
    else if (k === 'keysDown') this.keysDown = new Set(v);
    else if (k === 'startTime') this.startTime = new Date(v);
    else this[k] = fix(v);
  }
  this.irq = !!(this.acia.irq || this.midi.irq);
};
