// The Motorola 68000 for STEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// Every instruction, addressing mode and exception of the 68000, with its time counted the way
// the chip spends it: each bus access is 4 clock cycles and goes through one place (busRead /
// busWrite below), which is given the cycle it starts on, and the time between accesses is
// counted in the 2-cycle steps the chip's microcode takes ("n" in Yacht's tables, the 68000's
// own cycle-by-cycle tables). So the order and the time of every read and write is the chip's,
// and a machine can add wait states to any of them: the Atari ST's GLUE gives the CPU the bus
// only on 4-cycle boundaries, which `slots` turns on (an access that would start on cycle 4n+2
// waits 2 cycles).
//
// The prefetch queue is modelled as the chip has it: IR (the instruction being run) and IRC
// (the word after it). `pc` is the address of the instruction in IR. Extension words are taken
// from IRC, which is filled again from memory; at the end of each instruction IRC moves to IR
// and the next word is fetched. Self-modifying code therefore sees what a real 68000 sees, and
// the SingleStepTests' prefetch values check it.
//
// The machine gives the bus as `bus`: read8(addr), read16(addr), write8(addr, v),
// write16(addr, v), with addr 24 bits; `cpu.cycles` is the cycle the access starts on, and
// the bus may add wait states to it. A bus error is raised by the bus calling cpu.busError()
// (which throws). Interrupts: set `ipl` (0-7) to the level asked for; `iack(level)` is called
// when one is taken and returns the vector number (or -1 for the autovector).
//
// Debugger traps, as in the family's other CPUs: trapFlags (a Uint8Array over the 16 MB of
// addresses, made by the host) and onTrap(pc): before the instruction at pc runs, when
// trapFlags[pc] != 0, onTrap(pc) is called; a true return skips the instruction (nothing runs,
// no time passes).

const MASK = [0, 0xff, 0xffff, 0, 0xffffffff];
const MSB = [0, 0x80, 0x8000, 0, 0x80000000];

// thrown for an address error or a bus error (group 0 exceptions)
class Group0 {
  constructor(vector, addr, read, fc, inst) {
    this.vector = vector;
    this.addr = addr;
    this.read = read;
    this.fc = fc;
    this.inst = inst;
  }
}

const sext8 = (v) => (v << 24) >> 24;
const sext16 = (v) => (v << 16) >> 16;

// how much time an addressing mode adds, for the exceptions some instructions take
export const VECTOR = {
  BUS_ERROR: 2, ADDRESS_ERROR: 3, ILLEGAL: 4, ZERO_DIVIDE: 5, CHK: 6, TRAPV: 7, PRIVILEGE: 8,
  TRACE: 9, LINE_A: 10, LINE_F: 11, SPURIOUS: 24, AUTOVECTOR: 24, TRAP: 32,
};

export class Cpu68k {
  constructor(bus) {
    this.bus = bus;
    this.d = new Int32Array(8);
    this.a = new Int32Array(8); // a[7] is the stack pointer in use
    this.usp = 0; // the other stack pointer (the one not in a[7])
    this.ssp = 0;
    this.cycles = 0;
    this.slots = false; // the ST's 4-cycle bus slots
    // RAM the CPU may read and write directly (no wait states, no bus errors, nothing watching):
    // ram[ramLo .. ramHi), set by the machine; else every access goes to the bus
    this.ram = null;
    this.ramLo = 0;
    this.ramHi = 0;
    this.trapFlags = null;
    this.onTrap = null;
    this.iack = null; // (level) => vector number, or -1 for the autovector
    this.onReset = null; // the RESET instruction (the machine resets its chips)
    this.onException = null; // (vector, pc): told of every exception taken (for tools)
    this.onHalt = null; // a double bus fault stopped the CPU
    this.ipl = 0;
    this.native = null; // (op) for $71xx run at nativeFrom or above: false (invalid), 'jump' or anything else (go on)
    this.nativeFrom = 0xe00000;
    this.speed = 1; // the Mega STE's 16 MHz with its cache: 2 (instructions take half the time)
    this.runUntil = 0; // run() stops here; the machine may bring it nearer
    this.ops = new Array(0x10000);
    this.build();
    this.reset(false);
  }

  // ---------------------------------------------------------------- state
  reset(readVectors = true) {
    this.d.fill(0);
    this.a.fill(0);
    this.usp = 0;
    this.x = this.n = this.z = this.v = this.c = 0;
    this.s = 1; this.t = 0; this.intMask = 7;
    this.stopped = false;
    this.halted = false;
    this.ir = 0; this.irc = 0;
    this.fetchAddr = 4;
    this.instPc = 0;
    this.inException = false;
    if (readVectors) {
      this.a[7] = this.read32(0);
      this.jump(this.read32(4));
    }
  }

  // the address of the instruction about to run
  get pc() { return (this.fetchAddr - 4) >>> 0; }
  // a jump there, with the prefetch filled from memory and no time counted (for loaders)
  set pc(v) {
    const c = this.cycles;
    v >>>= 0;
    this.fetchAddr = v;
    this.irc = this.bus.read16(v & 0xfffffe);
    this.fetchAddr += 2;
    this.ir = this.irc;
    this.irc = this.bus.read16((v + 2) & 0xfffffe);
    this.fetchAddr += 2;
    this.cycles = c;
    this.stopped = false;
  }

  get sr() {
    return (this.t << 15) | (this.s << 13) | (this.intMask << 8) | (this.x << 4) | (this.n << 3) | (this.z << 2) | (this.v << 1) | this.c;
  }

  set sr(v) {
    this.setCcr(v);
    this.t = (v >> 15) & 1;
    this.intMask = (v >> 8) & 7;
    this.setSuper((v >> 13) & 1);
  }

  get ccr() { return this.sr & 0x1f; }

  setCcr(v) {
    this.x = (v >> 4) & 1; this.n = (v >> 3) & 1; this.z = (v >> 2) & 1; this.v = (v >> 1) & 1; this.c = v & 1;
  }

  setSuper(s) {
    if (s === this.s) return;
    if (s) { this.usp = this.a[7] >>> 0; this.a[7] = this.ssp; } else { this.ssp = this.a[7] >>> 0; this.a[7] = this.usp; }
    this.s = s;
  }

  // the stack pointers whatever the mode
  getUsp() { return this.s ? this.usp >>> 0 : this.a[7] >>> 0; }
  getSsp() { return this.s ? this.a[7] >>> 0 : this.ssp >>> 0; }
  setUsp(v) { if (this.s) this.usp = v >>> 0; else this.a[7] = v; }
  setSsp(v) { if (this.s) this.a[7] = v; else this.ssp = v >>> 0; }

  // ---------------------------------------------------------------- the bus
  // Every access goes through these two: addr is the full 32-bit address (the bus sees 24
  // bits), fc the function code (1 user data, 2 user program, 5 supervisor data, 6
  // supervisor program). An odd word address is an address error, raised before the access.
  busRead(addr, word, fc) {
    if (word && addr & 1) throw new Group0(3, addr >>> 0, 1, fc, fc & 2 ? 1 : 0);
    if (this.slots) { const r = this.cycles & 3; if (r) this.cycles += 4 - r; }
    const a = addr & 0xffffff;
    if (a < this.ramHi && a >= this.ramLo) {
      this.cycles += 4;
      const m = this.ram;
      return word ? (m[a] << 8) | m[a + 1] : m[a];
    }
    this.fc = fc;
    this.accessAddr = addr >>> 0;
    const v = word ? this.bus.read16(addr & 0xfffffe) : this.bus.read8(addr & 0xffffff);
    this.cycles += 4;
    return v;
  }

