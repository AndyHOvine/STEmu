// The MFP (Motorola 68901 multi-function peripheral) for STEmu, written for it in 2026. GPL v2
// or later, see LICENSE.
//
// Its 24 registers at $FFFA01-$FFFA2F (odd bytes), its 16 interrupt channels with their
// enable, pending, in-service and mask bits, the vector base and the software or automatic end
// of interrupt, its four timers (A and B in delay or event-count mode, C and D in delay mode)
// and the 8 general-purpose input lines (GPIP) with their active edges. The serial port is
// only its registers (no RS-232 here). The MFP's clock is 2.4576 MHz; times are kept in the
// CPU's cycles, worked out exactly from it.
//
// The ST's channels (highest priority first): 15 GPIP 7 (mono monitor; the STE's DMA sound),
// 14 GPIP 6 (RS-232 ring), 13 Timer A, 12 receive buffer full, 11 receive error, 10 transmit
// empty, 9 transmit error, 8 Timer B, 7 GPIP 5 (the disk), 6 GPIP 4 (the keyboard and MIDI
// ACIAs), 5 Timer C, 4 Timer D, 3 GPIP 3 (the blitter), 2 GPIP 2 (RS-232 CTS), 1 GPIP 1
// (RS-232 DCD), 0 GPIP 0 (the printer's busy line).

export const MFP_HZ = 2457600;
const PRESCALE = [0, 4, 10, 16, 50, 64, 100, 200];
// the channel of each GPIP line
const GPIP_CHANNEL = [0, 1, 2, 3, 6, 7, 14, 15];
const TIMER_CHANNEL = [13, 8, 5, 4];

export const REG = {
  GPIP: 0, AER: 1, DDR: 2, IERA: 3, IERB: 4, IPRA: 5, IPRB: 6, ISRA: 7, ISRB: 8, IMRA: 9, IMRB: 10, VR: 11,
  TACR: 12, TBCR: 13, TCDCR: 14, TADR: 15, TBDR: 16, TCDR: 17, TDDR: 18, SCR: 19, UCR: 20, RSR: 21, TSR: 22, UDR: 23,
};

class Timer {
  constructor() { this.reset(); }
  reset() {
    this.control = 0; // the 4 control bits (C and D: the 3 delay bits)
    this.data = 0; // the reload (holding) register: 0 means 256
    this.counter = 0; // the main counter (event mode: as it is; delay mode: worked out from the time)
    this.start = 0; // delay mode: the cycle the counter was last loaded
    this.period = 0; // delay mode: cycles per count
    this.next = Infinity; // delay mode: the cycle of the next time-out
  }
}

export class Mfp {
  // cpuHz: the CPU's clock; onIrq(): the interrupt line changed (read `irq`)
  constructor(cpuHz, onIrq) {
    this.cpuHz = cpuHz;
    this.onIrq = onIrq;
    this.timers = [new Timer(), new Timer(), new Timer(), new Timer()];
    this.reset();
  }

  reset() {
    this.gpipOut = 0; // what the CPU wrote to GPIP (the output lines)
    this.input = 0xff; // the levels on the 8 input lines
    this.aer = 0; this.ddr = 0;
    this.ier = 0; this.ipr = 0; this.isr = 0; this.imr = 0; // 16 bits each: A in the high byte
    this.vr = 0;
    this.scr = 0; this.ucr = 0; this.rsr = 0; this.tsr = 0x80; this.udr = 0;
    for (const t of this.timers) t.reset();
    this.next = Infinity;
    this.irq = false;
  }

  // ---------------------------------------------------------------- interrupts
  // a channel's event: pending if it is enabled
  raise(ch) {
    if (!(this.ier & (1 << ch))) return;
    this.ipr |= 1 << ch;
    this.update();
  }

  // the highest pending and unmasked channel that is above every one in service, or -1
  best() {
    const p = this.ipr & this.imr;
    if (!p) return -1;
    let ch = 31 - Math.clz32(p);
    if (this.isr && ch <= 31 - Math.clz32(this.isr)) return -1;
    return ch;
  }

  update() {
    const irq = this.best() >= 0;
    if (irq !== this.irq) { this.irq = irq; this.onIrq(); }
  }

