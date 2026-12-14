// What STEmu gives a program instead of TOS, written for it in 2026. GPL v2 or later, see
// LICENSE.
//
// STEmu's own small ROM (strom.js, from tools/rom/strom.s) is put where TOS's would be, with
// the vectors, the system variables, the MFP, the ACIA, the YM and the screen set up as TOS
// leaves them. GEMDOS (trap #1), the BIOS (trap #13) and the XBIOS (trap #14) are done here,
// called from the ROM's trap handlers; so are the keyboard processor's packets for the ROM's
// ACIA handler (sent on to the routines in the Kbdvbase table, as TOS does), line A's
// initialisation, Dosound, and the bombs TOS would show for a crash.
//
// A program is loaded as TOS's Pexec does: its basepage at the start of the free memory (the
// TPA), the text, data and BSS after it, the relocations done, the command line in the
// basepage, and started in user mode with the basepage's address at 4(sp). When it ends
// (Pterm, Pterm0, Ptermres, or an RTS from its first routine), what it was meant to put back
// is checked against how it found it: the exception vectors, the MFP's registers, the palette,
// the resolution, the screen's address, the sync mode, the keyboard's mode and the STE's video
// and sound registers. The machine's `exitCheck` says what differs.
//
// Files come from the machine's `files` Map (and a disk's files when one is inserted): any
// drive letter is that one drive.

import { ROM, SYM } from './strom.js';
import { keyChar } from './keys.js';
import { Vt52 } from './console.js';

// low memory used by STEmu's TOS (TOS's own variables are at $400-$5FF as TOS has them)
export const LOW = {
  COOKIES: 0x800, KBDVEC: 0x880, KBDVECS: 0x884, IOREC: 0x8b0, KBUF: 0x900, KBUF_SIZE: 256,
  PACKET: 0xa00, JOYPACKET: 0xa10, TC_DIV: 0xa20, ENV: 0xa40, KBSHIFT: 0xaf0, P_RUN: 0xaf4,
  MPB: 0xb00, MD: 0xb10, BPB: 0xb40, LINEA: 0x1400, FONTS: 0x1600, LINEA_FN: 0x1620, KEYTBL: 0x1700,
  DSKBUF: 0x2000, SSP: 0x8000, MEMBOT: 0x8000,
};

const E = { EINVFN: -32, EFILNF: -33, EPTHNF: -34, ENHNDL: -35, EACCDN: -36, EIHNDL: -37, ENSMEM: -39, EIMBA: -40, ENMFIL: -49, ERANGE: -64, EDRVNR: -2, ESECNF: -8 };

// TOS's default low-resolution palette
const TOS_PALETTE = [0x777, 0x700, 0x070, 0x770, 0x007, 0x707, 0x077, 0x555, 0x333, 0x733, 0x373, 0x773, 0x337, 0x737, 0x377, 0x000];

const BOMBS = { 2: 'bus error', 3: 'address error', 4: 'illegal instruction', 5: 'division by zero', 6: 'CHK', 7: 'TRAPV', 8: 'privilege violation', 9: 'trace', 10: 'line A', 11: 'line F' };

export class NoTos {
  constructor(m) {
    this.m = m;
    this.vt = new Vt52(m); // what is printed, on the screen
    this.rom = new Uint8Array(0);
    this.romBase = 0xfc0000;
    this.romSize = 0x30000;
    this.state();
  }

  // the JavaScript side's state, as at switching on
  state() {
    this.handles = new Map(); // GEMDOS handle (6 up) to { name, data, pos, size, write }
    this.dta = 0;
    this.searches = new Map(); // a DTA's address to the names Fsnext still has to give
    this.path = '';
    this.drive = 2;
    this.blocks = []; // Malloc's blocks in the TPA: { start, size }
    this.program = null; // the program running: { basepage, text, data, bss, end, name }
    this.snapshot = null;
    this.seed = 0;
    this.timeOffset = 0; // seconds Tsettime / Settime moved the clock
    this.kbshift = 0;
    this.packet = []; // the IKBD packet coming in
    this.packetLen = 0;
    this.keyMode = null; // what keywait is waiting for: 'cconin', 'raw', 'bconin', 'line'
    this.line = null;
    this.dosound = { ptr: 0, wait: 0, temp: 0 };
    this.autoQueue = [];
    this.tosRom = false;
  }

  // ---------------------------------------------------------------- the ROM
  romAt(a) {
    const o = a - this.romBase;
    if (o < 0 || o >= this.romSize) return -1;
    return o < this.rom.length ? this.rom[o] : 0xff;
  }

  romByte(a) { return a < this.rom.length ? this.rom[a] : 0xff; }

  get version() { return this.m.megaste ? 0x0206 : this.m.ste ? 0x0162 : 0x0104; }

  sym(name) { return this.romBase + SYM[name]; }

  // the user's TOS (stage 2: it boots, but disks need the WD1772, which isn't there yet)
  installTos(image) {
    this.state();
    this.tosRom = true;
    this.rom = image.slice();
    // 192K (TOS 1.00-1.04, EmuTOS's 192K) at $FC0000; 256K (TOS 1.06, 1.62, 2.06, EmuTOS's
    // 256K) and the larger EmuTOS images (512K, 1024K: emulators map them whole) at $E00000
    if (image.length > 0x30000) { this.romBase = 0xe00000; this.romSize = Math.max(0x40000, image.length); } else { this.romBase = 0xfc0000; this.romSize = 0x30000; }
    this.m.cpu.native = null;
    this.m.cpu.reset(true);
  }