  busWrite(addr, word, v, fc) {
    if (word && addr & 1) throw new Group0(3, addr >>> 0, 0, fc, 0);
    if (this.slots) { const r = this.cycles & 3; if (r) this.cycles += 4 - r; }
    const a = addr & 0xffffff;
    if (a < this.ramHi && a >= this.ramLo) {
      const m = this.ram;
      if (word) { m[a] = (v >> 8) & 0xff; m[a + 1] = v & 0xff; } else m[a] = v & 0xff;
      this.cycles += 4;
      return;
    }
    this.fc = fc;
    this.accessAddr = addr >>> 0;
    if (word) this.bus.write16(addr & 0xfffffe, v & 0xffff); else this.bus.write8(addr & 0xffffff, v & 0xff);
    this.cycles += 4;
  }

  // called by the bus during an access: a bus error (vector 2) instead of the access
  busError() {
    throw new Group0(2, this.accessAddr, 1, this.fc, 1);
  }

  read8(a) { return this.busRead(a, false, this.s ? 5 : 1); }
  read16(a) { return this.busRead(a, true, this.s ? 5 : 1); }
  read32(a) { const h = this.busRead(a, true, this.s ? 5 : 1); return ((h << 16) | this.busRead(a + 2, true, this.s ? 5 : 1)) >>> 0; }
  write8(a, v) { this.busWrite(a, false, v, this.s ? 5 : 1); }
  write16(a, v) { this.busWrite(a, true, v, this.s ? 5 : 1); }
  // a long: the high word first (the order most instructions write in)
  write32(a, v) { this.busWrite(a, true, v >>> 16, this.s ? 5 : 1); this.busWrite(a + 2, true, v, this.s ? 5 : 1); }
  // ... the low word first (MOVE.L to -(An), and the stack's pushes)
  write32lo(a, v) { this.busWrite(a + 2, true, v, this.s ? 5 : 1); this.busWrite(a, true, v >>> 16, this.s ? 5 : 1); }
  readProg(a) { return this.busRead(a, true, this.s ? 6 : 2); }

  // an extension word: IRC, with IRC filled again ("np")
  ext() {
    const w = this.irc;
    this.irc = this.busRead(this.fetchAddr, true, this.s ? 6 : 2);
    this.fetchAddr += 2;
    return w;
  }

  ext32() { const h = this.ext(); return ((h << 16) | this.ext()) >>> 0; }

  // the end of an instruction: IRC to IR and the next word fetched ("np")
  prefetch() {
    this.ir = this.irc;
    this.irc = this.busRead(this.fetchAddr, true, this.s ? 6 : 2);
    this.fetchAddr += 2;
  }

  // a jump: the queue filled from the new address ("np np", with "n" between for exceptions)
  jump(addr) {
    this.fetchAddr = addr >>> 0;
    this.irc = this.busRead(this.fetchAddr, true, this.s ? 6 : 2);
    this.fetchAddr += 2;
    this.prefetch();
  }

  push16(v) { this.a[7] -= 2; this.write16(this.a[7] >>> 0, v); }
  push32(v) { this.a[7] -= 4; this.write32lo(this.a[7] >>> 0, v); }
  pop16() { const v = this.read16(this.a[7] >>> 0); this.a[7] += 2; return v; }
  pop32() { const v = this.read32(this.a[7] >>> 0); this.a[7] += 4; return v; }

  // ---------------------------------------------------------------- running
  // one instruction (or an interrupt taken, or a stopped CPU's 4 cycles); the cycles it took
  step() {
    const start = this.cycles;
    if (this.halted) { this.cycles += 4; return 4; }
    if (this.ipl > this.intMask || this.ipl === 7) {
      if (this.ipl !== 7 || this.ipl !== this.lastIpl7) this.interrupt(this.ipl);
      this.lastIpl7 = this.ipl;
      if (this.halted || this.stopped) return this.cycles - start;
    } else this.lastIpl7 = 0;
    if (this.stopped) { this.cycles += 4; return 4; }
    const pc = (this.fetchAddr - 4) >>> 0;
    const tf = this.trapFlags;
    if (tf !== null && tf[pc & 0xffffff] !== 0 && this.onTrap !== null && this.onTrap(pc)) return 0;
    this.execute(pc);
    return this.cycles - start;
  }

  execute(pc) {
    const trace = this.t;
    this.instPc = pc;
    const op = this.ir;
    try {
      this.ops[op](op);
      if (trace) this.exception(9, (this.fetchAddr - 4) >>> 0, 4);
    } catch (e) {
      if (e instanceof Group0) this.group0(e, op);
      else throw e;
    }
  }

  // runs until the cycle count reaches `until` (or a debugger trap stops it: true then). The
  // machine may lower runUntil meanwhile (an event brought nearer by a register written).
  run(until) {
    this.runUntil = until;
    while (this.cycles < this.runUntil) {
      if (this.stopped || this.halted) {
        if (this.ipl > this.intMask || this.ipl === 7) { this.step(); continue; }
        this.cycles = this.runUntil;
        return false;
      }
      const pc = (this.fetchAddr - 4) >>> 0;
      const tf = this.trapFlags;
      if (tf !== null && tf[pc & 0xffffff] !== 0 && this.onTrap !== null) {
        const c = this.cycles;
        if (this.onTrap(pc)) return true;
        if (this.cycles !== c) return true;
      }
      if (this.ipl > this.intMask || this.ipl === 7) { this.step(); continue; }
      if (this.speed !== 1) {
        const c0 = this.cycles;
        this.execute(pc);
        this.cycles = c0 + (this.cycles - c0) / this.speed;
      } else this.execute(pc);
    }
    return false;
  }

  // ---------------------------------------------------------------- exceptions
  // a group 1 or 2 exception: the PC and SR pushed, the vector read, the queue filled
  exception(vector, pushPc, idle = 4) {
    this.cycles += idle;
    const sr = this.sr;
    this.setSuper(1);
    this.t = 0;
    this.stopped = false;
    this.inException = true;
    // (pushed as the chip does: the PC's low word, then SR, then the PC's high word)
    const sp = (this.a[7] - 6) >>> 0;
    this.a[7] = sp;
    this.write16(sp + 4, pushPc);
    this.write16(sp, sr);
    this.write16(sp + 2, pushPc >>> 16);
    const to = this.read32(vector * 4);
    this.inException = false;
    if (this.onException) this.onException(vector, pushPc);
    this.fetchAddr = to;
    this.irc = this.readProg(to);
    this.fetchAddr += 2;
    this.cycles += 2;
    this.prefetch();
  }

  // an address error or bus error: the 7-word frame (the access's address, the instruction,
  // the kind of access), as the chip pushes it
  group0(e, op) {
    if (this.inException) { this.halt(); return; }
    this.cycles += 4;
    const sr = this.sr;
    this.setSuper(1);
    this.t = 0;
    this.stopped = false;
    const pushPc = this.group0Pc !== undefined ? this.group0Pc : (this.fetchAddr - 4) >>> 0;
    this.group0Pc = undefined;
    const status = (op & 0xffe0) | (e.read << 4) | (e.inst << 3) | e.fc;
    this.inException = true;
    try {
      const sp = (this.a[7] - 14) >>> 0;
      this.a[7] = sp;
      this.write16(sp + 12, pushPc);
      this.write16(sp + 8, sr);
      this.write16(sp + 10, pushPc >>> 16);
      this.write16(sp + 6, this.ir0 !== undefined ? this.ir0 : op);
      this.write16(sp + 4, e.addr);
      this.write16(sp, status);
      this.write16(sp + 2, e.addr >>> 16);
      const to = this.read32(e.vector * 4);
      this.inException = false;
      if (this.onException) this.onException(e.vector, pushPc);
      this.fetchAddr = to;
      this.irc = this.readProg(to);
      this.fetchAddr += 2;
      this.cycles += 2;
      this.prefetch();
    } catch (e2) {
      if (!(e2 instanceof Group0)) throw e2;
      this.halt();
    }
    this.ir0 = undefined;
  }

  // a double fault: the CPU stops until reset
  halt() {
    this.inException = false;
    this.halted = true;
    if (this.onHalt) this.onHalt();
  }

