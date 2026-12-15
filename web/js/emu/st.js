// The Atari ST, STE and Mega STE for STEmu, written for it in 2026. GPL v2 or later, see
// LICENSE.
//
// The machine needs no browser: tools and tests run it in Node. It ties the 68000 (cpu68k.js)
// to its memory, the GLUE and Shifter (video.js), the MFP (mfp.js), the keyboard's ACIA and
// IKBD (ikbd.js), the YM2149 and the STE's DMA sound and Microwire (sound.js), the blitter
// (blitter.js) and the STE's joypad ports. With no TOS (the default) STEmu's own small ROM
// (strom.js, real 68000 code) is at $FC0000 on an ST and $E00000 on an STE, and GEMDOS, the
// BIOS and the XBIOS are done in JavaScript (tos.js); a program is put in memory and started as
// TOS would start it.
//
// Time is the CPU's clock (8021247 Hz, a PAL ST's), counted in cpu.cycles. The machine runs
// from event to event: the GLUE's (each line's start, the picture's end on it, Timer B, the
// VBL), the MFP's timers, the IKBD's bytes, the DMA sound's frame end; the CPU runs between
// them, and an event brought nearer by a register written stops it there.
//
// runFrame() runs until the next frame starts: the picture in video.fb is then complete.
//
// Memory map: RAM from 0 (its first 8 bytes read from the ROM, as on the real machine, and the
// first 2K for supervisor mode only: a user-mode access is a bus error), what is above RAM
// below 4 MB reads $FF, 4 MB-$DFFFFF a bus error; the ROM; the cartridge port at $FA0000 (empty:
// $FF); the hardware's registers at $FF8000 (supervisor mode only), with a bus error for
// those this model hasn't (the blitter on a plain ST, the STE's DMA sound and joypad ports on
// an ST, the Mega STE's cache register on others), as programs test for them that way.

import { Cpu68k } from './cpu68k.js';
import { Video } from './video.js';
import { Mfp, REG as MFP_REG } from './mfp.js';
import { Ikbd } from './ikbd.js';
import { Sound } from './sound.js';
import { Blitter } from './blitter.js';
import { SCAN } from './keys.js';
import { readDisk } from './disk.js';
import { Fdc } from './fdc.js';
import { Rtc } from './rtc.js';
import { NoTos } from './tos.js';

export const PAL_HZ = 8021247;
export const JOY = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, FIRE1: 16, FIRE2: 32 };
// the STE's Jaguar pads (setPad): the directions, the three fire buttons, pause and option,
// and the keypad's 12 keys from bit 9 (0-9, then * and #)
export const PAD = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, A: 16, B: 32, C: 64, PAUSE: 128, OPTION: 256, KEY0: 512 };

export const MODELS = {
  st: { name: '520ST', memory: 512, ste: false, blitter: false, mega: false },
  '1040': { name: '1040ST', memory: 1024, ste: false, blitter: false, mega: false },
  megast: { name: 'Mega ST', memory: 1024, ste: false, blitter: true, mega: true },
  ste: { name: 'STE', memory: 1024, ste: true, blitter: true, mega: false },
  megaste: { name: 'Mega STE', memory: 1024, ste: true, blitter: true, mega: true, megaste: true },
};

class BusError extends Error {}

export class AtariST {
  // model: 'st' (a 520ST), '1040', 'megast', 'ste' or 'megaste'; memory: KB (512, 1024, 2048,
  // 4096; the model's own when 0); blitter: true/false (the model's when null); hz: 50 or 60
  // (the frequency TOS starts in; PAL or NTSC); tos: a TOS ROM image (EmuTOS or Atari's: it
  // boots), else STEmu's own; sampleRate; startTime (a Date: the clock's start); drives: 1 or
  // 2 floppy drives; fastDisk: the disks turn 20 times as fast (the default in Node); monitor:
  // 'colour' (the SC1224) or 'mono' (the SM124: high resolution, GPIP 7 low)
  constructor({ model = 'st', memory = 0, blitter = null, hz = 50, tos = null, sampleRate = 48000, startTime = null, drives = 2, fastDisk = typeof window === 'undefined', monitor = 'colour' } = {}) {
    this.cpu = new Cpu68k(this);
    this.cpu.slots = true;
    this.files = new Map(); // GEMDOS's drive: upper-case name (with \ between folders) to Uint8Array
    this.onConsole = null; // (text): what the program prints through GEMDOS or the BIOS
    this.onExit = null; // (code)
    this.onFileWrite = null; // (name): a file was written or deleted
    this.sampleRate = sampleRate;
    this.driveCount = drives;
    this.fastDisk = fastDisk;
    this.onDiskWrite = null; // (disk, drive): a disk's image was written to
    this.configure({ model, memory, blitter, hz, tos, startTime, monitor });
  }