  install() {
    this.state();
    this.vt.reset();
    const m = this.m, mem = m.mem, cpu = m.cpu;
    m.cpu.native = (op) => this.native(op);
    this.romBase = m.ste ? 0xe00000 : 0xfc0000;
    this.romSize = m.ste ? 0x40000 : 0x30000;
    // the ROM, its header filled in
    const rom = new Uint8Array(ROM.length);
    rom.set(ROM);
    const put = (a, o, v, n) => { for (let i = n - 1; i >= 0; i--) { a[o + i] = v & 0xff; v = Math.floor(v / 256); } };
    const base = this.romBase;
    put(rom, 2, this.version, 2);
    put(rom, 4, base + SYM.reset_entry, 4);
    put(rom, 8, base, 4);
    put(rom, 12, LOW.MEMBOT, 4);
    put(rom, 28, m.hzChoice === 50 ? 1 : 0, 2);
    put(rom, 32, LOW.MPB, 4);
    put(rom, 36, LOW.KBSHIFT, 4);
    put(rom, 40, LOW.P_RUN, 4);
    this.rom = rom;
    const L = (a, v) => put(mem, a, v >>> 0, 4);
    const W = (a, v) => put(mem, a, v & 0xffff, 2);
    // the vectors
    for (let v = 2; v < 256; v++) L(v * 4, this.sym('rte_stub'));
    for (let v = 2; v <= 11; v++) L(v * 4, this.sym('bombs') + (v - 2) * 2);
    for (let v = 32; v < 48; v++) L(v * 4, this.sym('bomb_other'));
    L(0x28, this.sym('linea'));
    L(0x68, this.sym('hbl'));
    L(0x70, this.sym('vbl'));
    L(0x80 + 1 * 4, this.sym('trap1'));
    L(0x80 + 2 * 4, this.sym('trap2'));
    L(0x80 + 13 * 4, this.sym('trap13'));
    L(0x80 + 14 * 4, this.sym('trap14'));
    L(0x114, this.sym('timerc'));
    L(0x118, this.sym('acia'));
    // the system variables
    const screen = m.ramSize - 0x8000;
    const rts = this.sym('rts_stub');
    for (const a of [0x400, 0x404, 0x408, 0x46a, 0x46e, 0x472, 0x476, 0x47a, 0x47e, 0x506, 0x50a, 0x50e, 0x512, 0x516]) L(a, rts);
    L(0x420, 0x752019f3); L(0x43a, 0x237698aa); L(0x51a, 0x5555aaaa);
    mem[0x424] = m.mmuConfig;
    L(0x42e, m.ramSize); // phystop
    L(0x432, LOW.MEMBOT); // _membot
    L(0x436, screen); // _memtop
    W(0x440, 3); W(0x442, 20); W(0x444, 1); W(0x446, 0);
    W(0x448, m.hzChoice === 50 ? 1 : 0); // palmode
    W(0x44a, 0); W(0x44c, 0);
    L(0x44e, screen); // _v_bas_ad
    W(0x452, 1); // vblsem
    W(0x454, 8); L(0x456, 0x4ce); // the VBL queue: 8 slots at _vbl_list
    mem[0x484] = 7; // conterm
    W(0x4a6, 2); // _nflops
    L(0x4c2, 0x7); // _drvbits: A, B, C
    L(0x4c6, LOW.DSKBUF);
    L(0x4f2, base); // _sysbase
    L(0x4fa, LOW.MEMBOT); L(0x4fe, this.sym('idle'));
    W(0x59e, 0); // _longframe
    L(0x5a0, LOW.COOKIES); // _p_cookies
    L(0x5a4, 0); // ramtop: no TT RAM
    // the cookie jar
    const cookies = [
      ['_CPU', 0], ['_VDO', m.ste ? 0x10000 : 0], ['_MCH', m.megaste ? 0x10010 : m.ste ? 0x10000 : m.mega ? 0x0 : 0],
      ['_SND', m.ste ? 3 : 1], ['_FDC', m.megaste ? 0x01415443 : 0], ['STEm', 0x0100],
    ];
    let c = LOW.COOKIES;
    for (const [name, val] of cookies) {
      for (let i = 0; i < 4; i++) mem[c + i] = name.charCodeAt(i);
      L(c + 4, val);
      c += 8;
    }
    L(c, 0); L(c + 4, 16); // the end, and the jar's size
    // the keyboard's vectors and buffer
    L(LOW.KBDVEC, rts);
    for (let i = 0; i < 9; i++) L(LOW.KBDVECS + i * 4, rts);
    L(LOW.KBDVECS + 32, this.sym('acia')); // ikbdsys
    L(LOW.IOREC, LOW.KBUF); W(LOW.IOREC + 4, LOW.KBUF_SIZE); W(LOW.IOREC + 6, 0); W(LOW.IOREC + 8, 0);
    W(LOW.IOREC + 10, LOW.KBUF_SIZE / 4); W(LOW.IOREC + 12, LOW.KBUF_SIZE * 3 / 4);
    mem[LOW.JOYPACKET] = 0xfe;
    W(LOW.TC_DIV, 3);
    mem.set([0x50, 0x41, 0x54, 0x48, 0x3d, 0, 0x43, 0x3a, 0x5c, 0, 0, 0], LOW.ENV); // PATH= C:\
    this.lineA();
    this.keyTables();
    // the memory: one free block from _membot to _memtop
    L(LOW.MPB, LOW.MD); L(LOW.MPB + 4, 0); L(LOW.MPB + 8, LOW.MD);
    L(LOW.MD, 0); L(LOW.MD + 4, LOW.MEMBOT); L(LOW.MD + 8, screen - LOW.MEMBOT); L(LOW.MD + 12, 0);
    // the chips as TOS leaves them
    const mfp = m.mfp, t = cpu.cycles;
    mfp.write(1, 0x04, t); // AER
    mfp.write(11, 0x48, t); // VR: vectors from $100, software end of interrupt
    mfp.write(17, 192, t); // Timer C: 200 Hz
    mfp.write(18, 2, t); // Timer D: the RS-232's 9600 baud
    mfp.write(14, 0x51, t);
    mfp.write(3, 0x1e, t); mfp.write(9, 0x1e, t); // IERA, IMRA: the RS-232's
    mfp.write(4, 0x64, t); mfp.write(10, 0x64, t); // IERB, IMRB: the ACIAs, Timer C, CTS
    m.ikbd.write(0xfffc00, 0x96, t); // the ACIA: 8 bits, receive interrupt on
    m.sound.selectReg(7); m.sound.writeReg(t, 0xff);
    m.sound.selectReg(14); m.sound.writeReg(t, 0x07);
    m.sound.selectReg(0);
    const v = m.video;
    v.base = screen;
    v.vcount = screen;
    v.res = m.monitor === 'mono' ? 2 : 0;
    W(0x44a, v.res); W(0x44c, v.res); // (defshiftmd, sshiftmd)
    this.lineA();
    TOS_PALETTE.forEach((c2, i) => v.setColour(i, c2));
    // the CPU waiting in the ROM, as TOS's desktop would be
    cpu.setSuper(1);
    cpu.a[7] = LOW.SSP;
    cpu.usp = LOW.SSP - 0x1000;
    cpu.sr = 0x2300;
    cpu.pc = this.sym('idle');
  }

  // the line-A variables (the few programs read: planes, line width, resolution, font size)
  lineA() {
    const mem = this.m.mem;
    const W = (a, v) => { mem[a] = (v >> 8) & 0xff; mem[a + 1] = v & 0xff; };
    const L = (a, v) => { W(a, v >>> 16); W(a + 2, v & 0xffff); };
    const res = this.m.video.res;
    const b = LOW.LINEA;
    W(b + 0, [4, 2, 1][res] || 4); // v_planes
    W(b + 2, res === 2 ? 80 : 160); // v_lin_wr
    W(b - 12, res === 0 ? 320 : 640); // v_rez_hz
    W(b - 4, res === 2 ? 400 : 200); // v_rez_vt
    W(b - 2, res === 2 ? 80 : 160); // bytes_lin
    W(b - 46, 8); W(b - 44, res === 0 ? 39 : 79); W(b - 42, 24); // v_cel_ht, v_cel_mx, v_cel_my
    W(b - 0x256, 1); // m_hid_ct: the mouse hidden
    for (let i = 0; i < 3; i++) L(LOW.FONTS + i * 4, 0);
    for (let i = 0; i < 16; i++) L(LOW.LINEA_FN + i * 4, this.sym('rts_stub'));
  }