  interrupt(level) {
    this.stopped = false;
    const sr = this.sr;
    this.cycles += 6;
    this.setSuper(1);
    this.t = 0;
    this.intMask = level;
    const pc = (this.fetchAddr - 4) >>> 0;
    this.inException = true;
    try {
      const sp = (this.a[7] - 6) >>> 0;
      this.a[7] = sp;
      this.write16(sp + 4, pc);
      // the interrupt acknowledge cycle: 4 cycles, and the vector number from the device
      this.cycles += 4;
      let vector = this.iack ? this.iack(level) : -1;
      if (vector < 0) vector = 24 + level;
      this.cycles += 4;
      this.write16(sp, sr);
      this.write16(sp + 2, pc >>> 16);
      const to = this.read32(vector * 4);
      this.inException = false;
      if (this.onException) this.onException(vector, pc);
      this.fetchAddr = to;
      this.irc = this.readProg(to);
      this.fetchAddr += 2;
      this.cycles += 2;
      this.prefetch();
    } catch (e) {
      if (!(e instanceof Group0)) throw e;
      if (this.inException) this.halt(); else this.group0(e, this.ir);
    }
  }

  // ---------------------------------------------------------------- flags
  nz(v, sz) {
    this.n = v & MSB[sz] ? 1 : 0;
    this.z = (v & MASK[sz]) === 0 ? 1 : 0;
  }

  logic(v, sz) {
    this.n = v & MSB[sz] ? 1 : 0;
    this.z = (v & MASK[sz]) === 0 ? 1 : 0;
    this.v = this.c = 0;
  }

  add(s, d, sz) {
    const m = MASK[sz], r = d + s;
    const res = sz === 4 ? r >>> 0 : r & m;
    this.x = this.c = r > m ? 1 : 0;
    this.v = (s ^ res) & (d ^ res) & MSB[sz] ? 1 : 0;
    this.n = res & MSB[sz] ? 1 : 0;
    this.z = res === 0 ? 1 : 0;
    return res;
  }

  sub(s, d, sz) {
    const r = d - s;
    const res = sz === 4 ? r >>> 0 : r & MASK[sz];
    this.x = this.c = r < 0 ? 1 : 0;
    this.v = (s ^ d) & (res ^ d) & MSB[sz] ? 1 : 0;
    this.n = res & MSB[sz] ? 1 : 0;
    this.z = res === 0 ? 1 : 0;
    return res;
  }

  cmp(s, d, sz) {
    const r = d - s;
    const res = sz === 4 ? r >>> 0 : r & MASK[sz];
    this.c = r < 0 ? 1 : 0;
    this.v = (s ^ d) & (res ^ d) & MSB[sz] ? 1 : 0;
    this.n = res & MSB[sz] ? 1 : 0;
    this.z = res === 0 ? 1 : 0;
  }

  addx(s, d, sz) {
    const m = MASK[sz], r = d + s + this.x;
    const res = sz === 4 ? r >>> 0 : r & m;
    this.x = this.c = r > m ? 1 : 0;
    this.v = (s ^ res) & (d ^ res) & MSB[sz] ? 1 : 0;
    this.n = res & MSB[sz] ? 1 : 0;
    if (res !== 0) this.z = 0;
    return res;
  }

  subx(s, d, sz) {
    const r = d - s - this.x;
    const res = sz === 4 ? r >>> 0 : r & MASK[sz];
    this.x = this.c = r < 0 ? 1 : 0;
    this.v = (s ^ d) & (res ^ d) & MSB[sz] ? 1 : 0;
    this.n = res & MSB[sz] ? 1 : 0;
    if (res !== 0) this.z = 0;
    return res;
  }

  abcd(s, d) {
    const x = this.x;
    const unadj = d + s + x;
    let r = (d & 0xf) + (s & 0xf) + x;
    r += (d & 0xf0) + (s & 0xf0) + (((9 - r) >> 4) & 0x06);
    r += ((0x9f - r) >> 4) & 0x60;
    this.x = this.c = r & ~0xff ? 1 : 0;
    this.v = ~unadj & r & 0x80 ? 1 : 0;
    r &= 0xff;
    this.n = r & 0x80 ? 1 : 0;
    if (r) this.z = 0;
    return r;
  }

  sbcd(s, d) {
    const x = this.x;
    let r = (d & 0x0f) - (s & 0x0f) - x;
    let corf = 0;
    if (r < 0 || r > 0xf) corf = 6;
    r += (d & 0xf0) - (s & 0xf0);
    const unadj = r;
    let carry = 0;
    if (r < 0 || r > 0xff) { r += 0xa0; carry = 1; } else if (r < corf) carry = 1;
    r = (r - corf) & 0xff;
    this.x = this.c = carry;
    this.v = (unadj & ~r) & 0x80 ? 1 : 0;
    this.n = r & 0x80 ? 1 : 0;
    if (r) this.z = 0;
    return r;
  }

  // the condition codes: 0 T, 1 F, 2 HI ... 15 LE
  cond(cc) {
    switch (cc) {
      case 0: return true;
      case 1: return false;
      case 2: return !this.c && !this.z;
      case 3: return !!(this.c || this.z);
      case 4: return !this.c;
      case 5: return !!this.c;
      case 6: return !this.z;
      case 7: return !!this.z;
      case 8: return !this.v;
      case 9: return !!this.v;
      case 10: return !this.n;
      case 11: return !!this.n;
      case 12: return this.n === this.v;
      case 13: return this.n !== this.v;
      case 14: return !this.z && this.n === this.v;
      default: return !!this.z || this.n !== this.v;
    }
  }

  // ---------------------------------------------------------------- addressing
  // Dn's value at a size (unsigned)
  dget(r, sz) { return sz === 4 ? this.d[r] >>> 0 : this.d[r] & MASK[sz]; }
  dset(r, v, sz) {
    if (sz === 4) this.d[r] = v;
    else if (sz === 2) this.d[r] = (this.d[r] & ~0xffff) | (v & 0xffff);
    else this.d[r] = (this.d[r] & ~0xff) | (v & 0xff);
  }

  // the index of d8(An,Xn) and d8(PC,Xn) from its extension word
  index(w) {
    const r = (w >> 12) & 7;
    let x = w & 0x8000 ? this.a[r] : this.d[r];
    if (!(w & 0x800)) x = sext16(x);
    return x + sext8(w);
  }

  // the address of a memory operand, with its extension words fetched and the time the
  // calculation takes ("n" for -(An) and d8(An,Xn)). (An)+ and -(An) change An.
  ea(mode, r, sz) {
    switch (mode) {
      case 2: return this.a[r] >>> 0;
      case 3: {
        const a = this.a[r] >>> 0;
        this.a[r] += sz === 1 && r === 7 ? 2 : sz;
        return a;
      }
      case 4: {
        this.cycles += 2;
        this.a[r] -= sz === 1 && r === 7 ? 2 : sz;
        return this.a[r] >>> 0;
      }
      case 5: { const a = this.a[r]; return (a + sext16(this.ext())) >>> 0; }
      case 6: { this.cycles += 2; const a = this.a[r]; return (a + this.index(this.ext())) >>> 0; }
      default:
        switch (r) {
          case 0: return sext16(this.ext()) >>> 0;
          case 1: return this.ext32();
          case 2: { const base = this.fetchAddr - 2; return (base + sext16(this.ext())) >>> 0; }
          case 3: { this.cycles += 2; const base = this.fetchAddr - 2; return (base + this.index(this.ext())) >>> 0; }
        }
    }
    return 0;
  }

  // -(An) without the extra 2 cycles (MOVE's destination, and others that overlap it)
  eaNoWait(mode, r, sz) {
    if (mode === 4) {
      this.a[r] -= sz === 1 && r === 7 ? 2 : sz;
      return this.a[r] >>> 0;
    }
    return this.ea(mode, r, sz);
  }