  // the CPU acknowledges level 6: the vector number, the channel taken off pending (and put in
  // service in software end-of-interrupt mode)
  acknowledge() {
    const ch = this.best();
    if (ch < 0) { this.update(); return 24; } // (gone: a spurious interrupt)
    this.ipr &= ~(1 << ch);
    if (this.vr & 8) this.isr |= 1 << ch;
    this.update();
    return (this.vr & 0xf0) | ch;
  }

  // an input line's level (0 or 1) from outside: an interrupt on its active edge (AER bit 1
  // for rising, 0 for falling)
  setInput(bit, level) {
    const m = 1 << bit, old = this.input & m;
    if (level) this.input |= m; else this.input &= ~m;
    if (old === (this.input & m) || (this.ddr & m)) return;
    const rising = !old;
    if (rising === !!(this.aer & m)) this.raise(GPIP_CHANNEL[bit]);
  }

  // ---------------------------------------------------------------- timers
  // a timer's control written, or its data written while stopped: set the next time-out
  schedule(i, now) {
    const t = this.timers[i];
    const pre = PRESCALE[t.control & 7];
    if (!pre || (i < 2 && t.control & 8)) {
      t.period = 0;
      t.next = Infinity;
    } else {
      t.period = pre * this.cpuHz / MFP_HZ;
      t.start = now;
      t.next = now + (t.counter || 256) * t.period;
    }
    this.findNext();
  }

  // the next time-out that does something: a timer whose interrupt is off (TOS's Timer D, the
  // serial port's clock, every 26 cycles) isn't waited for; it is caught up when it matters
  findNext() {
    let n = Infinity;
    for (let i = 0; i < 4; i++) {
      const t = this.timers[i];
      if (t.next < n && (this.ier & (1 << TIMER_CHANNEL[i]) || this.onTimeout)) n = t.next;
    }
    this.next = n;
  }

  // a delay timer's time-outs up to now made, with nothing done for them (its interrupt is off)
  catchUp(i, now) {
    const t = this.timers[i];
    if (!t.period || t.next > now) return;
    const reload = (t.data || 256) * t.period;
    const n = Math.floor((now - t.next) / reload) + 1;
    t.next += n * reload;
    t.start = t.next - reload;
    t.counter = t.data;
  }

  // the main counter now
  counter(i, now) {
    const t = this.timers[i];
    this.catchUp(i, now);
    if (!t.period) return t.counter & 0xff;
    const left = Math.ceil((t.next - now) / t.period - 1e-9);
    return Math.max(1, Math.min(256, left)) & 0xff;
  }

  // time-outs due by `now` (called when now reaches this.next)
  run(now) {
    for (let i = 0; i < 4; i++) {
      const t = this.timers[i];
      if (!(this.ier & (1 << TIMER_CHANNEL[i])) && !this.onTimeout) continue; // (caught up later)
      while (t.next <= now) {
        // reloaded from the holding register, and on
        t.counter = t.data;
        t.start = t.next;
        t.next += (t.data || 256) * t.period;
        this.timeout(i);
      }
    }
    this.findNext();
  }

  timeout(i) {
    this.raise(TIMER_CHANNEL[i]);
    if (this.onTimeout) this.onTimeout(i);
  }

  // an event on timer A's or B's input (the STE's DMA sound end of frame, the display's end)
  event(i) {
    const t = this.timers[i];
    if ((t.control & 0xf) !== 8) return;
    t.counter = (t.counter - 1) & 0xff;
    if (t.counter === 0) {
      t.counter = t.data;
      this.timeout(i);
    }
  }

  // ---------------------------------------------------------------- registers
  read(r, now) {
    switch (r) {
      case REG.GPIP: return (this.input & ~this.ddr) | (this.gpipOut & this.ddr);
      case REG.AER: return this.aer;
      case REG.DDR: return this.ddr;
      case REG.IERA: return this.ier >> 8;
      case REG.IERB: return this.ier & 0xff;
      case REG.IPRA: return this.ipr >> 8;
      case REG.IPRB: return this.ipr & 0xff;
      case REG.ISRA: return this.isr >> 8;
      case REG.ISRB: return this.isr & 0xff;
      case REG.IMRA: return this.imr >> 8;
      case REG.IMRB: return this.imr & 0xff;
      case REG.VR: return this.vr;
      case REG.TACR: return this.timers[0].control;
      case REG.TBCR: return this.timers[1].control;
      case REG.TCDCR: return (this.timers[2].control << 4) | this.timers[3].control;
      case REG.TADR: case REG.TBDR: case REG.TCDR: case REG.TDDR: return this.counter(r - REG.TADR, now);
      case REG.SCR: return this.scr;
      case REG.UCR: return this.ucr;
      case REG.RSR: return this.rsr;
      case REG.TSR: return this.tsr;
      case REG.UDR: return this.udr;
    }
    return 0xff;
  }