  // Keytbl's three tables (unshifted, shifted, caps lock), from keys.js
  keyTables() {
    const mem = this.m.mem, b = LOW.KEYTBL;
    for (let s = 0; s < 128; s++) {
      mem[b + 12 + s] = keyChar(s, 0);
      mem[b + 12 + 128 + s] = keyChar(s, 1);
      mem[b + 12 + 256 + s] = keyChar(s, 16);
    }
    const L = (a, v) => { mem[a] = v >>> 24; mem[a + 1] = (v >> 16) & 0xff; mem[a + 2] = (v >> 8) & 0xff; mem[a + 3] = v & 0xff; };
    L(b, b + 12); L(b + 4, b + 12 + 128); L(b + 8, b + 12 + 256);
  }

  // ---------------------------------------------------------------- memory helpers (no checks, no time)
  rb(a) { a &= 0xffffff; return a < this.m.ramSize ? this.m.mem[a] : this.m.peek(a); }
  rw(a) { return (this.rb(a) << 8) | this.rb(a + 1); }
  rl(a) { return ((this.rw(a) << 16) | this.rw(a + 2)) >>> 0; }
  wb(a, v) { a &= 0xffffff; if (a < this.m.ramSize) this.m.mem[a] = v & 0xff; else this.m.poke(a, v); }
  ww(a, v) { this.wb(a, v >> 8); this.wb(a + 1, v); }
  wl(a, v) { this.ww(a, v >>> 16); this.ww(a + 2, v & 0xffff); }
  str(a, max = 4096) { let s = ''; for (let i = 0; i < max; i++) { const c = this.rb(a + i); if (!c) break; s += String.fromCharCode(c); } return s; }
  wstr(a, s) { for (let i = 0; i < s.length; i++) this.wb(a + i, s.charCodeAt(i)); this.wb(a + s.length, 0); }

  // ---------------------------------------------------------------- programs
  loadPrg(bytes, { args = '', name = 'PROGRAM.PRG' } = {}) {
    const m = this.m, mem = m.mem, cpu = m.cpu;
    const be = (o) => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
    if (bytes.length < 28 || bytes[0] !== 0x60 || bytes[1] !== 0x1a) throw new Error(`${name} is not a GEMDOS program (no $601A at its start)`);
    const tlen = be(2), dlen = be(6), blen = be(10), slen = be(14), flags = be(22);
    const abs = (bytes[26] << 8) | bytes[27];
    const memtop = this.rl(0x436);
    const bp = LOW.MEMBOT;
    const text = bp + 256;
    if (text + tlen + dlen + blen + 1024 > memtop) throw new Error(`${name} is too big for the memory (${tlen + dlen + blen} bytes)`);
    mem.fill(0, bp, memtop);
    mem.set(bytes.subarray(28, 28 + tlen + dlen), text);
    // the relocations
    if (!abs) {
      let p = 28 + tlen + dlen + slen;
      let off = be(p);
      p += 4;
      if (off) {
        let a = text + off;
        const fix = () => { const v = this.rl(a); this.wl(a, (v + text) >>> 0); };
        fix();
        while (p < bytes.length) {
          const b = bytes[p++];
          if (!b) break;
          if (b === 1) { a += 254; continue; }
          a += b;
          fix();
        }
      }
    }
    const data = text + tlen, bss = data + dlen, end = bss + blen;
    // the basepage
    const L = (o, v) => this.wl(bp + o, v);
    L(0, bp); L(4, memtop); L(8, text); L(12, tlen); L(16, data); L(20, dlen); L(24, bss); L(28, blen);
    L(32, bp + 128); L(36, 0); L(44, LOW.ENV);
    const cmd = args.slice(0, 124);
    mem[bp + 128] = cmd.length;
    for (let i = 0; i < cmd.length; i++) mem[bp + 129 + i] = cmd.charCodeAt(i) & 0xff;
    mem[bp + 129 + cmd.length] = 0;
    this.wl(LOW.P_RUN, bp);
    this.dta = bp + 128;
    this.blocks = [{ start: bp, size: memtop - bp }];
    this.program = { name, basepage: bp, text, data, bss, end, flags, top: memtop };
    m.program = this.program;
    // started as TOS starts it: user mode, the basepage at 4(sp)
    cpu.d.fill(0); cpu.a.fill(0);
    cpu.setSuper(1);
    cpu.a[7] = LOW.SSP;
    const usp = memtop - 8;
    this.wl(usp, this.sym('prog_rts'));
    this.wl(usp + 4, bp);
    cpu.stopped = false;
    cpu.halted = false;
    cpu.sr = 0x0300;
    cpu.a[7] = usp;
    cpu.pc = text;
    m.exited = false;
    m.exitCheck = null;
    this.snapshot = this.takeSnapshot();
    // the cursor as the desktop leaves it: on for a .TOS or .TTP program, off for a .PRG
    this.vt.drawn = null;
    this.vt.count = 0;
    this.vt.cursor = /\.(tos|ttp)$/i.test(name);
    this.vt.showCursor();
    return this.program;
  }

  // what a program should put back when it ends
  takeSnapshot() {
    const m = this.m, v = m.video, f = m.mfp, s = m.sound;
    const vectors = [];
    for (let a = 8; a < 0x400; a += 4) vectors.push(this.rl(a));
    return {
      vectors,
      mfp: { AER: f.aer, DDR: f.ddr, IERA: f.ier >> 8, IERB: f.ier & 0xff, IMRA: f.imr >> 8, IMRB: f.imr & 0xff, VR: f.vr, TACR: f.timers[0].control, TBCR: f.timers[1].control, TCDCR: (f.timers[2].control << 4) | f.timers[3].control, TCDR: f.timers[2].data, TDDR: f.timers[3].data },
      palette: Array.from(v.pal),
      resolution: v.res, screen: v.base, sync: v.sync,
      keyboard: { mouse: m.ikbd.mouseMode, joystick: m.ikbd.joyOn ? m.ikbd.joyMode : 'off' },
      ste: m.ste ? { lineOffset: v.lineOffset, hscroll: v.hscroll, dmaSound: s.dmaCtrl & 1 } : null,
      ymPortA: s.regs[14] & 0x07,
    };
  }