  readMem(a, sz) { return sz === 1 ? this.read8(a) : sz === 2 ? this.read16(a) : this.read32(a); }
  writeMem(a, v, sz) { if (sz === 1) this.write8(a, v); else if (sz === 2) this.write16(a, v); else this.write32(a, v); }

  // an operand's value: a register, memory or an immediate (unsigned, at the size)
  readEa(mode, r, sz) {
    switch (mode) {
      case 0: return this.dget(r, sz);
      case 1: return sz === 4 ? this.a[r] >>> 0 : this.a[r] & MASK[sz];
      case 7:
        if (r === 4) {
          if (sz === 4) return this.ext32();
          const w = this.ext();
          return sz === 1 ? w & 0xff : w;
        }
    }
    return this.readMem(this.ea(mode, r, sz), sz);
  }

  // ---------------------------------------------------------------- the instructions
  build() {
    const ops = this.ops;
    for (let op = 0; op < 0x10000; op++) ops[op] = this.decode(op) || this.illegalOp(op);
  }

  illegalOp(op) {
    const c = this;
    const line = op >> 12;
    if (line === 0xa) return () => c.exception(10, c.instPc);
    if (line === 0xf) return () => c.exception(11, c.instPc);
    if (line === 7) {
      // $71xx-$7Fxx with bit 8 set: invalid, unless a machine's ROM uses them to call into it
      return () => {
        const r = c.native !== null && c.instPc >= c.nativeFrom ? c.native(op) : false;
        if (r === false) c.exception(4, c.instPc);
        else if (r !== 'jump') c.prefetch();
      };
    }
    return () => c.exception(4, c.instPc);
  }

  privilege() { this.exception(8, this.instPc); }

  decode(op) {
    const c = this;
    const line = op >> 12;
    const mode = (op >> 3) & 7, reg = op & 7;
    const rx = (op >> 9) & 7;
    const ok = (m, r, kinds) => validEa(m, r, kinds);
    switch (line) {
      case 0: return this.decodeLine0(op);
      case 1: case 2: case 3: return this.decodeMove(op);
      case 4: return this.decodeLine4(op);
      case 5: {
        const sz = [1, 2, 4, 0][(op >> 6) & 3];
        if (!sz) {
          // Scc and DBcc
          const cc = (op >> 8) & 15;
          if (mode === 1) {
            return () => {
              if (c.cond(cc)) { c.cycles += 4; c.ext(); c.prefetch(); return; }
              c.cycles += 2;
              const cnt = (c.d[reg] - 1) & 0xffff;
              c.d[reg] = (c.d[reg] & ~0xffff) | cnt;
              if (cnt !== 0xffff) {
                const to = (c.fetchAddr - 2 + sext16(c.irc)) >>> 0;
                c.group0Pc = undefined;
                c.jump(to);
              } else {
                // (the branch's first word is read and not used)
                c.cycles += 0;
                c.readProg((c.fetchAddr - 2 + sext16(c.irc)) >>> 0);
                c.ext();
                c.prefetch();
              }
            };
          }
          if (!ok(mode, reg, DATA_ALT)) return null;
          if (mode === 0) return () => { const t = c.cond(cc); c.prefetch(); if (t) c.cycles += 2; c.dset(reg, t ? 0xff : 0, 1); };
          return () => { const a = c.ea(mode, reg, 1); c.read8(a); const t = c.cond(cc); c.prefetch(); c.write8(a, t ? 0xff : 0); };
        }
        // ADDQ and SUBQ
        const q = rx || 8;
        const sub = op & 0x100;
        if (mode === 1) {
          if (sz === 1) return null;
          return () => { c.prefetch(); c.cycles += sz === 4 ? 2 : 4; c.a[reg] = sub ? c.a[reg] - q : c.a[reg] + q; };
        }
        if (!ok(mode, reg, ALT)) return null;
        if (mode === 0) {
          return () => {
            const r = sub ? c.sub(q, c.dget(reg, sz), sz) : c.add(q, c.dget(reg, sz), sz);
            c.prefetch(); if (sz === 4) c.cycles += 4;
            c.dset(reg, r, sz);
          };
        }
        return () => {
          const a = c.ea(mode, reg, sz);
          const v = c.readMem(a, sz);
          const r = sub ? c.sub(q, v, sz) : c.add(q, v, sz);
          c.prefetch();
          c.writeMem(a, r, sz);
        };
      }
      case 6: {
        const cc = (op >> 8) & 15;
        const d8 = op & 0xff;
        if (cc === 1) {
          // BSR
          return () => {
            const base = c.fetchAddr - 2;
            let to, ret;
            if (d8 === 0) { to = base + sext16(c.irc); ret = c.fetchAddr; } else { to = base + sext8(d8); ret = base; }
            c.cycles += 2;
            c.push32(ret >>> 0);
            c.jump(to >>> 0);
          };
        }
        return () => {
          const base = c.fetchAddr - 2;
          if (c.cond(cc)) {
            const to = d8 === 0 ? base + sext16(c.irc) : base + sext8(d8);
            c.cycles += 2;
            c.jump(to >>> 0);
          } else {
            c.cycles += 4;
            if (d8 === 0) c.ext();
            c.prefetch();
          }
        };
      }
      case 7: {
        if (op & 0x100) return null;
        const v = sext8(op & 0xff);
        return () => { c.prefetch(); c.d[rx] = v; c.n = v < 0 ? 1 : 0; c.z = v === 0 ? 1 : 0; c.v = c.c = 0; };
      }
      case 8: case 9: case 11: case 12: case 13: return this.decodeAlu(op);
      case 14: return this.decodeShift(op);
    }
    return null;
  }

  // ---------------------------------------------------------------- line 0: immediates, bits, MOVEP
  decodeLine0(op) {
    const c = this;
    const mode = (op >> 3) & 7, reg = op & 7;
    const rx = (op >> 9) & 7;
    if (op & 0x100) {
      if (mode === 1) {
        // MOVEP
        const opm = (op >> 6) & 3;
        const sz = opm & 1 ? 4 : 2;
        if (opm & 2) {
          return () => {
            const a = (c.a[reg] + sext16(c.ext())) >>> 0;
            const v = c.d[rx];
            if (sz === 4) {
              c.write8(a, v >>> 24); c.write8(a + 2, v >>> 16);
              c.write8(a + 4, v >>> 8); c.write8(a + 6, v);
            } else { c.write8(a, v >>> 8); c.write8(a + 2, v); }
            c.prefetch();
          };
        }
        return () => {
          const a = (c.a[reg] + sext16(c.ext())) >>> 0;
          if (sz === 4) {
            const v = (c.read8(a) << 24) | (c.read8(a + 2) << 16) | (c.read8(a + 4) << 8) | c.read8(a + 6);
            c.d[rx] = v;
          } else {
            const v = (c.read8(a) << 8) | c.read8(a + 2);
            c.dset(rx, v, 2);
          }
          c.prefetch();
        };
      }
      return this.decodeBit(op, (op >> 6) & 3, () => c.d[rx]);
    }
    const kind = (op >> 9) & 7;
    if (kind === 4) {
      // static bit operations, the bit number in an extension word
      return this.decodeBit(op, (op >> 6) & 3, null);
    }
    if (kind === 7) return null;
    const szc = (op >> 6) & 3;
    if (szc === 3) return null;
    const sz = [1, 2, 4][szc];
    // to CCR and SR
    if (mode === 7 && reg === 4 && (kind === 0 || kind === 1 || kind === 5)) {
      if (sz === 4) return null;
      const f = kind === 0 ? (a, b) => a | b : kind === 1 ? (a, b) => a & b : (a, b) => a ^ b;
      if (sz === 1) {
        return () => {
          const w = c.ext();
          c.setCcr(f(c.sr, w) & 0x1f);
          c.cycles += 8;
          c.fetchAddr -= 2;
          c.irc = c.readProg(c.fetchAddr);
          c.fetchAddr += 2;
          c.prefetch();
        };
      }
      return () => {
        if (!c.s) return c.privilege();
        const w = c.ext();
        c.sr = f(c.sr, w) & 0xa71f;
        c.cycles += 8;
        c.fetchAddr -= 2;
        c.irc = c.readProg(c.fetchAddr);
        c.fetchAddr += 2;
        c.prefetch();
      };
    }
    // ORI ANDI SUBI ADDI EORI CMPI
    if (!validEa(mode, reg, kind === 6 ? DATA : DATA_ALT)) return null;
    const imm = () => (sz === 4 ? c.ext32() : sz === 2 ? c.ext() : c.ext() & 0xff);
    const alu = (s, d) => {
      switch (kind) {
        case 0: { const r = (d | s) >>> 0; c.logic(r, sz); return r; }
        case 1: { const r = (d & s) >>> 0; c.logic(r, sz); return r; }
        case 2: return c.sub(s, d, sz);
        case 3: return c.add(s, d, sz);
        case 5: { const r = (d ^ s) >>> 0; c.logic(r, sz); return r; }
        default: c.cmp(s, d, sz); return d;
      }
    };
    if (mode === 0) {
      return () => {
        const s = imm();
        const r = alu(s, c.dget(reg, sz));
        c.prefetch();
        if (sz === 4) c.cycles += kind === 6 ? 2 : 4;
        if (kind !== 6) c.dset(reg, r, sz);
      };
    }
    return () => {
      const s = imm();
      const a = c.ea(mode, reg, sz);
      const v = c.readMem(a, sz);
      const r = alu(s, v);
      c.prefetch();
      if (kind !== 6) c.writeMem(a, r, sz);
    };
  }