  // another model, memory or TOS for this machine, and switched on again (reset()); the files
  // stay. A page should do this rather than make a new machine (a second one's code runs slower
  // in browsers, compiled for the first one's objects).
  configure({ model = this.model, memory = 0, blitter = null, hz = this.hzChoice || 50, tos = this.tosImage || null, startTime = null, monitor = this.monitor || 'colour' } = {}) {
    this.monitor = monitor === 'mono' ? 'mono' : 'colour';
    if (!MODELS[model]) model = 'st';
    const spec = MODELS[model];
    this.model = model;
    this.spec = spec;
    this.ste = spec.ste;
    this.mega = spec.mega;
    this.megaste = !!spec.megaste;
    this.hasBlitter = blitter === null ? spec.blitter : !!blitter;
    let kb = memory || spec.memory;
    kb = [512, 1024, 2048, 4096].includes(kb) ? kb : spec.memory;
    this.memoryKb = kb;
    this.ramSize = kb * 1024;
    this.ramMask = this.ramSize - 1;
    if (!this.mem || this.mem.length !== this.ramSize) this.mem = new Uint8Array(this.ramSize);
    this.hzChoice = hz === 60 ? 60 : 50;
    this.tosImage = tos;
    this.startTime = startTime || new Date();
    this.hz = PAL_HZ;
    this.mfp = new Mfp(this.hz, () => this.updateIpl());
    this.mfp.onTimeout = null;
    this.ikbd = new Ikbd(this.hz, () => this.mfp.setInput(4, this.ikbd.irq ? 0 : 1));
    this.ikbd.onSchedule = (t) => this.reschedule(t);
    this.ikbd.startTime = this.startTime;
    this.video = new Video(this);
    this.sound = new Sound({
      sampleRate: this.sampleRate, clock: this.hz, ste: this.ste,
      readByte: (a) => (a < this.ramSize ? this.mem[a] : 0xff),
      onFrameEnd: () => this.dmaFrameEnd(),
    });
    this.sound.onSchedule = (t) => this.reschedule(t);
    this.apu = this.sound;
    this.blitter = new Blitter({
      read16: (a) => this.dmaRead16(a),
      write16: (a, v) => this.dmaWrite16(a, v),
      done: (level) => this.mfp.setInput(3, level),
    });
    const old = this.fdc;
    this.fdc = new Fdc(this, { drives: this.driveCount, fast: this.fastDisk });
    this.fdc.onWrite = (n) => { if (this.onDiskWrite) this.onDiskWrite(this.fdc.drives[n].disk, n); };
    if (old) old.drives.forEach((d, i) => { this.fdc.drives[i].disk = d.disk; });
    this.rtc = new Rtc(this);
    this.tos = new NoTos(this);
    this.cpu.native = (op) => this.tos.native(op);
    this.cpu.iack = (level) => this.iack(level);
    this.cpu.onReset = () => this.resetChips();
    this.reset();
  }

  get time() { return this.cpu.cycles / this.hz; }
  get frames() { return this.video.frames; }
  get clock() { return this.hz; }

  // the machine as switched on: no TOS's own work done, STEmu's ROM in, the vectors and system
  // variables as TOS leaves them, the CPU waiting for a program (the files stay)
  reset() {
    this.mem.fill(0);
    this.cpu.cycles = 0;
    this.cpu.reset(false);
    this.cpu.speed = 1;
    // the memory controller's banks: the chips there are (512K in bank 0 for 512K, 512K + 512K
    // for 1 MB, 2 MB for 2 MB, 2 MB + 2 MB for 4 MB) and $FF8001 as TOS leaves it for them; a
    // TOS booting writes its own after its size test (0 at switching on)
    this.banks = this.memoryKb === 512 ? [0x80000, 0] : this.memoryKb === 1024 ? [0x80000, 0x80000] : this.memoryKb === 2048 ? [0x200000, 0] : [0x200000, 0x200000];
    this.setMmu(this.tosImage ? 0 : this.memoryKb === 512 ? 0x04 : this.memoryKb === 1024 ? 0x05 : this.memoryKb === 2048 ? 0x08 : 0x0a);
    this.cacheReg = 0;
    // the Mega STE's SCU (its VME bus's interrupt masks: kept) and SCC
    this.scu = new Uint8Array(8);
    this.scc = [{ ptr: 0, regs: new Uint8Array(16) }, { ptr: 0, regs: new Uint8Array(16) }];
    this.padSelect = 0xffff;
    this.pads = [0, 0];
    this.joy = [0, 0];
    this.vblPending = false;
    this.hblPending = false;
    this.exited = false;
    this.exitCode = 0;
    this.exitCheck = null;
    this.error = null;
    this.console = '';
    this.resetChips();
    this.mouseAt = null;
    // the ROM: the user's TOS (stage 2), or STEmu's own
    if (this.tosImage) this.tos.installTos(this.tosImage);
    else this.tos.install();
  }

  resetChips() {
    const now = this.cpu.cycles;
    this.mfp.reset();
    this.mfp.setInput(7, this.monitor === 'mono' ? 0 : 1); // (the monitor: GPIP 7 low for monochrome)
    this.mfp.setInput(5, 1);
    this.mfp.setInput(4, 1);
    this.mfp.setInput(3, 1);
    this.mfp.setInput(0, 0);
    this.ikbd.reset(now);
    this.video.reset(now);
    this.video.sync = this.hzChoice === 50 ? 2 : 0;
    this.video.startFrame();
    this.video.beginLine(now);
    this.sound.reset(now);
    this.blitter.reset();
    this.fdc.reset(now);
    this.updateIpl();
  }