  // the exit check: how the machine is now against the snapshot
  checkExit() {
    const was = this.snapshot;
    if (!was) return { ok: true, differences: [] };
    const now = this.takeSnapshot();
    const d = [];
    const h = (v, n = 8) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
    was.vectors.forEach((v, i) => { if (now.vectors[i] !== v) d.push(`vector ${h(8 + i * 4, 3)}: ${h(v)} was ${h(now.vectors[i])}`.replace(' was ', ' now ')); });
    for (const k of Object.keys(was.mfp)) if (was.mfp[k] !== now.mfp[k]) d.push(`MFP ${k}: ${h(was.mfp[k], 2)} now ${h(now.mfp[k], 2)}`);
    was.palette.forEach((c, i) => { if (now.palette[i] !== c) d.push(`colour ${i}: ${h(c, 3)} now ${h(now.palette[i], 3)}`); });
    if (was.resolution !== now.resolution) d.push(`resolution: ${was.resolution} now ${now.resolution}`);
    if (was.screen !== now.screen) d.push(`screen: ${h(was.screen, 6)} now ${h(now.screen, 6)}`);
    if ((was.sync & 2) !== (now.sync & 2)) d.push(`sync: ${was.sync & 2 ? 50 : 60} Hz now ${now.sync & 2 ? 50 : 60} Hz`);
    if (was.keyboard.mouse !== now.keyboard.mouse) d.push(`IKBD mouse: ${was.keyboard.mouse} now ${now.keyboard.mouse}`);
    if (was.keyboard.joystick !== now.keyboard.joystick) d.push(`IKBD joysticks: ${was.keyboard.joystick} now ${now.keyboard.joystick}`);
    if (was.ste) for (const k of Object.keys(was.ste)) if (was.ste[k] !== now.ste[k]) d.push(`STE ${k}: ${was.ste[k]} now ${now.ste[k]}`);
    if (was.ymPortA !== now.ymPortA) d.push(`YM port A: ${h(was.ymPortA, 2)} now ${h(now.ymPortA, 2)}`);
    return { ok: d.length === 0, differences: d };
  }

  // the program has ended: checked, and the CPU back in the ROM
  terminate(code) {
    const m = this.m, cpu = m.cpu;
    for (const [, f] of this.handles) this.commit(f);
    this.handles.clear();
    m.exitCheck = this.checkExit();
    if (this.autoQueue.length) {
      const next = this.autoQueue.shift();
      this.loadPrg(m.files.get(next), { name: next.split('\\').pop() });
      return 'jump';
    }
    this.program = null;
    cpu.setSuper(1);
    cpu.a[7] = LOW.SSP;
    cpu.sr = 0x2300;
    cpu.jump(this.sym('idle'));
    m.exit(code);
    return 'jump';
  }

  // ---------------------------------------------------------------- disks
  bootDisk() {
    const m = this.m, cpu = m.cpu, disk = m.disk;
    this.autoQueue = [...m.files.keys()].filter((k) => /^AUTO\\[^\\]+\.PRG$/.test(k));
    if (disk && disk.bootable) {
      m.mem.set(disk.data.subarray(0, 512), LOW.DSKBUF);
      this.snapshot = this.takeSnapshot();
      cpu.setSuper(1);
      cpu.a[7] = LOW.SSP;
      cpu.sr = 0x2300;
      cpu.pc = this.sym('boot');
      cpu.stopped = false;
      m.exited = false;
      return true;
    }
    return this.runAuto();
  }

  runAuto() {
    if (!this.autoQueue.length) return false;
    const first = this.autoQueue.shift();
    this.loadPrg(this.m.files.get(first), { name: first.split('\\').pop() });
    return true;
  }

  // ---------------------------------------------------------------- the ROM's calls
  native(op) {
    const n = op & 0xff;
    switch (n) {
      case 0x01: return this.trap('gemdos');
      case 0x0d: return this.trap('bios');
      case 0x0e: return this.trap('xbios');
      case 0x20: return this.aciaPacket();
      case 0x21: return this.keyWait();
      case 0x23: this.dosoundTick(); return 'next';
      case 0x24: this.vt.tick(); return 'next';
      case 0x25: {
        // the boot sector is done: the AUTO folder's programs, or the ROM's wait
        const m = this.m;
        m.exitCheck = this.checkExit();
        if (this.runAuto()) return 'jump';
        m.cpu.jump(this.sym('idle'));
        m.exit(0);
        return 'jump';
      }
      case 0x30: return this.lineACall();
    }
    if (n >= 0x80 && n < 0x90) return this.bomb(n - 0x80);
    return false;
  }

  // a TOS crash's bombs: the machine stops with the reason
  bomb(vector) {
    const cpu = this.m.cpu, sp = cpu.a[7] >>> 0;
    const group0 = vector === 2 || vector === 3;
    const pc = this.rl(sp + (group0 ? 10 : 2));
    const what = BOMBS[vector] || (vector === 0 ? 'an exception with no handler' : `exception ${vector}`);
    const extra = group0 ? ` (address $${this.rl(sp + 2).toString(16).toUpperCase()})` : '';
    this.m.fail(`${what} at $${pc.toString(16).toUpperCase().padStart(6, '0')}${extra}`);
    return 'jump';
  }

  // the arguments of a trap: on the stack the caller used
  trap(kind) {
    const cpu = this.m.cpu;
    const ssp = cpu.a[7] >>> 0;
    const sr = this.rw(ssp);
    const args = sr & 0x2000 ? ssp + 6 : cpu.getUsp();
    const fn = this.rw(args);
    const w = (o) => (this.rw(args + o) << 16) >> 16;
    const l = (o) => this.rl(args + o);
    let r;
    if (kind === 'gemdos') r = this.gemdos(fn, w, l, args, ssp, sr);
    else if (kind === 'bios') r = this.bios(fn, w, l);
    else r = this.xbios(fn, w, l, args, ssp);
    if (r === 'jump' || r === 'keep') return r === 'jump' ? 'jump' : 'next';
    if (r !== undefined) cpu.d[0] = r;
    return 'next';
  }

  // text printed: to the machine's console (machine.console, onConsole) and on the screen;
  // raw: control codes drawn as characters (Bconout to device 5)
  out(text, raw = false) {
    this.m.print(text);
    this.vt.write(text, raw);
  }