  // BTST BCHG BCLR BSET: dyn gives the bit number from Dn, or null for the extension word
  decodeBit(op, kind, dyn) {
    const c = this;
    const mode = (op >> 3) & 7, reg = op & 7;
    if (!validEa(mode, reg, kind === 0 ? (dyn ? DATA : DATA_NOIMM) : DATA_ALT)) return null;
    const apply = (v, bit) => {
      c.z = (v >>> bit) & 1 ? 0 : 1;
      switch (kind) {
        case 1: return (v ^ (1 << bit)) >>> 0;
        case 2: return (v & ~(1 << bit)) >>> 0;
        case 3: return (v | (1 << bit)) >>> 0;
      }
      return v;
    };
    if (mode === 0) {
      return () => {
        const bit = (dyn ? dyn() : c.ext()) & 31;
        const v = c.d[reg] >>> 0;
        const r = apply(v, bit);
        c.prefetch();
        if (kind === 0) c.cycles += 2;
        else if (kind === 2) c.cycles += bit < 16 ? 4 : 6;
        else c.cycles += bit < 16 ? 2 : 4;
        c.d[reg] = r;
      };
    }
    return () => {
      const bit = (dyn ? dyn() : c.ext()) & 7;
      const a = mode === 7 && reg === 4 ? -1 : c.ea(mode, reg, 1);
      const v = a < 0 ? c.ext() & 0xff : c.read8(a);
      const r = apply(v, bit);
      c.prefetch();
      if (a < 0) c.cycles += 2;
      if (kind !== 0) c.write8(a, r);
    };
  }

  // ---------------------------------------------------------------- MOVE and MOVEA
  decodeMove(op) {
    const c = this;
    const sz = [0, 1, 4, 2][op >> 12];
    const sm = (op >> 3) & 7, sr = op & 7;
    const dm = (op >> 6) & 7, dr = (op >> 9) & 7;
    if (!validEa(sm, sr, ALL) || (sz === 1 && sm === 1)) return null;
    if (dm === 1) {
      if (sz === 1) return null;
      return () => {
        const v = c.readEa(sm, sr, sz);
        c.a[dr] = sz === 2 ? sext16(v) : v;
        c.prefetch();
      };
    }
    if (!validEa(dm, dr, DATA_ALT)) return null;
    if (dm === 0) {
      return () => {
        const v = c.readEa(sm, sr, sz);
        c.logic(v, sz);
        c.prefetch();
        c.dset(dr, v, sz);
      };
    }
    if (dm === 4) {
      // -(An): the prefetch before the write, a long's low word first
      return () => {
        const v = c.readEa(sm, sr, sz);
        c.logic(v, sz);
        const a = (c.a[dr] - (sz === 1 && dr === 7 ? 2 : sz)) >>> 0;
        c.prefetch();
        if (sz === 4) { c.a[dr] -= 2; c.write16(a + 2, v); c.a[dr] -= 2; c.write16(a, v >>> 16); } else { c.a[dr] = a; c.writeMem(a, v, sz); }
      };
    }
    if (dm === 7 && dr === 1) {
      // abs.L: the address's second word fetched after the write when the source was memory
      return () => {
        const v = c.readEa(sm, sr, sz);
        c.logic(v, sz);
        if (sm < 2 || (sm === 7 && sr === 4)) {
          c.writeMem(c.ext32(), v, sz);
        } else {
          const h = c.ext();
          c.writeMem(((h << 16) | c.irc) >>> 0, v, sz);
          c.ext();
        }
        c.prefetch();
      };
    }
    if (dm === 3) {
      return () => {
        const v = c.readEa(sm, sr, sz);
        c.logic(v, sz);
        const a = c.a[dr] >>> 0;
        c.writeMem(a, v, sz);
        c.a[dr] += sz === 1 && dr === 7 ? 2 : sz;
        c.prefetch();
      };
    }
    return () => {
      const v = c.readEa(sm, sr, sz);
      c.logic(v, sz);
      const a = c.eaNoWait(dm, dr, sz);
      c.writeMem(a, v, sz);
      c.prefetch();
    };
  }

