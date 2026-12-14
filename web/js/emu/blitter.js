// The blitter (the STE's, and the Mega ST's) at $FF8A00 for STEmu, written for it in 2026. GPL
// v2 or later, see LICENSE.
//
// Its registers: the 16 halftone words, the source and destination X and Y increments and
// addresses, the three end masks, the X and Y counts, the halftone operation (HOP: all ones,
// halftone, source, source AND halftone), the 16 logic operations (OP), the line number,
// smudge (the halftone line chosen by the source's low 4 bits), the skew with FXSR (an extra
// source word read at each line's start) and NFSR (the last one not read), and the busy bit
// that starts it.
//
// A blit is done all at once when it starts, and its time is given to the CPU: in hog mode
// the CPU waits for all of it; in shared mode the blitter and the CPU take the bus in turns of
// 64 accesses each, which is counted here as the blit's own time (the CPU's turns come between
// and are not lost). Each word costs 4 cycles a read and 4 a write, as the bus allows. The
// "done" line goes to the MFP's GPIP 3 (low while busy).
//
// From the ST blitter's documentation (Atari's "BLiTTER chip" notes) and Hatari's blitter.c.
// Unchecked against a real chip: the source address when NFSR skips the last read (here the Y
// increment is added as if it had been read).

export class Blitter {
  // machine: read16(addr), write16(addr, v) (the bus, without the CPU's checks), and
  // done(level) for GPIP 3
  constructor(machine) {
    this.m = machine;
    this.halftone = new Uint16Array(16);
    this.reset();
  }

  reset() {
    this.halftone.fill(0);
    this.srcXInc = 0; this.srcYInc = 0; this.src = 0;
    this.end1 = 0; this.end2 = 0; this.end3 = 0;
    this.dstXInc = 0; this.dstYInc = 0; this.dst = 0;
    this.xCount = 0; this.yCount = 0;
    this.hop = 0; this.op = 0;
    this.ctrl = 0; // bit 7 busy, 6 hog, 5 smudge, 0-3 the line number
    this.skew = 0; // bit 7 FXSR, 6 NFSR, 0-3 the skew
    this.cycles = 0; // the last blit's time
  }

  read16(a) {
    a &= 0x3e;
    if (a < 0x20) return this.halftone[a >> 1];
    switch (a) {
      case 0x20: return this.srcXInc & 0xffff;
      case 0x22: return this.srcYInc & 0xffff;
      case 0x24: return (this.src >> 16) & 0xff;
      case 0x26: return this.src & 0xfffe;
      case 0x28: return this.end1;
      case 0x2a: return this.end2;
      case 0x2c: return this.end3;
      case 0x2e: return this.dstXInc & 0xffff;
      case 0x30: return this.dstYInc & 0xffff;
      case 0x32: return (this.dst >> 16) & 0xff;
      case 0x34: return this.dst & 0xfffe;
      case 0x36: return this.xCount;
      case 0x38: return this.yCount;
      case 0x3a: return (this.hop << 8) | this.op;
      case 0x3c: return (this.ctrl << 8) | this.skew;
    }
    return 0;
  }

  read8(a) {
    const w = this.read16(a & ~1);
    return a & 1 ? w & 0xff : w >> 8;
  }

  // returns the cycles the CPU must wait (a blit started)
  write16(a, v) {
    a &= 0x3e;
    v &= 0xffff;
    const s16 = (x) => (x << 16) >> 16;
    if (a < 0x20) { this.halftone[a >> 1] = v; return 0; }
    switch (a) {
      case 0x20: this.srcXInc = s16(v & 0xfffe); return 0;
      case 0x22: this.srcYInc = s16(v & 0xfffe); return 0;
      case 0x24: this.src = ((v & 0xff) << 16) | (this.src & 0xffff); return 0;
      case 0x26: this.src = (this.src & 0xff0000) | (v & 0xfffe); return 0;
      case 0x28: this.end1 = v; return 0;
      case 0x2a: this.end2 = v; return 0;
      case 0x2c: this.end3 = v; return 0;
      case 0x2e: this.dstXInc = s16(v & 0xfffe); return 0;
      case 0x30: this.dstYInc = s16(v & 0xfffe); return 0;
      case 0x32: this.dst = ((v & 0xff) << 16) | (this.dst & 0xffff); return 0;
      case 0x34: this.dst = (this.dst & 0xff0000) | (v & 0xfffe); return 0;
      case 0x36: this.xCount = v; return 0;
      case 0x38: this.yCount = v; return 0;
      case 0x3a: this.hop = (v >> 8) & 3; this.op = v & 15; return 0;
      case 0x3c: this.skew = v & 0xcf; return this.writeCtrl(v >> 8);
    }
    return 0;
  }