  // ---------------------------------------------------------------- GEMDOS
  gemdos(fn, w, l, args, ssp, sr) {
    const m = this.m, cpu = m.cpu;
    switch (fn) {
      case 0x00: return this.terminate(0);
      case 0x4c: return this.terminate(w(2) & 0xffff);
      case 0x31: return this.terminate(w(6) & 0xffff);
      case 0x01: return this.waitKey('cconin');
      case 0x07: case 0x08: return this.waitKey('raw');
      case 0x02: this.out(String.fromCharCode(w(2) & 0xff)); return 0;
      case 0x03: return 0;
      case 0x04: case 0x05: return 0;
      case 0x06: {
        const c = w(2) & 0xff;
        if (c === 0xff) return this.popKey() ?? 0;
        this.out(String.fromCharCode(c));
        return 0;
      }
      case 0x09: this.out(this.str(l(2))); return 0;
      case 0x0a: this.line = { buf: l(2), text: '' }; return this.waitKey('line');
      case 0x0b: return this.keyAvailable() ? -1 : 0;
      case 0x0e: this.drive = w(2) & 15; return this.rl(0x4c2);
      case 0x10: case 0x11: case 0x13: return -1;
      case 0x12: return 0;
      case 0x19: return this.drive;
      case 0x1a: this.dta = l(2); return 0;
      case 0x20: return this.superCall(l(2), ssp, sr);
      case 0x2a: return this.dosDate();
      case 0x2b: case 0x2d: return 0;
      case 0x2c: return this.dosTime();
      case 0x2f: return this.dta;
      case 0x30: return 0x1900;
      case 0x36: {
        // Dfree: about 700K, 1K clusters
        const b = l(2);
        this.wl(b, 700); this.wl(b + 4, 711); this.wl(b + 8, 512); this.wl(b + 12, 2);
        return 0;
      }
      case 0x39: case 0x3a: return 0;
      case 0x3b: this.path = this.fileName(this.str(l(2))).replace(/\\$/, ''); return 0;
      case 0x47: this.wstr(l(2), this.path ? '\\' + this.path : ''); return 0;
      case 0x3c: return this.fcreate(this.str(l(2)));
      case 0x3d: return this.fopen(this.str(l(2)), w(6));
      case 0x3e: return this.fclose(w(2));
      case 0x3f: return this.fread(w(2), l(4), l(8));
      case 0x40: return this.fwrite(w(2), l(4), l(8));
      case 0x41: {
        const name = this.fileName(this.str(l(2)));
        if (!m.files.delete(name)) return E.EFILNF;
        if (m.onFileWrite) m.onFileWrite(name);
        return 0;
      }
      case 0x42: return this.fseek(l(2) | 0, w(6), w(8));
      case 0x43: return m.files.has(this.fileName(this.str(l(2)))) ? 0 : E.EFILNF;
      case 0x45: return w(2);
      case 0x46: return 0;
      case 0x48: return this.malloc(l(2) | 0);
      case 0x49: return this.mfree(l(2));
      case 0x4a: return this.mshrink(l(4), l(8));
      case 0x4b: return E.EFILNF; // Pexec: one program at a time (stage 2)
      case 0x4e: return this.fsfirst(this.str(l(2)), w(6));
      case 0x4f: return this.fsnext();
      case 0x56: {
        const from = this.fileName(this.str(l(4))), to = this.fileName(this.str(l(8)));
        const f = m.files.get(from);
        if (!f) return E.EFILNF;
        m.files.delete(from); m.files.set(to, f);
        if (m.onFileWrite) { m.onFileWrite(from); m.onFileWrite(to); }
        return 0;
      }
      case 0x57: return 0;
    }
    void cpu;
    return E.EINVFN;
  }

  // Super: into supervisor mode on the caller's stack (or one given), or back to user mode
  superCall(arg, ssp, sr) {
    const cpu = this.m.cpu;
    const pc = this.rl(ssp + 2);
    if (arg === 1) return sr & 0x2000 ? -1 : 0;
    if (!(sr & 0x2000)) {
      // user to supervisor: the frame moved to the new supervisor stack, rte returns there
      const old = ssp + 6;
      const to = (arg || cpu.getUsp()) >>> 0;
      cpu.a[7] = to - 6;
      this.ww(to - 6, sr | 0x2000);
      this.wl(to - 4, pc);
      cpu.d[0] = old;
      return 'keep';
    }
    // supervisor to user: the caller's stack becomes the user stack, arg the supervisor's
    cpu.usp = ssp + 6;
    cpu.a[7] = arg - 6;
    this.ww(arg - 6, sr & ~0x2000);
    this.wl(arg - 4, pc);
    cpu.d[0] = 0;
    return 'keep';
  }