  // ---------------------------------------------------------------- line 4: miscellaneous
  decodeLine4(op) {
    const c = this;
    const mode = (op >> 3) & 7, reg = op & 7;
    const rx = (op >> 9) & 7;
    if (op & 0x100) {
      const opm = (op >> 6) & 7;
      if (opm === 6) {
        // CHK.W <ea>,Dn
        if (!validEa(mode, reg, DATA)) return null;
        return () => {
          const bound = sext16(c.readEa(mode, reg, 2));
          const v = sext16(c.d[rx]);
          c.prefetch();
          c.z = v === 0 ? 1 : 0;
          c.v = 0; c.c = 0;
          if (v > bound) { c.n = v < 0 ? 1 : 0; c.exception(6, (c.fetchAddr - 4) >>> 0, 4); return; }
          if (v < 0) { c.n = 1; c.exception(6, (c.fetchAddr - 4) >>> 0, 6); return; }
          c.cycles += 6;
        };
      }
      if (opm === 7) {
        // LEA
        if (!validEa(mode, reg, CONTROL)) return null;
        return () => {
          const a = c.ea(mode, reg, 4);
          if (mode === 6 || (mode === 7 && reg === 3)) c.cycles += 2;
          c.a[rx] = a;
          c.prefetch();
        };
      }
      return null;
    }
    const sub = (op >> 8) & 15;
    const szc = (op >> 6) & 3;
    const sz = [1, 2, 4, 0][szc];
    switch (sub) {
      case 0: case 2: case 4: case 6: {
        if (szc === 3) {
          if (sub === 0) {
            // MOVE from SR
            if (!validEa(mode, reg, DATA_ALT)) return null;
            if (mode === 0) return () => { c.prefetch(); c.cycles += 2; c.dset(reg, c.sr, 2); };
            return () => { const a = c.ea(mode, reg, 2); c.read16(a); c.prefetch(); c.write16(a, c.sr); };
          }
          if (sub === 2) return null;
          // MOVE to CCR (4), MOVE to SR (6)
          if (!validEa(mode, reg, DATA)) return null;
          if (sub === 4) {
            return () => {
              const v = c.readEa(mode, reg, 2);
              c.setCcr(v & 0x1f);
              c.cycles += 4;
              c.fetchAddr -= 2;
              c.irc = c.readProg(c.fetchAddr);
              c.fetchAddr += 2;
              c.prefetch();
            };
          }
          return () => {
            if (!c.s) return c.privilege();
            const v = c.readEa(mode, reg, 2);
            c.sr = v & 0xa71f;
            c.cycles += 4;
            c.fetchAddr -= 2;
            c.irc = c.readProg(c.fetchAddr);
            c.fetchAddr += 2;
            c.prefetch();
          };
        }
        // NEGX CLR NEG NOT
        if (!validEa(mode, reg, DATA_ALT)) return null;
        const f = (v) => {
          switch (sub) {
            case 0: return c.subx(v, 0, sz);
            case 2: c.n = c.v = c.c = 0; c.z = 1; return 0;
            case 4: return c.sub(v, 0, sz);
            default: { const r = (~v & MASK[sz]) >>> 0; c.logic(r, sz); return r; }
          }
        };
        if (mode === 0) return () => { const r = f(c.dget(reg, sz)); c.prefetch(); if (sz === 4) c.cycles += 2; c.dset(reg, r, sz); };
        return () => { const a = c.ea(mode, reg, sz); const v = c.readMem(a, sz); const r = f(v); c.prefetch(); c.writeMem(a, r, sz); };
      }
      case 8: {
        if (szc === 0) {
          // NBCD
          if (!validEa(mode, reg, DATA_ALT)) return null;
          if (mode === 0) return () => { const r = c.sbcd(c.d[reg] & 0xff, 0); c.prefetch(); c.cycles += 2; c.dset(reg, r, 1); };
          return () => { const a = c.ea(mode, reg, 1); const r = c.sbcd(c.read8(a), 0); c.prefetch(); c.write8(a, r); };
        }
        if (szc === 1) {
          if (mode === 0) {
            // SWAP
            return () => { const v = c.d[reg] >>> 0; const r = ((v >>> 16) | (v << 16)) >>> 0; c.logic(r, 4); c.d[reg] = r; c.prefetch(); };
          }
          // PEA
          if (!validEa(mode, reg, CONTROL)) return null;
          return () => {
            const a = c.ea(mode, reg, 4);
            if (mode === 6 || (mode === 7 && reg === 3)) c.cycles += 2;
            if (mode === 2) { c.prefetch(); c.push32(a); return; }
            c.push32(a);
            c.prefetch();
          };
        }
        // EXT, MOVEM registers to memory
        if (mode === 0) {
          if (szc === 2) return () => { const v = sext8(c.d[reg]); c.logic(v, 2); c.dset(reg, v, 2); c.prefetch(); };
          return () => { const v = sext16(c.d[reg]); c.logic(v, 4); c.d[reg] = v; c.prefetch(); };
        }
        if (!(mode === 4 || validEa(mode, reg, CONTROL_ALT))) return null;
        return this.movemToMem(op, szc === 3 ? 4 : 2);
      }
      case 10: {
        if (op === 0x4afc) return null; // ILLEGAL
        if (szc === 3) {
          // TAS
          if (!validEa(mode, reg, DATA_ALT)) return null;
          if (mode === 0) return () => { const v = c.d[reg] & 0xff; c.logic(v, 1); c.d[reg] |= 0x80; c.prefetch(); };
          return () => {
            const a = c.ea(mode, reg, 1);
            const v = c.read8(a);
            c.logic(v, 1);
            c.cycles += 2;
            c.write8(a, v | 0x80);
            c.prefetch();
          };
        }
        // TST
        if (!validEa(mode, reg, DATA_ALT)) return null;
        return () => { const v = c.readEa(mode, reg, sz); c.logic(v, sz); c.prefetch(); };
      }
      case 12: {
        // MOVEM memory to registers
        if (szc < 2) return null;
        if (!(mode === 3 || validEa(mode, reg, CONTROL))) return null;
        return this.movemToReg(op, szc === 3 ? 4 : 2);
      }
      case 14: {
        if (szc === 1) {
          const k = (op >> 3) & 7;
          if (k < 2) {
            // TRAP #n
            const n = op & 15;
            return () => c.exception(32 + n, (c.fetchAddr - 2) >>> 0, 4);
          }
          if (k === 2) {
            // LINK
            return () => {
              const d = sext16(c.ext());
              c.a[7] -= 4;
              const sp = c.a[7] >>> 0;
              c.write32lo(sp, reg === 7 ? sp : c.a[reg]);
              c.a[reg] = sp;
              c.a[7] += d;
              c.prefetch();
            };
          }
          if (k === 3) {
            // UNLK
            return () => {
              const a = c.a[reg] >>> 0;
              const v = c.read32(a);
              c.a[7] = a + 4;
              c.a[reg] = v;
              c.prefetch();
            };
          }
          if (k === 4) return () => { if (!c.s) return c.privilege(); c.usp = c.a[reg] >>> 0; c.prefetch(); };
          if (k === 5) return () => { if (!c.s) return c.privilege(); c.a[reg] = c.usp; c.prefetch(); };
          switch (op) {
            case 0x4e70: // RESET
              return () => {
                if (!c.s) return c.privilege();
                c.cycles += 128;
                if (c.onReset) c.onReset();
                c.prefetch();
              };
            case 0x4e71: return () => c.prefetch(); // NOP
            case 0x4e72: // STOP
              return () => {
                if (!c.s) return c.privilege();
                const v = c.ext();
                c.sr = v & 0xa71f;
                c.prefetch();
                c.stopped = true;
                return 'stop';
              };
            case 0x4e73: // RTE
              return () => {
                if (!c.s) return c.privilege();
                const sp = c.a[7] >>> 0;
                const sr = c.read16(sp);
                const pc = c.read32(sp + 2);
                c.a[7] = sp + 6;
                c.sr = sr & 0xa71f;
                c.jump(pc);
              };
            case 0x4e75: // RTS
              return () => { const pc = c.pop32(); c.jump(pc); };
            case 0x4e76: // TRAPV
              return () => { c.prefetch(); if (c.v) c.exception(7, (c.fetchAddr - 4) >>> 0, 0); };
            case 0x4e77: // RTR
              return () => {
                const sp = c.a[7] >>> 0;
                const ccr = c.read16(sp);
                const pc = c.read32(sp + 2);
                c.a[7] = sp + 6;
                c.setCcr(ccr & 0x1f);
                c.jump(pc);
              };
          }
          return null;
        }
        if (szc === 2 || szc === 3) {
          // JSR, JMP
          if (!validEa(mode, reg, CONTROL)) return null;
          const jsr = szc === 2;
          return () => {
            let to;
            const base = c.fetchAddr - 2;
            switch (mode) {
              case 2: to = c.a[reg]; break;
              case 5: c.cycles += 2; to = c.a[reg] + sext16(c.irc); break;
              case 6: c.cycles += 6; to = c.a[reg] + c.index(c.irc); break;
              default:
                switch (reg) {
                  case 0: c.cycles += 2; to = sext16(c.irc); break;
                  case 1: { const h = c.ext(); to = (h << 16) | c.irc; break; }
                  case 2: c.cycles += 2; to = base + sext16(c.irc); break;
                  default: c.cycles += 6; to = base + c.index(c.irc); break;
                }
            }
            to >>>= 0;
            const ret = mode === 2 ? c.fetchAddr - 4 + 2 - 2 + 0 : 0;
            if (jsr) {
              const r = (mode === 2 ? c.fetchAddr - 2 : c.fetchAddr) >>> 0;
              c.fetchAddr = to;
              c.irc = c.readProg(to);
              c.fetchAddr += 2;
              c.push32(r);
              c.prefetch();
            } else c.jump(to);
            return ret;
          };
        }
        return null;
      }
    }
    return null;
  }