  write(r, v, now) {
    switch (r) {
      case REG.GPIP: this.gpipOut = v; return;
      case REG.AER: {
        // (a change of edge on a line at its new active level counts as that edge)
        const old = this.aer;
        this.aer = v;
        for (let b = 0; b < 8; b++) {
          const m = 1 << b;
          if ((old ^ v) & m && !(this.ddr & m)) {
            const level = !!(this.input & m);
            if (!(old & m) && (v & m) && level) this.raise(GPIP_CHANNEL[b]);
            else if ((old & m) && !(v & m) && !level) this.raise(GPIP_CHANNEL[b]);
          }
        }
        return;
      }
      case REG.DDR: this.ddr = v; return;
      case REG.IERA: this.setIer((this.ier & 0xff) | (v << 8), now); return;
      case REG.IERB: this.setIer((this.ier & 0xff00) | v, now); return;
      case REG.IPRA: this.ipr &= (v << 8) | 0xff; this.update(); return;
      case REG.IPRB: this.ipr &= 0xff00 | v; this.update(); return;
      case REG.ISRA: this.isr &= (v << 8) | 0xff; this.update(); return;
      case REG.ISRB: this.isr &= 0xff00 | v; this.update(); return;
      case REG.IMRA: this.imr = (this.imr & 0xff) | (v << 8); this.update(); return;
      case REG.IMRB: this.imr = (this.imr & 0xff00) | v; this.update(); return;
      case REG.VR:
        this.vr = v & 0xf8;
        if (!(v & 8)) { this.isr = 0; this.update(); }
        return;
      case REG.TACR: case REG.TBCR: {
        const i = r - REG.TACR, t = this.timers[i];
        this.freeze(i, now);
        t.control = v & 0x0f;
        if (v & 0x10) t.counter = t.data; // (bit 4: the timer's output reset)
        this.schedule(i, now);
        return;
      }
      case REG.TCDCR: {
        this.freeze(2, now); this.freeze(3, now);
        const c = (v >> 4) & 7, d = v & 7;
        this.timers[2].control = c;
        this.timers[3].control = d;
        this.schedule(2, now); this.schedule(3, now);
        return;
      }
      case REG.TADR: case REG.TBDR: case REG.TCDR: case REG.TDDR: {
        const i = r - REG.TADR, t = this.timers[i];
        t.data = v;
        // a stopped timer's main counter is loaded too; a running one reloads at time-out
        const running = (i < 2 ? (t.control & 7) || (t.control & 8) : t.control & 7);
        if (!running) t.counter = v;
        return;
      }
      case REG.SCR: this.scr = v; return;
      case REG.UCR: this.ucr = v; return;
      case REG.RSR: this.rsr = v; return;
      case REG.TSR: this.tsr = (this.tsr & 0x80) | (v & 0x7f); return;
      case REG.UDR: this.udr = v; return;
    }
  }

  // the interrupt enable registers: a timer's interrupt turned on, its time-outs caught up first
  setIer(v, now) {
    for (let i = 0; i < 4; i++) if (v & ~this.ier & (1 << TIMER_CHANNEL[i])) this.catchUp(i, now);
    this.ier = v;
    this.ipr &= v;
    this.update();
    this.findNext();
  }

  // a delay timer's counter kept as it is now (before its control changes)
  freeze(i, now) {
    const t = this.timers[i];
    if (t.period) {
      const c = this.counter(i, now);
      t.counter = c;
      t.period = 0;
      t.next = Infinity;
    }
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      gpipOut: this.gpipOut, input: this.input, aer: this.aer, ddr: this.ddr, ier: this.ier, ipr: this.ipr, isr: this.isr,
      imr: this.imr, vr: this.vr, scr: this.scr, ucr: this.ucr, rsr: this.rsr, tsr: this.tsr, udr: this.udr,
      timers: this.timers.map((t) => ({ ...t })),
    };
  }

  loadState(s) {
    const { timers, ...rest } = s;
    Object.assign(this, rest);
    timers.forEach((t, i) => Object.assign(this.timers[i], t));
    this.findNext();
    this.irq = this.best() >= 0;
  }
}