  // ---------------------------------------------------------------- files
  fileName(name) {
    let n = name.replace(/\//g, '\\').toUpperCase();
    n = n.replace(/^[A-Z]:/, '');
    if (n.startsWith('\\')) n = n.slice(1);
    else if (this.path) n = this.path + '\\' + n;
    const parts = [];
    for (const p of n.split('\\')) {
      if (p === '..') parts.pop();
      else if (p && p !== '.') parts.push(p);
    }
    return parts.join('\\');
  }

  newHandle(f) {
    let h = 6;
    while (this.handles.has(h)) h++;
    if (h > 80) return E.ENHNDL;
    this.handles.set(h, f);
    return h;
  }

  fopen(name, mode) {
    const n = this.fileName(name);
    const d = this.m.files.get(n);
    if (!d) return E.EFILNF;
    return this.newHandle({ name: n, data: d.slice(), size: d.length, pos: 0, write: (mode & 3) !== 0, dirty: false });
  }

  fcreate(name) {
    const n = this.fileName(name);
    this.m.files.set(n, new Uint8Array(0));
    if (this.m.onFileWrite) this.m.onFileWrite(n);
    return this.newHandle({ name: n, data: new Uint8Array(1024), size: 0, pos: 0, write: true, dirty: true });
  }

  commit(f) {
    if (!f.dirty) return;
    this.m.files.set(f.name, f.data.slice(0, f.size));
    f.dirty = false;
    if (this.m.onFileWrite) this.m.onFileWrite(f.name);
  }

  fclose(h) {
    const f = this.handles.get(h);
    if (!f) return h >= 0 && h < 6 ? 0 : E.EIHNDL;
    this.commit(f);
    this.handles.delete(h);
    return 0;
  }

  fread(h, count, buf) {
    const f = this.handles.get(h);
    if (!f) return h >= 0 && h < 6 ? 0 : E.EIHNDL;
    const n = Math.max(0, Math.min(count, f.size - f.pos));
    for (let i = 0; i < n; i++) this.wb(buf + i, f.data[f.pos + i]);
    f.pos += n;
    return n;
  }

  fwrite(h, count, buf) {
    if (h === 1 || h === 2 || (h < 6 && !this.handles.has(h))) {
      let s = '';
      for (let i = 0; i < count; i++) s += String.fromCharCode(this.rb(buf + i));
      this.out(s);
      return count;
    }
    const f = this.handles.get(h);
    if (!f) return E.EIHNDL;
    if (!f.write) return E.EACCDN;
    if (f.pos + count > f.data.length) {
      const bigger = new Uint8Array(Math.max(f.data.length * 2, f.pos + count));
      bigger.set(f.data.subarray(0, f.size));
      f.data = bigger;
    }
    for (let i = 0; i < count; i++) f.data[f.pos + i] = this.rb(buf + i);
    f.pos += count;
    f.size = Math.max(f.size, f.pos);
    f.dirty = true;
    return count;
  }

  fseek(off, h, mode) {
    const f = this.handles.get(h);
    if (!f) return E.EIHNDL;
    const to = mode === 0 ? off : mode === 1 ? f.pos + off : f.size + off;
    if (to < 0 || to > f.size) return E.ERANGE;
    f.pos = to;
    return to;
  }

  fsfirst(spec, attr) {
    const full = this.fileName(spec);
    const i = full.lastIndexOf('\\');
    const dir = i >= 0 ? full.slice(0, i) : '';
    const pat = i >= 0 ? full.slice(i + 1) : full;
    const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    // (*.* also matches names with no dot)
    const re2 = pat === '*.*' ? /.*/ : re;
    const names = new Set();
    const dirs = new Set();
    for (const k of this.m.files.keys()) {
      const j = k.lastIndexOf('\\');
      const kd = j >= 0 ? k.slice(0, j) : '';
      const kn = j >= 0 ? k.slice(j + 1) : k;
      if (kd === dir && re2.test(kn)) names.add(kn);
      // the folders below
      if (attr & 0x10 && (dir === '' ? true : k.startsWith(dir + '\\'))) {
        const rest = dir === '' ? k : k.slice(dir.length + 1);
        const sub = rest.split('\\');
        if (sub.length > 1 && re2.test(sub[0])) dirs.add(sub[0]);
      }
    }
    const list = [...[...dirs].map((n) => ({ n, dir: true })), ...[...names].map((n) => ({ n, dir: false }))];
    this.searches.set(this.dta, { dir, list });
    return list.length ? this.fsnext() : E.EFILNF;
  }

  fsnext() {
    const s = this.searches.get(this.dta);
    if (!s || !s.list.length) return E.ENMFIL;
    const { n, dir } = s.list.shift();
    const d = this.dta;
    const data = dir ? null : this.m.files.get(s.dir ? s.dir + '\\' + n : n);
    this.wb(d + 21, dir ? 0x10 : 0);
    this.ww(d + 22, this.dosTime() & 0xffff);
    this.ww(d + 24, this.dosDate());
    this.wl(d + 26, data ? data.length : 0);
    this.wstr(d + 30, n.slice(0, 13));
    return 0;
  }

  // ---------------------------------------------------------------- memory
  malloc(size) {
    const top = this.rl(0x436);
    const free = [];
    let at = LOW.MEMBOT;
    const used = this.blocks.slice().sort((a, b) => a.start - b.start);
    for (const b of used) { if (b.start > at) free.push({ start: at, size: b.start - at }); at = Math.max(at, b.start + b.size); }
    if (top > at) free.push({ start: at, size: top - at });
    if (size === -1) return free.reduce((m, f) => Math.max(m, f.size), 0);
    size = (size + 1) & ~1;
    const f = free.find((x) => x.size >= size);
    if (!f || size <= 0) return 0;
    this.blocks.push({ start: f.start, size });
    return f.start;
  }

  mfree(addr) {
    const i = this.blocks.findIndex((b) => b.start === addr);
    if (i < 0) return E.EIMBA;
    this.blocks.splice(i, 1);
    return 0;
  }

  mshrink(addr, size) {
    const b = this.blocks.find((x) => x.start === addr);
    if (!b) return E.EIMBA;
    if (size > b.size) return -67; // EGSBF
    b.size = (size + 1) & ~1;
    return 0;
  }

  // ---------------------------------------------------------------- time
  now() {
    const m = this.m;
    return new Date(m.startTime.getTime() + (m.time + this.timeOffset) * 1000);
  }

  dosTime() {
    const d = this.now();
    return ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
  }

  dosDate() {
    const d = this.now();
    return ((Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
  }

  // ---------------------------------------------------------------- the keyboard
  kbBuf() {
    const io = LOW.IOREC;
    return { head: this.rw(io + 6), tail: this.rw(io + 8), size: this.rw(io + 4), buf: this.rl(io) };
  }

  keyAvailable() { const k = this.kbBuf(); return k.head !== k.tail; }

  pushKey(v) {
    const io = LOW.IOREC, k = this.kbBuf();
    const tail = (k.tail + 4) % k.size;
    if (tail === k.head) return;
    this.wl(k.buf + tail, v);
    this.ww(io + 8, tail);
  }

  popKey() {
    const io = LOW.IOREC, k = this.kbBuf();
    if (k.head === k.tail) return null;
    const head = (k.head + 4) % k.size;
    this.ww(io + 6, head);
    return this.rl(k.buf + head);
  }

  // Cconin and the like: a key now, or the ROM's loop waits for one
  waitKey(mode) {
    this.keyMode = mode;
    const r = this.keyWait();
    if (r === 'jump') return 'jump';
    this.m.cpu.jump(this.sym('keywait'));
    return 'jump';
  }

  keyWait() {
    const m = this.m, cpu = m.cpu;
    const k = this.popKey();
    if (k === null) return 'next';
    const ch = k & 0xff;
    if (this.keyMode === 'line') {
      const ln = this.line;
      const max = this.rb(ln.buf);
      if (ch === 13 || ch === 10) {
        this.wb(ln.buf + 1, ln.text.length);
        for (let i = 0; i < ln.text.length; i++) this.wb(ln.buf + 2 + i, ln.text.charCodeAt(i));
        this.out('\r\n');
        cpu.d[0] = ln.text.length;
        this.line = null;
      } else {
        if (ch === 8) { if (ln.text.length) { ln.text = ln.text.slice(0, -1); this.out('\b \b'); } } else if (ch >= 32 && ln.text.length < max) { ln.text += String.fromCharCode(ch); this.out(String.fromCharCode(ch)); }
        return 'next';
      }
    } else {
      if (this.keyMode === 'cconin' && ch) this.out(String.fromCharCode(ch));
      cpu.d[0] = k;
    }
    this.keyMode = null;
    cpu.jump(this.sym('rte_only'));
    return 'jump';
  }

  // the ACIA's bytes: keys into the buffer, packets to their routines (d0 1, a0 the packet,
  // a2 the routine) or d0 0 when there is nothing more
  aciaPacket() {
    const m = this.m, cpu = m.cpu, ik = m.ikbd, now = cpu.cycles;
    for (;;) {
      if (!(ik.read(0xfffc00, now) & 1)) { cpu.d[0] = 0; return 'next'; }
      const b = ik.read(0xfffc02, now);
      if (this.packetLen) {
        this.packet.push(b);
        if (this.packet.length < this.packetLen) continue;
        const p = this.packet;
        this.packetLen = 0;
        this.packet = [];
        const vec = (i) => this.rl(LOW.KBDVECS + i * 4);
        let at = LOW.PACKET, routine;
        const h = p[0];
        if (h === 0xfe || h === 0xff) {
          // the joystick buffer: its header, then each stick's last state
          at = LOW.JOYPACKET;
          this.wb(at, h);
          this.wb(at + 1 + (h - 0xfe), p[1]);
          routine = vec(6);
        } else {
          for (let i = 0; i < p.length; i++) this.wb(at + i, p[i]);
          routine = h === 0xf6 ? vec(3) : h === 0xfc ? vec(5) : h === 0xfd ? vec(6) : vec(4);
        }
        cpu.d[0] = 1;
        cpu.a[0] = at;
        cpu.a[2] = routine;
        return 'next';
      }
      if (b >= 0xf6) {
        this.packet = [b];
        this.packetLen = { 0xf6: 8, 0xf7: 6, 0xfc: 7, 0xfd: 3, 0xfe: 2, 0xff: 2 }[b] || 3;
        continue;
      }
      this.keyCode(b);
    }
  }

  // a key's make or break code: the shift keys' state, and the key into the buffer
  keyCode(b) {
    const scan = b & 0x7f, up = b & 0x80;
    const bits = { 0x36: 1, 0x2a: 2, 0x1d: 4, 0x38: 8 }[scan];
    if (bits) {
      this.kbshift = up ? this.kbshift & ~bits : this.kbshift | bits;
    } else if (scan === 0x3a) {
      if (!up) this.kbshift ^= 16;
    } else if (!up) {
      this.pushKey((scan << 16) | keyChar(scan, this.kbshift));
    }
    this.wb(LOW.KBSHIFT, this.kbshift);
  }

  // ---------------------------------------------------------------- line A
  lineACall() {
    const cpu = this.m.cpu, sp = cpu.a[7] >>> 0;
    const pc = this.rl(sp + 2);
    const op = this.rw(pc);
    this.wl(sp + 2, pc + 2);
    if ((op & 15) === 0) {
      this.lineA();
      cpu.d[0] = cpu.a[0] = LOW.LINEA;
      cpu.a[1] = LOW.FONTS;
      cpu.a[2] = LOW.LINEA_FN;
    }
    return 'next';
  }

  // ---------------------------------------------------------------- Dosound (at 50 Hz)
  dosoundTick() {
    const ds = this.dosound;
    if (!ds.ptr) return;
    if (ds.wait > 0) { ds.wait--; return; }
    const snd = this.m.sound, t = this.m.cpu.cycles;
    const reg = (r, v) => { snd.selectReg(r); snd.writeReg(t, v); };
    for (let guard = 0; guard < 256; guard++) {
      const c = this.rb(ds.ptr);
      if (c < 0x80) { reg(c & 15, this.rb(ds.ptr + 1)); ds.ptr += 2; continue; }
      if (c === 0x80) { ds.temp = this.rb(ds.ptr + 1); ds.ptr += 2; continue; }
      if (c === 0x81) {
        const r = this.rb(ds.ptr + 1), inc = (this.rb(ds.ptr + 2) << 24) >> 24, end = this.rb(ds.ptr + 3);
        reg(r, ds.temp);
        ds.temp = (ds.temp + inc) & 0xff;
        if (ds.temp === end) ds.ptr += 4;
        return;
      }
      const w = this.rb(ds.ptr + 1);
      ds.ptr += 2;
      if (!w) { ds.ptr = 0; return; }
      ds.wait = w - 1;
      return;
    }
  }

  // ---------------------------------------------------------------- the BIOS
  bios(fn, w, l) {
    const m = this.m;
    switch (fn) {
      case 0: {
        const p = l(2);
        this.wl(p, LOW.MD); this.wl(p + 4, 0); this.wl(p + 8, LOW.MD);
        return 0;
      }
      case 1: return w(2) === 2 ? (this.keyAvailable() ? -1 : 0) : 0;
      case 2: return w(2) === 2 ? this.waitKey('raw') : 0;
      case 3: if (w(2) === 2 || w(2) === 5) this.out(String.fromCharCode(w(4) & 0xff), w(2) === 5); return 0;
      case 4: {
        // Rwabs: logical sectors of the floppy
        const rw = w(2), buf = l(4), count = w(8), rec = w(10) & 0xffff, dev = w(12);
        if (dev > 1 || !m.disk) return E.EDRVNR;
        for (let i = 0; i < count; i++) {
          const o = (rec + i) * 512;
          if (o + 512 > m.disk.data.length) return E.ESECNF;
          for (let j = 0; j < 512; j++) {
            if (rw & 1) m.disk.data[o + j] = this.rb(buf + i * 512 + j);
            else this.wb(buf + i * 512 + j, m.disk.data[o + j]);
          }
        }
        if (rw & 1 && m.onDiskWrite) m.onDiskWrite(m.disk);
        return 0;
      }
      case 5: {
        const n = w(2) & 0xff, v = l(4);
        const old = this.rl(n * 4);
        if (v !== 0xffffffff) this.wl(n * 4, v);
        return old;
      }
      case 6: return 20;
      case 7: {
        const d = m.disk;
        if (!d || w(2) > 1) return 0;
        const b = LOW.BPB;
        const le = (o) => d.data[o] | (d.data[o + 1] << 8);
        const spc = d.data[13] || 2, spf = le(22) || 5, rd = Math.ceil((le(17) || 112) * 32 / 512), res = le(14) || 1;
        const datrec = res + 2 * spf + rd;
        this.ww(b, 512); this.ww(b + 2, spc); this.ww(b + 4, spc * 512); this.ww(b + 6, rd); this.ww(b + 8, spf);
        this.ww(b + 10, res + spf); this.ww(b + 12, datrec); this.ww(b + 14, Math.floor(((le(19) || d.data.length / 512) - datrec) / spc)); this.ww(b + 16, 0);
        return b;
      }
      case 8: return -1;
      case 9: return 0;
      case 10: return this.rl(0x4c2);
      case 11: { const old = this.kbshift; if (w(2) >= 0) this.kbshift = w(2) & 0xff; return old; }
    }
    return E.EINVFN;
  }

  // ---------------------------------------------------------------- the XBIOS
  xbios(fn, w, l, args, ssp) {
    const m = this.m, v = m.video, cpu = m.cpu, t = cpu.cycles;
    const ikbd = (...bytes) => { m.ikbd.now = t; for (const b of bytes) m.ikbd.command(b & 0xff, t); m.reschedule(m.ikbd.next); };
    switch (fn) {
      case 0: {
        // Initmouse
        const type = w(2), p = l(4), vec = l(8);
        if (vec) this.wl(LOW.KBDVECS + 16, vec);
        if (type === 0) ikbd(0x12);
        else if (type === 1) ikbd(0x08, 0x0b, this.rb(p + 2), this.rb(p + 3));
        else if (type === 2) ikbd(0x09, this.rb(p + 4), this.rb(p + 5), this.rb(p + 6), this.rb(p + 7), 0x0c, this.rb(p + 2), this.rb(p + 3));
        else if (type === 4) ikbd(0x0a, this.rb(p + 2), this.rb(p + 3));
        return 0;
      }
      case 2: return v.base;
      case 3: return this.rl(0x44e);
      case 4: return v.res;
      case 5: {
        const log = l(2), phys = l(6), rez = w(10);
        if ((log | 0) > 0) this.wl(0x44e, log);
        if ((phys | 0) > 0) { v.base = phys & (m.ste ? 0x3ffffe : 0x3fff00); }
        if (rez >= 0 && rez <= 2) {
          // (a new resolution: the screen cleared and the console back to its start, as TOS does)
          v.res = rez; this.ww(0x44c, rez); this.lineA();
          const at = this.rl(0x44e);
          if (at + 32000 <= m.ramSize) m.mem.fill(0, at, at + 32000);
          this.vt.reset();
        }
        return 0;
      }
      case 6: this.wl(0x45a, l(2)); return 0;
      case 7: {
        const n = w(2) & 15, c = w(4);
        const old = v.pal[n];
        if (c >= 0) v.setColour(n, c);
        return old;
      }
      case 8: case 9: case 19: {
        const buf = l(2), dev = w(10), sect = w(12), track = w(14), side = w(16), count = w(18);
        const d = m.disk;
        if (dev > 1 || !d) return E.EDRVNR;
        for (let i = 0; i < count; i++) {
          const o = d.offset(track, side, sect + i);
          if (o < 0) return E.ESECNF;
          if (fn === 19) continue;
          for (let j = 0; j < 512; j++) {
            if (fn === 9) d.data[o + j] = this.rb(buf + i * 512 + j);
            else this.wb(buf + i * 512 + j, d.data[o + j]);
          }
        }
        if (fn === 9 && m.onDiskWrite) m.onDiskWrite(d);
        return 0;
      }
      case 10: {
        // Flopfmt: the track's sectors filled with the virgin word
        const dev = w(10), spt = w(12), track = w(14), side = w(16), virgin = w(22) & 0xffff;
        const d = m.disk;
        if (dev > 1 || !d) return E.EDRVNR;
        for (let s = 1; s <= Math.min(spt, d.spt); s++) {
          const o = d.offset(track, side, s);
          if (o < 0) continue;
          for (let j = 0; j < 512; j += 2) { d.data[o + j] = virgin >> 8; d.data[o + j + 1] = virgin & 0xff; }
        }
        return 0;
      }
      case 12: return 0;
      case 13: this.wl(0x100 + (w(2) & 15) * 4, l(4)); return 0;
      case 14: return w(2) === 1 ? LOW.IOREC : LOW.IOREC + 14;
      case 15: return 0;
      case 16: return LOW.KEYTBL;
      case 17: {
        // Random: TOS's
        if (!this.seed) this.seed = (Math.floor(m.cpu.cycles) ^ 0x2468ace) >>> 0;
        this.seed = (Math.imul(this.seed, 3141592621) + 1) >>> 0;
        return (this.seed >>> 8) & 0xffffff;
      }
      case 18: return 0;
      case 21: return this.vt.conf(w(2), w(4));
      case 22: {
        const tv = l(2);
        const d = new Date(1980 + (tv >>> 25), ((tv >> 21) & 15) - 1, (tv >> 16) & 31, (tv >> 11) & 31, (tv >> 5) & 63, (tv & 31) * 2);
        this.timeOffset += (d.getTime() - this.now().getTime()) / 1000;
        return 0;
      }
      case 23: return ((this.dosDate() << 16) | this.dosTime()) >>> 0;
      case 24: return 0;
      case 25: {
        const n = (w(2) & 0xffff) + 1, p = l(4);
        const bytes = [];
        for (let i = 0; i < n; i++) bytes.push(this.rb(p + i));
        ikbd(...bytes);
        return 0;
      }
      case 26: { const ch = w(2) & 15; m.mfp.ier &= ~(1 << ch); m.mfp.ipr &= ~(1 << ch); m.mfp.update(); return 0; }
      case 27: { const ch = w(2) & 15; m.mfp.ier |= 1 << ch; m.mfp.imr |= 1 << ch; m.mfp.update(); return 0; }
      case 28: {
        const data = w(2) & 0xff, reg = w(4);
        m.sound.selectReg(reg & 15);
        if (reg & 0x80) { m.sound.writeReg(t, data); return 0; }
        return m.sound.readReg();
      }
      case 29: case 30: {
        const mask = w(2) & 0xff;
        m.sound.selectReg(14);
        const pa = m.sound.readReg();
        m.sound.writeReg(t, fn === 29 ? pa & mask : pa | mask);
        return 0;
      }
      case 31: {
        // Xbtimer: a timer's vector, data and control, and its interrupt on
        const timer = w(2) & 3, ctrl = w(4) & 0xff, data = w(6) & 0xff, vec = l(8);
        const ch = [13, 8, 5, 4][timer];
        this.wl(0x100 + ch * 4, vec);
        const mfp = m.mfp;
        if (timer < 2) { mfp.write(12 + timer, 0, t); mfp.write(15 + timer, data, t); mfp.write(12 + timer, ctrl, t); } else {
          const cd = mfp.read(14, t);
          const keep = timer === 2 ? cd & 0x0f : cd & 0xf0;
          mfp.write(14, keep, t);
          mfp.write(15 + timer, data, t);
          mfp.write(14, keep | (timer === 2 ? (ctrl & 7) << 4 : ctrl & 7), t);
        }
        mfp.ier |= 1 << ch; mfp.imr |= 1 << ch; mfp.update();
        m.reschedule(mfp.next);
        return 0;
      }
      case 32: {
        const old = this.dosound.ptr;
        const p = l(2);
        if ((p | 0) >= 0) { this.dosound.ptr = p; this.dosound.wait = 0; }
        return old;
      }
      case 33: return 0;
      case 34: return LOW.KBDVECS;
      case 35: return 0;
      case 36: return 0;
      case 37: cpu.jump(this.sym('vsync')); return 'jump';
      case 38: {
        // Supexec: the function called in supervisor mode, returning through the ROM's rte
        const fn2 = l(2);
        cpu.a[7] = ssp - 4;
        this.wl(ssp - 4, this.sym('supret'));
        cpu.jump(fn2);
        return 'jump';
      }
      case 39: return 0;
      case 64: return m.hasBlitter ? 3 : 0;
    }
    void args;
    return fn;
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      handles: [...this.handles].map(([h, f]) => [h, { ...f, data: f.data.slice() }]),
      dta: this.dta, searches: [...this.searches], path: this.path, drive: this.drive, blocks: this.blocks.map((b) => ({ ...b })),
      program: this.program, snapshot: this.snapshot, seed: this.seed, timeOffset: this.timeOffset, kbshift: this.kbshift,
      packet: this.packet.slice(), packetLen: this.packetLen, keyMode: this.keyMode, line: this.line, dosound: { ...this.dosound },
      autoQueue: this.autoQueue.slice(), rom: this.rom.slice(), romBase: this.romBase, romSize: this.romSize, tosRom: this.tosRom,
      vt: this.vt.saveState(),
    };
  }

  loadState(s) {
    const { vt, ...rest } = s;
    Object.assign(this, rest);
    if (vt) this.vt.loadState(vt);
    this.handles = new Map(s.handles.map(([h, f]) => [h, { ...f, data: f.data.slice() }]));
    this.searches = new Map(s.searches);
    this.rom = s.rom.slice();
    this.m.program = this.program;
    this.m.cpu.native = this.tosRom ? null : (op) => this.native(op);
  }
}