  movemToMem(op, sz) {
    const c = this;
    const mode = (op >> 3) & 7, reg = op & 7;
    return () => {
      const mask = c.ext();
      if (mode === 4) {
        let a = c.a[reg] >>> 0;
        const start = a;
        for (let i = 0; i < 16; i++) {
          if (!(mask & (1 << i))) continue;
          const r = 15 - i;
          const v = r < 8 ? c.d[r] : c.a[r - 8];
          a = (a - sz) >>> 0;
          if (sz === 4) c.write32lo(a, v); else c.write16(a, v);
        }
        c.a[reg] = a;
        void start;
      } else {
        let a = c.ea(mode, reg, sz);
        for (let i = 0; i < 16; i++) {
          if (!(mask & (1 << i))) continue;
          const v = i < 8 ? c.d[i] : c.a[i - 8];
          if (sz === 4) c.write32(a, v); else c.write16(a, v);
          a = (a + sz) >>> 0;
        }
      }
      c.prefetch();
    };
  }

  movemToReg(op, sz) {
    const c = this;
    const mode = (op >> 3) & 7, reg = op & 7;
    return () => {
      const mask = c.ext();
      let a;
      if (mode === 3) { a = c.a[reg] >>> 0; if (a & 1) c.a[reg] += 2; } else a = c.ea(mode, reg, sz);
      for (let i = 0; i < 16; i++) {
        if (!(mask & (1 << i))) continue;
        const v = sz === 4 ? c.read32(a) : sext16(c.read16(a));
        if (i < 8) c.d[i] = v; else c.a[i - 8] = v;
        a = (a + sz) >>> 0;
      }
      c.read16(a);
      if (mode === 3) c.a[reg] = a;
      c.prefetch();
    };
  }

  // ---------------------------------------------------------------- lines 8, 9, B, C, D
  decodeAlu(op) {
    const c = this;
    const line = op >> 12;
    const mode = (op >> 3) & 7, reg = op & 7;
    const rx = (op >> 9) & 7;
    const opm = (op >> 6) & 7;
    // the word-sized multiplies and divides, and their kin
    if (opm === 3 || opm === 7) {
      if (line === 9 || line === 13 || line === 11) {
        // SUBA ADDA CMPA
        if (!validEa(mode, reg, ALL)) return null;
        const sz = opm === 7 ? 4 : 2;
        return () => {
          let s = c.readEa(mode, reg, sz);
          if (sz === 2) s = sext16(s);
          const d = c.a[rx];
          if (line === 11) {
            c.cmp(s >>> 0, d >>> 0, 4);
            c.prefetch();
            c.cycles += 2;
            return;
          }
          c.a[rx] = line === 9 ? d - s : d + s;
          c.prefetch();
          c.cycles += sz === 2 || mode < 2 || (mode === 7 && reg === 4) ? 4 : 2;
        };
      }
      if (!validEa(mode, reg, DATA)) return null;
      const signed = opm === 7;
      if (line === 12) {
        // MULU MULS
        return () => {
          const s = c.readEa(mode, reg, 2);
          let r, n = 0;
          if (signed) {
            r = sext16(s) * sext16(c.d[rx]);
            let b = (s << 1) & 0x1ffff;
            for (let i = 0; i < 16; i++, b >>= 1) if (((b & 3) === 1) || ((b & 3) === 2)) n++;
          } else {
            r = s * (c.d[rx] & 0xffff);
            for (let b = s; b; b >>= 1) n += b & 1;
          }
          c.prefetch();
          c.cycles += 34 + 2 * n;
          c.d[rx] = r;
          c.logic(r >>> 0, 4);
        };
      }
      // DIVU DIVS
      return () => {
        const s = c.readEa(mode, reg, 2);
        const dv = c.d[rx];
        if (s === 0) {
          c.prefetch();
          c.cycles += 4;
          c.n = 0; c.z = 0; c.v = 0; c.c = 0;
          c.exception(5, (c.fetchAddr - 4) >>> 0, 4);
          return;
        }
        if (!signed) {
          const ud = dv >>> 0;
          const q = Math.floor(ud / s);
          c.cycles += divuCycles(ud, s) - 4;
          c.prefetch();
          if (q > 0xffff) { c.v = 1; c.c = 0; return; }
          const r = ud - q * s;
          c.d[rx] = (r << 16) | q;
          c.n = q & 0x8000 ? 1 : 0; c.z = q === 0 ? 1 : 0; c.v = c.c = 0;
          return;
        }
        const sd = sext16(s);
        const q = Math.trunc(dv / sd);
        const over = q > 32767 || q < -32768;
        c.cycles += (over ? (dv < 0 ? 18 : 16) : divsCycles(dv, sd)) - 4;
        c.prefetch();
        if (over) { c.v = 1; c.c = 0; return; }
        const r = dv - q * sd;
        c.d[rx] = (r << 16) | (q & 0xffff);
        c.n = q < 0 ? 1 : 0; c.z = q === 0 ? 1 : 0; c.v = c.c = 0;
      };
    }
    const sz = [1, 2, 4][opm & 3];
    const toEa = opm & 4;
    if (toEa && mode < 2) {
      // the register forms: SBCD/ABCD (8, C), SUBX/ADDX (9, D), CMPM/EOR (B), EXG (C)
      if (line === 11) {
        if (mode === 1) {
          // CMPM (Ay)+,(Ax)+
          return () => {
            const s = c.readMem(c.ea(3, reg, sz), sz);
            const d = c.readMem(c.ea(3, rx, sz), sz);
            c.cmp(s, d, sz);
            c.prefetch();
          };
        }
        // EOR Dn,Dn
        return () => {
          const r = (c.dget(reg, sz) ^ c.dget(rx, sz)) >>> 0;
          c.logic(r, sz);
          c.prefetch();
          if (sz === 4) c.cycles += 4;
          c.dset(reg, r, sz);
        };
      }
      if (line === 12 && opm !== 4) {
        // EXG
        const k = (op >> 3) & 0x1f;
        if (opm === 5 && k === 8) return () => { const t = c.d[rx]; c.d[rx] = c.d[reg]; c.d[reg] = t; c.prefetch(); c.cycles += 2; };
        if (opm === 5 && k === 9) return () => { const t = c.a[rx]; c.a[rx] = c.a[reg]; c.a[reg] = t; c.prefetch(); c.cycles += 2; };
        if (opm === 6 && k === 17) return () => { const t = c.d[rx]; c.d[rx] = c.a[reg]; c.a[reg] = t; c.prefetch(); c.cycles += 2; };
        return null;
      }
      const bcd = line === 8 || line === 12;
      if (bcd && opm !== 4) return null;
      const f = (s, d) => {
        if (line === 8) return c.sbcd(s, d);
        if (line === 12) return c.abcd(s, d);
        return line === 9 ? c.subx(s, d, sz) : c.addx(s, d, sz);
      };
      if (mode === 0) {
        return () => {
          const r = f(c.dget(reg, sz), c.dget(rx, sz));
          c.prefetch();
          if (bcd) c.cycles += 2; else if (sz === 4) c.cycles += 4;
          c.dset(rx, r, sz);
        };
      }
      return () => {
        c.cycles += 2;
        let s, d, da;
        if (sz === 4) {
          c.a[reg] -= 2; s = c.read16(c.a[reg] >>> 0); c.a[reg] -= 2; s = ((c.read16(c.a[reg] >>> 0) << 16) | s) >>> 0;
          c.a[rx] -= 2; d = c.read16(c.a[rx] >>> 0); c.a[rx] -= 2; da = c.a[rx] >>> 0; d = ((c.read16(da) << 16) | d) >>> 0;
        } else {
          s = c.readMem(c.eaNoWait(4, reg, sz), sz);
          da = c.eaNoWait(4, rx, sz);
          d = c.readMem(da, sz);
        }
        const r = f(s, d);
        if (sz === 4) { c.write16(da + 2, r); c.prefetch(); c.write16(da, r >>> 16); } else { c.prefetch(); c.writeMem(da, r, sz); }
      };
    }
    const f = (s, d) => {
      switch (line) {
        case 8: { const r = (s | d) >>> 0; c.logic(r, sz); return r; }
        case 9: return c.sub(s, d, sz);
        case 11: if (toEa) { const r = (s ^ d) >>> 0; c.logic(r, sz); return r; } c.cmp(s, d, sz); return d;
        case 12: { const r = (s & d) >>> 0; c.logic(r, sz); return r; }
        default: return c.add(s, d, sz);
      }
    };
    if (!toEa) {
      // <ea>,Dn
      const kinds = line === 8 || line === 12 ? DATA : ALL;
      if (!validEa(mode, reg, kinds) || (sz === 1 && mode === 1)) return null;
      return () => {
        const s = c.readEa(mode, reg, sz);
        const r = f(s, c.dget(rx, sz));
        c.prefetch();
        if (sz === 4) c.cycles += line === 11 ? 2 : mode < 2 || (mode === 7 && reg === 4) ? 4 : 2;
        if (line !== 11) c.dset(rx, r, sz);
      };
    }
    // Dn,<ea>
    if (!validEa(mode, reg, MEM_ALT)) return null;
    return () => {
      const a = c.ea(mode, reg, sz);
      const v = c.readMem(a, sz);
      const r = f(c.dget(rx, sz), v);
      c.prefetch();
      c.writeMem(a, r, sz);
    };
  }