  // the WD1772's INTRQ: GPIP 5 low while it is set
  fdcIrq(on) { this.mfp.setInput(5, on ? 0 : 1); }

  // the DMA's bytes: RAM as the memory controller maps it (nothing elsewhere)
  dmaByte(a) { const p = this.mmuAddr(a & 0x3fffff); return p >= 0 ? this.mem[p] : 0xff; }
  dmaPutByte(a, v) { const p = this.mmuAddr(a & 0x3fffff); if (p >= 0) this.mem[p] = v; }

  // ---------------------------------------------------------------- programs
  // a GEMDOS program (.PRG, .TOS, .TTP, .APP) into memory, started as TOS starts one: its
  // basepage, its relocations, the command line, in user mode. name: its file name.
  loadPrg(bytes, { args = '', name = 'PROGRAM.PRG' } = {}) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    return this.tos.loadPrg(bytes, { args, name });
  }

  // (PCEmu's name for it)
  loadExe(bytes, opts) { return this.loadPrg(bytes, opts); }

  // a floppy disk image (.st or .msa) into drive A: (drive: 1 for B:), as a player would put it
  // in: with TOS running it sees the disk change. Without TOS its files also go onto GEMDOS's
  // drive unless files: false. writeProtect: the disk's tab. The Disk is returned.
  insertDisk(bytes, { name = 'DISK.ST', files = true, drive = 0, writeProtect = false } = {}) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const disk = readDisk(bytes, name);
    disk.writeProtect = writeProtect;
    this.fdc.insert(drive, disk, this.cpu.cycles, this.cpu.cycles > 0);
    if (files && !this.tos.tosRom && drive === 0) for (const [k, v] of disk.files()) if (!this.files.has(k)) this.files.set(k, v);
    return disk;
  }

  ejectDisk(drive = 0) { this.fdc.insert(drive, null, this.cpu.cycles, this.cpu.cycles > 0); }

  // the disk in drive A: (or B:), a Disk (data: its sectors; bytes(): as an .st or .msa to save)
  get disk() { return this.fdc ? this.fdc.drives[0].disk : null; }
  set disk(d) { this.fdc.drives[0].disk = d; }
  diskIn(drive = 0) { return this.fdc.drives[drive & 1].disk; }

  // starts the inserted disk as TOS would without its desktop: its boot sector run if it is
  // executable (the 256 words add up to $1234), then the first program in its AUTO folder.
  // True if there was something to run.
  bootDisk() { return this.tos.bootDisk(); }

  // ---------------------------------------------------------------- the CPU's bus
  read8(a) {
    if (a < this.ramLimit) {
      if (a < 0x800) {
        if (!this.cpu.s) this.cpu.busError();
        if (a < 8) return this.tos.romByte(a);
      }
      return this.mem[a];
    }
    return this.readHigh8(a);
  }

  read16(a) {
    if (a < this.ramLimit) {
      if (a < 0x800) {
        if (!this.cpu.s) this.cpu.busError();
        if (a < 8) return (this.tos.romByte(a) << 8) | this.tos.romByte(a + 1);
      }
      return (this.mem[a] << 8) | this.mem[a + 1];
    }
    if (a >= 0xff8000) return this.io16(a);
    return (this.readHigh8(a) << 8) | this.readHigh8(a + 1);
  }

  write8(a, v) {
    if (a < this.ramLimit) {
      if (a < 0x800) { if (!this.cpu.s) this.cpu.busError(); if (a < 8) return; }
      this.mem[a] = v;
      return;
    }
    this.writeHigh8(a, v);
  }

  write16(a, v) {
    if (a < this.ramLimit) {
      if (a < 0x800) { if (!this.cpu.s) this.cpu.busError(); if (a < 8) return; }
      this.mem[a] = v >> 8;
      this.mem[a + 1] = v & 0xff;
      return;
    }
    if (a >= 0xff8000) { this.ioWrite16(a, v); return; }
    this.writeHigh8(a, v >> 8);
    this.writeHigh8(a + 1, v & 0xff);
  }

  readHigh8(a) {
    if (a < 0x400000) {
      if (a < 0x800) {
        if (!this.cpu.s) this.cpu.busError();
        if (a < 8) return this.tos.romByte(a);
      }
      const p = this.mmuAddr(a);
      return p >= 0 ? this.mem[p] : 0xff;
    }
    const rom = this.tos.romAt(a);
    if (rom >= 0) return rom;
    if (a >= 0xfa0000 && a < 0xfc0000) return 0xff; // the cartridge port, empty
    if (a >= 0xff8000) return this.io8(a);
    this.cpu.busError();
    return 0xff;
  }

  writeHigh8(a, v) {
    if (a < 0x400000) {
      if (a < 0x800) { if (!this.cpu.s) this.cpu.busError(); if (a < 8) return; }
      const p = this.mmuAddr(a);
      if (p >= 0) this.mem[p] = v;
      return;
    }
    if (a >= 0xff8000) { this.ioWrite8(a, v); return; }
    this.cpu.busError();
  }

  // ---------------------------------------------------------------- the memory controller
  // $FF8001: each bank's size as the controller addresses it (bits 3-2 bank 0, 1-0 bank 1: 128K,
  // 512K, 2 MB). When that is the size of the chips there (as TOS leaves it), RAM is read
  // directly (ramLimit); else (during TOS's size test) through mmuAddr, as the controller
  // splits an address into a row and a column for the chips it thinks there are, of which the
  // chips there use only as many bits as they have: so a bank set larger than its chips shows
  // the same bytes at several addresses, which is what TOS's test looks for.
  setMmu(v) {
    this.mmuConfig = v & 0xff;
    const size = (n) => [0x20000, 0x80000, 0x200000, 0x200000][n & 3];
    this.bankCfg = [size(v >> 2), size(v)];
    const [p0, p1] = this.banks;
    const direct = this.bankCfg[0] === p0 && (p1 === 0 || this.bankCfg[1] === p1);
    this.ramLimit = direct ? this.ramSize : 0;
    // (the CPU reads and writes RAM above the first 2K itself)
    this.cpu.ram = this.mem;
    this.cpu.ramLo = 0x800;
    this.cpu.ramHi = this.ramLimit;
  }

  // a CPU address below 4 MB as the memory controller sends it to the chips: the byte in mem,
  // or -1 where no chips answer
  mmuAddr(a) {
    if (this.ramLimit) return a < this.ramSize ? a : -1;
    const [c0, c1] = this.bankCfg;
    let bank = 0, off = a;
    if (off >= c0) { bank = 1; off -= c0; if (off >= c1) return -1; }
    const chips = this.banks[bank];
    if (!chips) return -1;
    const cfg = bank ? c1 : c0;
    if (cfg !== chips) {
      // a word address split into a row and a column of 8, 9 or 10 bits (128K, 512K, 2 MB)
      const bits = (n) => (n === 0x20000 ? 8 : n === 0x80000 ? 9 : 10);
      const cb = bits(cfg), kb = bits(chips);
      const w = off >> 1;
      const col = w & ((1 << cb) - 1), row = (w >> cb) & ((1 << cb) - 1);
      const km = (1 << kb) - 1;
      off = ((((row & km) << kb) | (col & km)) << 1) | (off & 1);
    }
    return (bank ? this.banks[0] : 0) + off;
  }

  // the blitter's and DMA's own reads and writes (no checks, no time)
  dmaRead16(a) {
    a &= 0xfffffe;
    if (a < this.ramSize) return (this.mem[a] << 8) | this.mem[a + 1];
    if (a >= 0xff8000) { try { return this.io16(a); } catch { return 0xffff; } }
    const r = this.tos.romAt(a);
    return r >= 0 ? (r << 8) | this.tos.romAt(a + 1) : 0xffff;
  }

  dmaWrite16(a, v) {
    a &= 0xfffffe;
    if (a < this.ramSize) { this.mem[a] = v >> 8; this.mem[a + 1] = v & 0xff; return; }
    if (a >= 0xff8000) { try { this.ioWrite16(a, v); } catch { } }
  }

  // ---------------------------------------------------------------- the hardware's registers
  // a bus error where nothing answers on this model, as TOS (and EmuTOS) probe for the other
  // Ataris' chips that way: the TT's and Falcon's video ($FF8282, $FF8400), the Falcon's monitor
  // ($FF8006), the TT's second MFP ($FFFA81) and SCSI, the Mega ST's FPU ($FFFA40), the Mega's
  // clock ($FFFC21) on others, the STE's DMA sound and joypads, the blitter, the Mega STE's
  // cache and floppy density
  ioCheck(a) {
    if (!this.cpu.s) this.cpu.busError();
    const p = a & 0xffff00, r = a & 0xff;
    switch (p) {
      case 0xff8000: if (r > 1) this.cpu.busError(); return;
      case 0xff8200: if (r >= 0x80 || (!this.ste && r >= 0x62)) this.cpu.busError(); return;
      case 0xff8600: if (r < 4 || r >= (this.megaste ? 0x10 : 0x0e)) this.cpu.busError(); return;
      case 0xff8900: if (!this.ste || r >= 0x40) this.cpu.busError(); return;
      case 0xff8a00: if (!this.hasBlitter || r >= 0x3e) this.cpu.busError(); return;
      case 0xff9200: if (!this.ste || r >= 0x24) this.cpu.busError(); return;
      case 0xff8c00: if (!this.megaste || r < 0x80 || r >= 0x88) this.cpu.busError(); return;
      case 0xff8e00: if (!this.megaste || (r !== 0x21 && (r < 1 || r >= 0x10))) this.cpu.busError(); return;
      case 0xfffa00: if (r >= 0x40) this.cpu.busError(); return;
      case 0xfffc00: if (r >= 8 && !(this.mega && r >= 0x20 && r < 0x40)) this.cpu.busError(); return;
    }
  }

  io8(a) {
    this.ioCheck(a);
    const now = this.cpu.cycles;
    const p = a & 0xffff00;
    switch (p) {
      case 0xff8000: return a === 0xff8001 ? this.mmuConfig : 0xff;
      case 0xff8200: return this.video.read(a, now);
      case 0xff8600: { const w = this.fdc.read(a & ~1, now); return a & 1 ? w & 0xff : w >> 8; }
      case 0xff8800:
        if (a & 2 || a & 1) return 0xff;
        return this.ymRead();
      case 0xff8900: {
        const r = a & 0xff;
        if (r === 0x22 || r === 0x23 || r === 0x24 || r === 0x25) {
          const w = this.sound.mwRead(r & ~1, now);
          return r & 1 ? w & 0xff : w >> 8;
        }
        return r & 1 ? this.sound.dmaRead(r, now) : 0;
      }
      case 0xff8a00: return this.blitter.read8(a);
      case 0xff8c00: return this.sccRead(a & 0xff);
      case 0xff8e00: return (a & 0xff) === 0x21 ? this.cacheReg | 0xfc : a & 1 ? this.scu[(a & 0xf) >> 1] : 0xff;
      case 0xff9200: { const w = this.padRead(a & ~1); return a & 1 ? w & 0xff : w >> 8; }
      case 0xfffa00:
        if (!(a & 1) || (a & 0xff) >= 0x30) return 0xff;
        return this.mfp.read((a & 0x3f) >> 1, now);
      case 0xfffc00:
        if ((a & 0xff) >= 0x20) return a & 1 ? this.rtc.read((a & 0x1f) >> 1, now) | 0xf0 : 0xff;
        if ((a & 0xff) >= 8) break;
        this.cpu.cycles += 6; // (the ACIAs are 6800-family chips: the CPU waits for the E clock)
        return a & 1 ? 0xff : this.ikbd.read(a, now);
    }
    this.cpu.busError();
    return 0xff;
  }

  io16(a) {
    const p = a & 0xffff00;
    if (p === 0xff8600) { this.ioCheck(a); return this.fdc.read(a, this.cpu.cycles); }
    if (p === 0xff8a00) { this.ioCheck(a); return this.blitter.read16(a); }
    if (p === 0xff9200) { this.ioCheck(a); return this.padRead(a); }
    if (p === 0xff8900 && ((a & 0xff) === 0x22 || (a & 0xff) === 0x24)) { this.ioCheck(a); return this.sound.mwRead(a & 0xff, this.cpu.cycles); }
    return (this.io8(a) << 8) | this.io8(a + 1);
  }

  ioWrite8(a, v) {
    this.ioCheck(a);
    const now = this.cpu.cycles;
    const p = a & 0xffff00;
    switch (p) {
      case 0xff8000: if (a === 0xff8001) this.setMmu(v); return;
      case 0xff8200: this.video.write(a, v, now); return;
      case 0xff8600: this.fdc.writeByte(a, v, now); this.reschedule(this.fdc.next); return;
      case 0xff8800:
        if (a & 1) return;
        if (a & 2) this.sound.writeReg(now, v); else this.sound.selectReg(v);
        return;
      case 0xff8900: {
        const r = a & 0xff;
        if (r >= 0x22 && r <= 0x25) {
          const w = this.sound.mwRead(r & ~1, now);
          this.sound.mwWrite(r & ~1, r & 1 ? (w & 0xff00) | v : (v << 8) | (w & 0xff), now);
          return;
        }
        if (r & 1) this.sound.dmaWrite(r, v, now);
        return;
      }
      case 0xff8a00: this.blitTime(this.blitter.write8(a, v)); return;
      case 0xff8c00: this.sccWrite(a & 0xff, v); return;
      case 0xff8e00: if ((a & 0xff) === 0x21) this.setCache(v); else if (a & 1) this.scu[(a & 0xf) >> 1] = v; return;
      case 0xff9200: if ((a & 0xfe) === 2) this.padSelect = a & 1 ? (this.padSelect & 0xff00) | v : (v << 8) | (this.padSelect & 0xff); return;
      case 0xfffa00:
        if (!(a & 1) || (a & 0xff) >= 0x30) return;
        this.mfp.write((a & 0x3f) >> 1, v, now);
        this.reschedule(this.mfp.next);
        return;
      case 0xfffc00:
        if ((a & 0xff) >= 0x20) { if (a & 1) this.rtc.write((a & 0x1f) >> 1, v, now); return; }
        if ((a & 0xff) >= 8) break;
        this.cpu.cycles += 6;
        if (!(a & 1)) this.ikbd.write(a, v, now);
        this.reschedule(this.ikbd.next);
        return;
    }
    this.cpu.busError();
  }

  ioWrite16(a, v) {
    const p = a & 0xffff00;
    if (p === 0xff8600) { this.ioCheck(a); this.fdc.writeWord(a, v, this.cpu.cycles); this.reschedule(this.fdc.next); return; }
    if (p === 0xff8200 && (a & 0xff) >= 0x40 && (a & 0xff) < 0x60) { this.ioCheck(a); this.video.writeColourWord(a, v, this.cpu.cycles); return; }
    if (p === 0xff8a00) { this.ioCheck(a); this.blitTime(this.blitter.write16(a, v)); return; }
    if (p === 0xff9200) { this.ioCheck(a); if ((a & 0xfe) === 2) this.padSelect = v; return; }
    if (p === 0xff8900 && ((a & 0xff) === 0x22 || (a & 0xff) === 0x24)) { this.ioCheck(a); this.sound.mwWrite(a & 0xff, v, this.cpu.cycles); return; }
    if (p === 0xff8800) { this.ioWrite8(a, v >> 8); return; }
    this.ioWrite8(a, v >> 8);
    this.ioWrite8(a + 1, v & 0xff);
  }

  ymRead() {
    const r = this.sound.select;
    if (r === 14) return this.sound.regs[7] & 0x40 ? this.sound.regs[14] : 0xff;
    if (r === 15) return this.sound.regs[7] & 0x80 ? this.sound.regs[15] : 0xff;
    return this.sound.readReg();
  }

  // a blit's time: the CPU waits for it
  blitTime(cycles) {
    if (cycles) this.cpu.cycles += cycles;
  }

  // the Mega STE's SCC (a Z85C30 for its second serial port and LAN; nothing is plugged in):
  // its registers as a program sets them up, its transmitters always empty. $FF8C81 and
  // $FF8C85 are the two channels' control (a register's number, then the register), $FF8C83
  // and $FF8C87 their data.
  sccRead(r) {
    if (!(r & 1)) return 0xff;
    const ch = (r >> 2) & 1, sc = this.scc[ch];
    if (r & 2) return 0;
    const n = sc.ptr;
    sc.ptr = 0;
    if (n === 0) return 0x2c; // the transmit buffer empty, DCD, CTS
    if (n === 1) return 0x01; // all sent
    return sc.regs[n] || 0;
  }

  sccWrite(r, v) {
    if (!(r & 1) || r & 2) return;
    const sc = this.scc[(r >> 2) & 1];
    if (sc.ptr === 0) { sc.ptr = v & 7; if ((v & 0x38) === 0x08) sc.ptr |= 8; if (sc.ptr) return; }
    sc.regs[sc.ptr] = v;
    sc.ptr = 0;
  }

  // the Mega STE's $FF8E21: bit 0 16 MHz, bit 1 the cache
  setCache(v) {
    this.cacheReg = v & 3;
    // (16 MHz with the cache: about twice as fast; without it, memory still at 8 MHz)
    this.cpu.speed = (v & 1) ? ((v & 2) ? 2 : 1.25) : 1;
    this.cpu.slots = this.cpu.speed === 1;
  }

  // the STE's joypad ports: $FF9200 the fire buttons, $FF9202 the directions and keypad of the
  // rows chosen by the low byte written there (active low)
  padRead(a) {
    const sel = this.padSelect;
    if ((a & 0xff) === 0) {
      let v = 0xffff;
      for (let p = 0; p < 2; p++) {
        const s = this.pads[p];
        for (let row = 0; row < 4; row++) {
          if (sel & (1 << (row + p * 4))) continue;
          if (row === 0 && s & PAD.PAUSE) v &= ~(1 << (p * 2));
          const fire = [PAD.A, PAD.B, PAD.C, PAD.OPTION][row];
          if (s & fire) v &= ~(2 << (p * 2));
        }
      }
      return v;
    }
    let v = 0xffff;
    const keys = [[0, 0, 0, 0], [10, 7, 4, 1], [0, 8, 5, 2], [11, 9, 6, 3]];
    for (let p = 0; p < 2; p++) {
      const s = this.pads[p];
      for (let row = 0; row < 4; row++) {
        if (sel & (1 << (row + p * 4))) continue;
        for (let b = 0; b < 4; b++) {
          const on = row === 0 ? s & [PAD.UP, PAD.DOWN, PAD.LEFT, PAD.RIGHT][b] : s & (PAD.KEY0 << keys[row][b]);
          if (on) v &= ~(1 << (8 + p * 4 + b));
        }
      }
    }
    return v;
  }

  // ---------------------------------------------------------------- interrupts
  updateIpl() {
    this.cpu.ipl = this.mfp.irq ? 6 : this.vblPending ? 4 : this.hblPending ? 2 : 0;
  }

  iack(level) {
    if (level === 6) {
      const v = this.mfp.acknowledge();
      this.updateIpl();
      return v;
    }
    // the autovectors: the GLUE waits for the E clock (every 10 cycles) to answer (unchecked)
    const c = this.cpu.cycles;
    this.cpu.cycles += 4 + ((10 - (Math.floor(c) % 10)) % 10);
    if (level === 4) this.vblPending = false;
    else if (level === 2) this.hblPending = false;
    this.updateIpl();
    return -1;
  }

  hbl() { this.hblPending = true; this.updateIpl(); }
  vbl() { this.vblPending = true; this.updateIpl(); }
  timerBEvent() { this.mfp.event(1); this.reschedule(this.mfp.next); }

  // the STE's DMA sound reached a frame's end: Timer A's input, and a pulse on GPIP 7
  dmaFrameEnd() {
    this.mfp.event(0);
    // (GPIP 7 is the monitor's line XORed with the DMA sound's activity)
    const level = this.monitor === 'mono' ? 0 : 1;
    this.mfp.setInput(7, level ^ 1);
    this.mfp.setInput(7, level);
  }

  reschedule(t) {
    if (t < this.cpu.runUntil) this.cpu.runUntil = Math.max(t, this.cpu.cycles);
  }

  // ---------------------------------------------------------------- memory for tools
  // memory as the CPU sees it in supervisor mode (the registers too, without their side effects
  // where they have them: the ACIA's data, the counters)
  peek(addr) {
    addr &= 0xffffff;
    if (addr < this.ramSize) return addr < 8 ? this.tos.romByte(addr) : this.mem[addr];
    const r = this.tos.romAt(addr);
    if (r >= 0) return r;
    if (addr >= 0xff8000) {
      const s = this.cpu.s, c = this.cpu.cycles;
      this.cpu.s = 1;
      try { return (addr & 0xffff00) === 0xfffc00 && (addr & 0xff) < 0x20 ? 0 : this.io8(addr); } catch { return 0xff; } finally { this.cpu.s = s; this.cpu.cycles = c; }
    }
    return 0xff;
  }
  peekWord(addr) { return (this.peek(addr) << 8) | this.peek(addr + 1); }
  peekLong(addr) { return ((this.peekWord(addr) << 16) | this.peekWord(addr + 2)) >>> 0; }
  poke(addr, v) {
    addr &= 0xffffff;
    if (addr < this.ramSize) { this.mem[addr] = v & 0xff; return; }
    if (addr >= 0xff8000) {
      const s = this.cpu.s;
      this.cpu.s = 1;
      try { this.ioWrite8(addr, v & 0xff); } catch { } finally { this.cpu.s = s; }
    }
  }
  pokeWord(addr, v) {
    addr &= 0xfffffe;
    if (addr < 0xff8000) { this.poke(addr, v >> 8); this.poke(addr + 1, v); return; }
    // the registers by word, as the CPU writes them (a palette register by bytes is another thing)
    const s = this.cpu.s;
    this.cpu.s = 1;
    try { this.ioWrite16(addr, v & 0xffff); } catch { } finally { this.cpu.s = s; }
  }
  pokeLong(addr, v) { this.pokeWord(addr, v >>> 16); this.pokeWord(addr + 2, v & 0xffff); }

  // ---------------------------------------------------------------- running
  // until the next frame starts (the picture complete), or until a debugger sets
  // video.frameCompleted (1: at the end of the line; 2: at once)
  runFrame() {
    const v = this.video;
    v.frameCompleted = 0;
    let lines = 0;
    while (!v.frameCompleted && lines++ < 1000) this.runLine();
    this.sound.update(this.cpu.cycles);
  }

  // until the next line starts (the GLUE decides a line's length part way along it)
  runLine() {
    const v = this.video;
    this.runTo(v.lineStart + 1024, true);
  }

  // runs for n of the CPU's clock cycles
  runCycles(n) {
    this.runTo(this.cpu.cycles + n);
    this.sound.update(this.cpu.cycles);
  }

  // lineEnd: stop when the line changes too
  runTo(end, lineEnd = false) {
    const cpu = this.cpu, v = this.video;
    const line = v.line, frames = v.frames;
    let stuck = 0;
    while (cpu.cycles < end) {
      const stop = Math.min(end, this.video.next, this.mfp.next, this.ikbd.next, this.sound.dmaNext, this.fdc.next);
      if (stop > cpu.cycles) {
        if (cpu.run(stop)) {
          // a trap that keeps skipping its instruction uses no time
          if (++stuck > 1000) { cpu.cycles = end; }
        }
      }
      this.events();
      if (v.frameCompleted === 2) break;
      if (lineEnd && (v.line !== line || v.frames !== frames)) break;
    }
  }

  events() {
    const now = this.cpu.cycles;
    if (now >= this.video.next) this.video.run(now);
    if (now >= this.mfp.next) this.mfp.run(now);
    if (now >= this.ikbd.next) this.ikbd.run(now);
    if (now >= this.sound.dmaNext) this.sound.update(now);
    if (now >= this.fdc.next) this.fdc.run(now);
  }

  // ---------------------------------------------------------------- input
  // a key on the ST's keyboard, by the browser's name for it (KeyboardEvent.code)
  key(code, down) {
    const scan = SCAN[code];
    if (scan !== undefined) this.keyScan(scan, down);
  }

  // a key by its IKBD scan code
  keyScan(scan, down) {
    this.ikbd.now = this.cpu.cycles;
    this.ikbd.key(scan & 0x7f, down);
    this.reschedule(this.ikbd.next);
  }

  // the family's joystick bits: 1 up, 2 down, 4 left, 8 right, 16 fire, on the joystick port
  // (port 1); port 0 is the mouse's
  setJoystick(bits, port = 1) {
    const s = (bits & 1 ? 1 : 0) | (bits & 2 ? 2 : 0) | (bits & 4 ? 4 : 0) | (bits & 8 ? 8 : 0) | (bits & 48 ? 0x80 : 0);
    this.joy[port & 1] = bits;
    this.ikbd.now = this.cpu.cycles;
    this.ikbd.joystick(port & 1, s);
    this.reschedule(this.ikbd.next);
  }

  // an STE Jaguar pad (0 or 1): the PAD bits
  setPad(n, bits) { this.pads[n & 1] = bits; }

  // the mouse at a place on the ST's screen (low resolution pixels), with buttons (1 left, 2
  // right): the IKBD reports the movement from where it was
  setMouse(x, y, buttons = this.mouseButtons || 0) {
    if (!this.mouseAt) this.mouseAt = { x, y };
    const dx = x - this.mouseAt.x, dy = y - this.mouseAt.y;
    this.mouseAt = { x, y };
    this.moveMouse(dx, dy, buttons);
  }

  // the mouse moved by dx, dy (its counts: a pixel each in low resolution)
  moveMouse(dx, dy, buttons = this.mouseButtons || 0) {
    this.mouseButtons = buttons;
    this.ikbd.now = this.cpu.cycles;
    this.ikbd.mouse(dx, dy, buttons);
    this.reschedule(this.ikbd.next);
  }

  // ---------------------------------------------------------------- output
  print(text) {
    this.console += text;
    if (this.console.length > 65536) this.console = this.console.slice(-32768);
    if (this.onConsole) this.onConsole(text);
  }

  exit(code) {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code & 0xffff;
    this.exitTime = this.time;
    if (this.onExit) this.onExit(this.exitCode);
  }

  // stops with a message (an exception TOS would show as bombs, or something STEmu can't do)
  fail(message) {
    this.error = message;
    this.print(`\r\nSTEmu: ${message}\r\n`);
    this.exit(0xffff);
    this.cpu.halted = true;
  }

  // the picture now: { width, height, rgba (Uint8Array, 4 bytes a pixel) }
  screenshot() {
    const v = this.video;
    return { width: v.width, height: v.height, rgba: new Uint8Array(v.fb.buffer.slice(0, v.width * v.height * 4)) };
  }

  // the colour (0xAABBGGRR) of a pixel of the picture's 320 x 200 (low resolution), 640 x 200
  // (medium) or 640 x 400 (high), its border left out
  pixel(x, y) {
    const v = this.video;
    const top = (v.frameHz === 50 ? 63 : 34) - v.fbFirst;
    return v.fb[(y + top) * v.width + (v.mono ? 32 : v.left) + x] >>> 0;
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      model: this.model, memoryKb: this.memoryKb, hasBlitter: this.hasBlitter, hzChoice: this.hzChoice, monitor: this.monitor,
      cpu: this.cpu.saveState(),
      mem: this.mem.slice(),
      video: this.video.saveState(),
      mfp: this.mfp.saveState(),
      ikbd: this.ikbd.saveState(),
      sound: this.sound.saveState(),
      blitter: this.blitter.saveState(),
      tos: this.tos.saveState(),
      fdc: this.fdc.saveState(),
      rtc: this.rtc.saveState(),
      files: [...this.files].map(([k, v]) => [k, v.slice()]),
      disk: this.disk ? { data: this.disk.data.slice(), name: this.disk.name } : null,
      diskB: this.diskIn(1) ? { data: this.diskIn(1).data.slice(), name: this.diskIn(1).name } : null,
      regs: {
        mmuConfig: this.mmuConfig, cacheReg: this.cacheReg, padSelect: this.padSelect, pads: this.pads.slice(), joy: this.joy.slice(),
        vblPending: this.vblPending, hblPending: this.hblPending, exited: this.exited, exitCode: this.exitCode, error: this.error,
        exitCheck: this.exitCheck,
      },
    };
  }

  // a state saved from a machine of the same model and memory
  loadState(s) {
    if (s.model !== this.model || s.memoryKb !== this.memoryKb) throw new Error(`The state is for a ${MODELS[s.model]?.name || s.model} with ${s.memoryKb}K`);
    this.cpu.loadState(s.cpu);
    this.mem.set(s.mem);
    this.video.loadState(s.video);
    this.mfp.loadState(s.mfp);
    this.ikbd.loadState(s.ikbd);
    this.sound.loadState(s.sound);
    this.blitter.loadState(s.blitter);
    this.tos.loadState(s.tos);
    this.files = new Map(s.files.map(([k, v]) => [k, v.slice()]));
    this.disk = s.disk ? readDisk(s.disk.data, s.disk.name) : null;
    this.fdc.drives[1].disk = s.diskB ? readDisk(s.diskB.data, s.diskB.name) : null;
    if (s.fdc) this.fdc.loadState(s.fdc);
    if (s.rtc) this.rtc.loadState(s.rtc);
    Object.assign(this, s.regs);
    this.setMmu(this.mmuConfig);
    this.setCache(this.cacheReg);
    this.updateIpl();
  }
}

export { SCAN, MFP_REG, BusError };