  write8(a, v) {
    a &= 0x3f;
    if (a === 0x3a) { this.hop = v & 3; return 0; }
    if (a === 0x3b) { this.op = v & 15; return 0; }
    if (a === 0x3c) return this.writeCtrl(v);
    if (a === 0x3d) { this.skew = v & 0xcf; return 0; }
    const w = this.read16(a & ~1);
    return this.write16(a & ~1, a & 1 ? (w & 0xff00) | v : (v << 8) | (w & 0xff));
  }

  writeCtrl(v) {
    this.ctrl = (this.ctrl & 0x80) | (v & 0x6f);
    if (v & 0x80 && this.yCount) return this.blit();
    if (!(v & 0x80)) this.ctrl &= 0x7f;
    return 0;
  }

  // ---------------------------------------------------------------- the blit
  blit() {
    const m = this.m;
    this.ctrl |= 0x80;
    m.done(0);
    let cycles = 0;
    const fxsr = this.skew & 0x80, nfsr = this.skew & 0x40, skew = this.skew & 15;
    const hop = this.hop, op = this.op;
    const smudge = this.ctrl & 0x20;
    const needSrc = hop === 2 || hop === 3;
    const needDst = !(op === 0 || op === 3 || op === 12 || op === 15);
    let line = this.ctrl & 15;
    let buf = 0; // the source's 32-bit buffer
    let src = this.src, dst = this.dst;
    const xCount = this.xCount || 65536;
    while (this.yCount > 0) {
      if (fxsr && needSrc) {
        buf = (buf << 16) >>> 0 | m.read16(src);
        src = (src + this.srcXInc) & 0xfffffe;
        cycles += 4;
      }
      for (let x = xCount; x > 0; x--) {
        const first = x === xCount, last = x === 1;
        if (needSrc) {
          buf = ((buf << 16) >>> 0);
          if (!(last && nfsr)) {
            buf = (buf | m.read16(src)) >>> 0;
            cycles += 4;
            src = (src + (last ? this.srcYInc : this.srcXInc)) & 0xfffffe;
          } else src = (src + this.srcYInc) & 0xfffffe;
        } else if (last) src = (src + this.srcYInc) & 0xfffffe;
        else src = (src + this.srcXInc) & 0xfffffe;
        const s = (buf >>> skew) & 0xffff;
        const ht = this.halftone[smudge ? s & 15 : line];
        const sv = hop === 0 ? 0xffff : hop === 1 ? ht : hop === 2 ? s : s & ht;
        const mask = first ? this.end1 : last ? this.end3 : this.end2;
        const d = needDst || mask !== 0xffff ? m.read16(dst) : 0;
        if (needDst || mask !== 0xffff) cycles += 4;
        let r;
        switch (op) {
          case 0: r = 0; break;
          case 1: r = sv & d; break;
          case 2: r = sv & ~d; break;
          case 3: r = sv; break;
          case 4: r = ~sv & d; break;
          case 5: r = d; break;
          case 6: r = sv ^ d; break;
          case 7: r = sv | d; break;
          case 8: r = ~sv & ~d; break;
          case 9: r = ~sv ^ d; break;
          case 10: r = ~d; break;
          case 11: r = sv | ~d; break;
          case 12: r = ~sv; break;
          case 13: r = ~sv | d; break;
          case 14: r = ~sv | ~d; break;
          default: r = 0xffff;
        }
        m.write16(dst, ((d & ~mask) | (r & mask)) & 0xffff);
        cycles += 4;
        dst = (dst + (last ? this.dstYInc : this.dstXInc)) & 0xfffffe;
      }
      line = (line + (this.dstYInc >= 0 ? 1 : -1)) & 15;
      this.yCount--;
    }
    this.src = src; this.dst = dst;
    this.ctrl = (this.ctrl & 0x60) | line;
    this.cycles = cycles;
    m.done(1);
    return cycles;
  }

  saveState() {
    const { m, halftone, ...rest } = this;
    return { ...rest, halftone: Array.from(halftone) };
  }

  loadState(s) {
    const { halftone, ...rest } = s;
    Object.assign(this, rest);
    this.halftone.set(halftone);
  }
}