  // ---------------------------------------------------------------- line E: shifts and rotates
  decodeShift(op) {
    const c = this;
    const mode = (op >> 3) & 7, reg = op & 7;
    const szc = (op >> 6) & 3;
    const left = (op >> 8) & 1;
    if (szc === 3) {
      // memory, a word by one
      if ((op >> 11) & 1) return null;
      const kind = (op >> 9) & 3;
      if (!validEa(mode, reg, MEM_ALT)) return null;
      return () => {
        const a = c.ea(mode, reg, 2);
        const v = c.read16(a);
        const r = c.shift(kind, left, v, 1, 2);
        c.prefetch();
        c.write16(a, r);
      };
    }
    const sz = [1, 2, 4][szc];
    const kind = (op >> 3) & 3;
    const rx = (op >> 9) & 7;
    const byReg = (op >> 5) & 1;
    return () => {
      const cnt = byReg ? c.d[rx] & 63 : rx || 8;
      const r = c.shift(kind, left, c.dget(reg, sz), cnt, sz);
      c.prefetch();
      c.cycles += (sz === 4 ? 4 : 2) + 2 * cnt;
      c.dset(reg, r, sz);
    };
  }

  // kind: 0 AS, 1 LS, 2 ROX, 3 RO
  shift(kind, left, v, cnt, sz) {
    const m = MASK[sz], msb = MSB[sz] >>> 0, bits = sz * 8;
    v >>>= 0;
    if (cnt === 0) {
      this.c = kind === 2 ? this.x : 0;
      this.v = 0;
      this.nz(v, sz);
      return v;
    }
    let out = 0, vf = 0;
    switch (kind) {
      case 0:
        if (left) {
          for (let i = 0; i < cnt; i++) {
            out = v & msb ? 1 : 0;
            v = (v * 2) % (m + 1);
            if ((v & msb ? 1 : 0) !== out) vf = 1;
          }
        } else {
          const sign = v & msb;
          for (let i = 0; i < cnt; i++) { out = v & 1; v = (v >>> 1) | sign; }
        }
        this.x = this.c = out;
        break;
      case 1:
        if (left) for (let i = 0; i < cnt; i++) { out = v & msb ? 1 : 0; v = (v * 2) % (m + 1); }
        else for (let i = 0; i < cnt; i++) { out = v & 1; v >>>= 1; }
        this.x = this.c = out;
        break;
      case 2: {
        let x = this.x;
        if (left) for (let i = 0; i < cnt; i++) { out = v & msb ? 1 : 0; v = ((v * 2) % (m + 1)) + x; x = out; }
        else for (let i = 0; i < cnt; i++) { out = v & 1; v = (v >>> 1) + (x ? msb : 0); x = out; }
        this.x = this.c = x;
        break;
      }
      default: {
        const k = cnt % bits;
        if (k) v = left ? (((v * 2 ** k) % (m + 1)) + Math.floor(v / 2 ** (bits - k))) : ((v >>> k) + ((v % 2 ** k) * 2 ** (bits - k)));
        v = v % (m + 1);
        this.c = left ? v & 1 : v & msb ? 1 : 0;
        break;
      }
    }
    v >>>= 0;
    this.v = vf;
    this.nz(v, sz);
    return v;
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      d: Array.from(this.d), a: Array.from(this.a), usp: this.usp, ssp: this.ssp, sr: this.sr,
      ir: this.ir, irc: this.irc, fetchAddr: this.fetchAddr, cycles: this.cycles, stopped: this.stopped,
      halted: this.halted, ipl: this.ipl,
    };
  }

  loadState(s) {
    this.d.set(s.d); this.a.set(s.a);
    this.s = (s.sr >> 13) & 1;
    this.usp = s.usp; this.ssp = s.ssp;
    this.setCcr(s.sr); this.t = (s.sr >> 15) & 1; this.intMask = (s.sr >> 8) & 7;
    this.ir = s.ir; this.irc = s.irc; this.fetchAddr = s.fetchAddr;
    this.cycles = s.cycles; this.stopped = s.stopped; this.halted = s.halted; this.ipl = s.ipl || 0;
  }
}

// ---------------------------------------------------------------- addressing mode classes
const ALL = 0xfff; // every mode: Dn An (An) (An)+ -(An) d16 d8 abs.W abs.L d16(PC) d8(PC) #
const DATA = 0xffd; // not An
const DATA_NOIMM = 0x7fd; // not An or #
const ALT = 0x1ff; // alterable: not PC-relative or #
const DATA_ALT = 0x1fd;
const MEM_ALT = 0x1fc;
const CONTROL = 0x7e4; // (An) d16 d8 abs.W abs.L d16(PC) d8(PC)
const CONTROL_ALT = 0x1e4;

// bit n of a class for each mode: 0 Dn, 1 An, 2 (An), 3 (An)+, 4 -(An), 5 d16(An), 6 d8(An,Xn),
// 7 abs.W, 8 abs.L, 9 d16(PC), 10 d8(PC,Xn), 11 #
function validEa(mode, reg, kinds) {
  const k = mode < 7 ? mode : reg < 5 ? 7 + reg : 99;
  return k < 12 && (kinds & (1 << k)) !== 0;
}

// DIVU's time: Jorge Cwik's account of the microcode's loop ("Cycle exact DIVU and DIVS")
export function divuCycles(dividend, divisor) {
  if ((dividend >>> 16) >= divisor) return 10;
  let mcycles = 38;
  const hdivisor = divisor * 65536;
  for (let i = 0; i < 15; i++) {
    const temp = dividend;
    dividend = (dividend * 2) % 0x100000000;
    if (temp >= 0x80000000) dividend = (dividend - hdivisor) >>> 0;
    else {
      mcycles += 2;
      if (dividend >= hdivisor) { dividend -= hdivisor; mcycles--; }
    }
  }
  return mcycles * 2;
}

export function divsCycles(dividend, divisor) {
  let mcycles = 6;
  if (dividend < 0) mcycles++;
  const ad = Math.abs(dividend), as = Math.abs(divisor);
  if (Math.floor(ad / 65536) >= as) return (mcycles + 2) * 2;
  let aquot = Math.floor(ad / as);
  mcycles += 55;
  if (divisor >= 0) {
    if (dividend >= 0) mcycles--;
    else mcycles++;
  }
  for (let i = 0; i < 15; i++) {
    if (!(aquot & 0x8000)) mcycles++;
    aquot = (aquot << 1) & 0xffff;
  }
  return mcycles * 2;
}
