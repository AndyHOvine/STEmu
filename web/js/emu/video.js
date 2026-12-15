// The ST's GLUE timing and Shifter for STEmu, written for it in 2026. GPL v2 or later, see
// LICENSE.
//
// The GLUE makes the frame: 313 lines of 512 CPU cycles at 50 Hz, 263 of 508 at 60 Hz (the
// sync mode in $FF820A), the HBL interrupt (level 2) at each line's start and the VBL (level
// 4) at the frame's, and the display enable signal (DE) whose end on each line of the picture
// is Timer B's event. The Shifter turns the words the video counter reads into pixels: low
// resolution (320 x 200, 16 colours from 4 bit planes) and medium (640 x 200, 4 colours from
// 2), with the palette's 16 words at $FF8240.
//
// To the cycle. Each line keeps a log of what was written to the resolution ($FF8260), the
// sync mode ($FF820A) and the palette, with the cycle each write's bus access began on. The
// GLUE's decisions are made from it at the cycles the GLUE makes them (cycles from the line's
// start, its HBL):
//
//   DE starts at 4 if the resolution is high there; else at 52 if the sync is 60 Hz there; else
//   at 56 if it is 50 Hz there (so a line can start 26 bytes early: the left border opened by
//   high resolution over cycle 4; 2 bytes early: 60 Hz over cycle 52; or not at all: 60 Hz from
//   53 to 56).
//   DE ends at 164 if the resolution is high there (a line 106 bytes short); else at 372 if the
//   sync is 60 Hz there; else at 376 if 50 Hz there; else at 464, where the line's blanking
//   starts (the right border opened: 60 Hz from 373 to 376, 44 bytes more).
//   The line is 224 cycles if the resolution is high at 224 (the monochrome monitor's), else 508
//   if the sync is 60 Hz at 508, else 512.
//   The picture's first and last lines (the top and bottom borders) follow the sync and the
//   resolution at cycle 504 (500 on an STE) of the line before.
//
// So the borders open, and the lines' lengths vary (sync-scrolling), as programs make them by
// switching at those cycles; the video counter moves on by what DE fetched (2 bytes each 4
// cycles), at DE's end; Timer B's event is 28 cycles after DE ends.
//
// The Shifter shows a word 40 cycles after the counter reads it (a low resolution pixel a cycle,
// medium two), and looks each pixel's colour up as it shows it: a colour changed part way
// along a line shows from there (rasters in the middle of a line, a picture of 48 colours a
// line), in the border too. A line's words go to the bit planes in turn from DE's start.
//
// The picture (fb) is 384 x 276 in low resolution (768 x 276 in medium): 32 pixels of border
// either side, and lines 34 to 309 of a 50 Hz frame (29 lines of top border, 200 of picture, 47
// of bottom border). A 60 Hz frame's lines 5 to 262 are shown in the same place, its lines'
// picture (from cycle 52) 32 pixels in too. Once a
// program opens the left or right border, frames are 464 wide (928 in medium), 56 pixels of
// border on the left (the opened left border shows 52 more pixels, the right 88), until 50
// frames go by without.
//
// Where the timings come from, and how sure they are (see README section 7): the line lengths,
// line counts and the first and last lines of the picture (63 and 263 at 50 Hz, 34 and 234 at
// 60 Hz) are those Hatari uses (its video.c) and the ST's documentation gives; the GLUE's
// positions above are Hatari's, unchecked here against a real ST; the line lengths they make
// (+26, +44, +2, -2, -106 bytes, 230 for both side borders) are those demo coders give. The
// Shifter's 40 cycles are Hatari's too (its first pixel at cycle 96). Unchecked as well: Timer
// B 28 cycles after DE, the VBL 64 cycles into line 0.
//
// High resolution (the SM124 monochrome monitor's 640 x 400): with the Shifter in resolution 2
// at a frame's start the GLUE makes the monochrome monitor's frame, 501 lines of 224 cycles
// (71.5 Hz, a line every 28 us), the picture on lines 34 to 433, DE from cycle 4 to 164 of a
// line (80 bytes). Its pixels are black and white: a 1 is black when bit 0 of colour 0 is set
// (TOS's black on white), white when it is clear. Its frame (fb) is 704 x 528, the picture in a
// black border of 32 pixels either side and 64 above and below (4:3, square pixels).
//
// The STE's: the screen's low byte ($FF820D, any even address), the video counter written
// ($FF8205/07/09), the line offset ($FF820F, words skipped at each line's end), the pixel
// scroll ($FF8265, with the extra 4 words fetched each line; $FF8264 without), and 4 bits a gun
// in the palette (the low bit of each kept in bit 3, 7, 11).

export const FB_LINES = 276;
const MONO_W = 704, MONO_H = 528, MONO_FIRST = -30;
const FIRST_FB_LINE_50 = 34;
const FIRST_FB_LINE_60 = 5;

export const TIMING = {
  50: { lineCycles: 512, lines: 313, deStart: 56, deEnd: 376, first: 63, last: 263 },
  60: { lineCycles: 508, lines: 263, deStart: 52, deEnd: 372, first: 34, last: 234 },
  71: { lineCycles: 224, lines: 501, deStart: 4, deEnd: 164, first: 34, last: 434 },
};

// the GLUE's positions (cycles from the line's start)
export const GLUE = {
  START_HI: 4, START_60: 52, START_50: 56,
  END_HI: 164, END_60: 372, END_50: 376, END_BLANK: 464,
  LINE_HI: 224, LINE_60: 508, LINE_50: 512,
  VERTICAL: 504, VERTICAL_STE: 500,
};
const PIXEL_DELAY = 40; // the Shifter shows a word this long after it is read
const TIMERB_DELAY = 28;
const VBL_CYCLE = 64;
const BOTTOM_OPEN_END = 310;
// the frames: the cycle at x = 0, and the width in low resolution pixels
const ORIGIN = GLUE.START_50 + PIXEL_DELAY - 32, WIDTH = 384;
const WIDE_ORIGIN = GLUE.START_HI + PIXEL_DELAY - 4, WIDE_WIDTH = 464;
const WIDE_HOLD = 50;

// a byte's 8 bits spread to the low bit of 8 nibbles, the first pixel (bit 7) in the lowest
const SPREAD = new Uint32Array(256);
for (let b = 0; b < 256; b++) {
  let v = 0;
  for (let i = 0; i < 8; i++) if (b & (0x80 >> i)) v |= 1 << (i * 4);
  SPREAD[b] = v;
}

// the line's events
const EV_VBL = 0, EV_START = 1, EV_END = 2, EV_LENGTH = 3, EV_TIMERB = 4, EV_LINE = 5;
const END_AT = [GLUE.END_HI, GLUE.END_50, GLUE.END_BLANK];

export class Video {
  // machine: mem (RAM), ramMask, ste, and hbl(), vbl(), timerBEvent() to tell it of the
  // GLUE's signals
  constructor(machine) {
    this.m = machine;
    this.fb = new Uint32Array(Math.max(MONO_W * MONO_H, WIDE_WIDTH * 2 * FB_LINES));
    this.pal = new Uint16Array(16);
    this.rgba = new Uint32Array(16);
    this.lineRgba = new Uint32Array(16); // the palette as a line is drawn
    this.pixels = new Uint8Array(1024); // a line's colour numbers
    // this line's writes: [cycle in the line, old, new] for the resolution and the sync;
    // [cycle, colour, old rgba, new rgba] for the palette
    this.resLog = [];
    this.syncLog = [];
    this.palLog = [];
    this.reset(0);
  }

  reset(now) {
    this.base = 0; // $FF8201/03 (and the STE's $FF820D)
    this.vcount = 0; // the video counter
    this.sync = 2; // $FF820A: bit 1 is 50 Hz
    this.res = 0; // $FF8260
    this.lineOffset = 0; // STE: $FF820F
    this.hscroll = 0; // STE: $FF8265
    this.hscrollNoFetch = 0; // STE: $FF8264
    this.pal.fill(0);
    this.rgba.fill(0xff000000);
    this.resLog.length = this.syncLog.length = this.palLog.length = 0;
    this.line = 0; // the line of the frame now
    this.lineStart = now; // the cycle it began
    this.frames = 0;
    this.frameCompleted = 0;
    this.vde = false; // the picture's lines are being shown
    this.wideHold = 0;
    this.width = WIDTH;
    this.height = FB_LINES;
    this.startFrame(now);
    this.beginLine(now);
  }

  // the frame's rate: 50 or 60 Hz from the sync mode, 71 (the monochrome monitor's) in high
  // resolution
  get hz() { return (this.res & 3) === 2 ? 71 : this.sync & 2 ? 50 : 60; }

  // hz: the frame's rate (the sync and resolution as the last frame ended)
  startFrame(hz = this.hz) {
    this.frameHz = hz;
    this.frameTiming = TIMING[this.frameHz];
    this.vcount = this.base;
    this.mono = this.frameHz === 71;
    this.wide = !this.mono && this.wideHold > 0;
    this.cpc = !this.mono && this.res === 1 ? 2 : 1; // the frame's columns a cycle
    // (a 60 Hz frame's lines start 4 cycles sooner, and so does its sync: its picture is in the
    // same place)
    const start = this.frameHz === 60 ? GLUE.START_60 : GLUE.START_50;
    this.origin = (this.wide ? WIDE_ORIGIN : ORIGIN) - (GLUE.START_50 - start);
    this.width = this.mono ? MONO_W : (this.wide ? WIDE_WIDTH : WIDTH) * this.cpc;
    this.height = this.mono ? MONO_H : FB_LINES;
    this.left = (start + PIXEL_DELAY - this.origin) * this.cpc; // the picture's x in a normal line
    this.fbFirst = this.mono ? MONO_FIRST : this.frameHz === 50 ? FIRST_FB_LINE_50 : FIRST_FB_LINE_60;
    // (the monochrome frame's top rows come before its line 0: black)
    if (this.mono) this.fb.fill(0xff000000, 0, -MONO_FIRST * MONO_W);
    this.displayLines = 0;
    this.topOpen = false;
    this.bottomOpen = false;
    this.leftOpen = 0; // lines with the left border, the right border open
    this.rightOpen = 0;
  }

  beginLine(now) {
    this.lineStart = now;
    // (as the sync and resolution are now: the GLUE decides at cycle 224 and 508)
    this.lineCycles = TIMING[this.hz].lineCycles;
    this.lengthStage = 0; // 0: the check at 224 to come; 1: at 508; 2: decided
    this.vblDone = this.line !== 0;
    this.startDone = false;
    this.deStart = -1; // DE's start, end in the line (-1: none, not yet)
    this.deEnd = -1;
    this.endStage = 0; // DE's end checks done (164, 376, 464)
    this.timerBDone = false;
    this.counterWritten = false;
    this.m.hbl();
    this.next = this.nextEvent();
  }

  // the cycle of the line's next event (and its kind in nextKind)
  nextEvent() {
    const s = this.lineStart;
    let at = this.lineCycles, kind = EV_LINE;
    if (!this.vblDone && VBL_CYCLE < at) { at = VBL_CYCLE; kind = EV_VBL; }
    // (the GLUE's decisions a cycle after its compares: a write on the compare's cycle counts,
    // and the CPU stops at an event's cycle, before the instruction that writes there)
    if (!this.startDone) {
      if (GLUE.START_50 + 1 < at) { at = GLUE.START_50 + 1; kind = EV_START; }
    } else if (this.deStart >= 0 && this.deEnd < 0 && this.endStage < 3) {
      const e = END_AT[this.endStage] + 1;
      if (e < at) { at = e; kind = EV_END; }
    }
    if (this.lengthStage < 2) {
      const l = this.lengthStage === 0 ? GLUE.LINE_HI : GLUE.LINE_60;
      if (l <= at) { at = l; kind = EV_LENGTH; } // (before the line's end at the same cycle)
    }
    if (!this.timerBDone && this.deStart >= 0) {
      let tb = -1;
      if (this.m.mfp.aer & 8) tb = Math.max(GLUE.START_50 + 1, this.deStart + TIMERB_DELAY);
      else if (this.deEnd >= 0) tb = this.deEnd + TIMERB_DELAY;
      if (tb >= 0 && tb < at) { at = tb; kind = EV_TIMERB; }
    }
    this.nextKind = kind;
    return s + at;
  }

  // the GLUE's events due by now
  run(now) {
    while (this.next <= now) {
      switch (this.nextKind) {
        case EV_VBL: this.vblDone = true; this.m.vbl(); break;
        case EV_START: this.startDone = true; this.decideStart(); break;
        case EV_END: this.endCheck(); break;
        case EV_LENGTH: this.lengthCheck(); break;
        case EV_TIMERB: this.timerBDone = true; this.m.timerBEvent(); break;
        default: this.endLine(); break;
      }
      this.next = this.nextEvent();
    }
  }

  // the resolution and the sync as they were at cycle c of the line (writes up to c counted)
  resAt(c) { return valueAt(this.resLog, this.res, c) & 3; }
  syncAt(c) { return valueAt(this.syncLog, this.sync, c); }
  hzAt(c) { return this.resAt(c) === 2 ? 71 : this.syncAt(c) & 2 ? 50 : 60; }

  decideStart() {
    if (!this.vde) return;
    let s = -1;
    if (this.resAt(GLUE.START_HI) === 2) s = GLUE.START_HI;
    else if (!(this.syncAt(GLUE.START_60) & 2) && this.resAt(GLUE.START_60) !== 2) s = GLUE.START_60;
    else if (this.syncAt(GLUE.START_50) & 2 && this.resAt(GLUE.START_50) !== 2) s = GLUE.START_50;
    if (s < 0) return;
    this.deStart = s;
    this.lineAddr = this.vcount;
    this.counterWritten = false;
    if (s < GLUE.START_60 && !this.mono) this.leftOpen++;
  }

  endCheck() {
    const stage = this.endStage++;
    if (stage === 0) {
      if (this.resAt(GLUE.END_HI) === 2) this.endDisplay(GLUE.END_HI);
    } else if (stage === 1) {
      if (this.resAt(GLUE.END_60) !== 2 && !(this.syncAt(GLUE.END_60) & 2)) this.endDisplay(GLUE.END_60);
      else if (this.resAt(GLUE.END_50) !== 2 && this.syncAt(GLUE.END_50) & 2) this.endDisplay(GLUE.END_50);
    } else {
      this.endDisplay(GLUE.END_BLANK);
      if (!this.mono) this.rightOpen++;
    }
  }

  lengthCheck() {
    if (this.lengthStage === 0) {
      if (this.resAt(GLUE.LINE_HI) === 2) { this.lineCycles = GLUE.LINE_HI; this.lengthStage = 2; } else { this.lineCycles = GLUE.LINE_50; this.lengthStage = 1; }
    } else {
      this.lineCycles = this.resAt(GLUE.LINE_60) !== 2 && !(this.syncAt(GLUE.LINE_60) & 2) ? GLUE.LINE_60 : GLUE.LINE_50;
      this.lengthStage = 2;
    }
  }

  // DE ends at cycle e of the line: the counter moves on by what it read
  endDisplay(e) {
    this.deEnd = e;
    this.displayLines++;
    if (this.counterWritten) return;
    const ste = this.m.ste;
    let n = this.bytes();
    if (ste) n += this.mono ? this.lineOffset * 2 + (this.hscroll ? 2 : 0) : this.lineOffset * 2 + (this.hscroll && this.res !== 2 ? 8 : 0);
    this.vcount = (this.lineAddr + n) & 0x3ffffe;
  }

  // the bytes DE reads on this line
  bytes() { return this.deStart < 0 ? 0 : ((this.deEnd - this.deStart) >> 2) * 2; }

  // the line's end: drawn, the GLUE's decisions for the next line, and the frame's end
  endLine() {
    const len = this.lineCycles;
    if (this.deStart >= 0 && this.deEnd < 0) this.endDisplay(Math.min(len, GLUE.END_BLANK));
    if (!this.timerBDone && this.deStart >= 0) { this.timerBDone = true; this.m.timerBEvent(); }
    const row = this.line - this.fbFirst;
    if (row >= 0 && row < this.height) {
      if (this.mono) this.drawMono(row);
      else this.drawLine(row);
    }
    // the picture's first and last lines, as the sync is at the GLUE's check (the resolution
    // left out: a switch to high resolution there is a left border's)
    const next = this.line + 1;
    const t = TIMING[this.mono ? 71 : this.syncAt(this.m.ste ? GLUE.VERTICAL_STE : GLUE.VERTICAL) & 2 ? 50 : 60];
    const hzEnd = this.resAt(len) === 2 ? 71 : this.syncAt(len) & 2 ? 50 : 60;
    if (!this.vde && next === t.first) {
      this.vde = true;
      if (this.frameHz === 50 && next < 63) this.topOpen = true;
    } else if (this.vde && next === t.last) {
      this.vde = false;
    } else if (this.vde && this.frameHz === 50 && next === 263) {
      this.bottomOpen = true; // (60 Hz at the end of line 262: the picture goes on)
    } else if (this.vde && !this.mono && next === BOTTOM_OPEN_END) {
      this.vde = false;
    }
    this.carryLogs(len);
    const at = this.lineStart + len;
    if (next >= this.frameTiming.lines) {
      this.line = 0;
      this.vde = false;
      this.frames++;
      this.frameCompleted = 1;
      // the frame just ended, for tools: its lines of picture and the borders opened
      this.lastFrame = {
        hz: this.frameHz, displayLines: this.displayLines, topOpen: this.topOpen, bottomOpen: this.bottomOpen,
        leftOpen: this.leftOpen, rightOpen: this.rightOpen, wide: this.wide,
      };
      if (this.leftOpen || this.rightOpen) this.wideHold = WIDE_HOLD;
      else if (this.wideHold > 0) this.wideHold--;
      this.startFrame(hzEnd);
    } else this.line = next;
    this.beginLine(at);
  }

  // the writes made after the line's end (by the instruction that crossed it) kept for the next
  carryLogs(len) {
    for (const log of [this.resLog, this.syncLog, this.palLog]) {
      if (!log.length) continue;
      const step = log === this.palLog ? 4 : 3;
      let k = 0;
      for (let i = 0; i < log.length; i += step) {
        if (log[i] < len) continue;
        log[k] = log[i] - len;
        for (let j = 1; j < step; j++) log[k + j] = log[i + j];
        k += step;
      }
      log.length = k;
    }
  }

  // ---------------------------------------------------------------- drawing
  // a line of the colour monitor's frame, at the line's end
  drawLine(row) {
    const out = this.fb, w = this.width, o = row * w;
    const org = this.origin, cpc = this.cpc;
    // the palette as the line began (this line's writes taken back), and where each changes it
    const cur = this.lineRgba;
    cur.set(this.rgba);
    const log = this.palLog;
    for (let i = log.length - 4; i >= 0; i -= 4) cur[log[i + 1]] = log[i + 2];
    let li = 0;
    while (li < log.length && (log[li] - org) * cpc <= 0) { cur[log[li + 1]] = log[li + 3]; li += 4; }
    // the picture's columns, x0 to x1; a pixel's index from its column: (x - p0) * step >> shift
    // (pixels a cycle, columns a cycle)
    let x0 = w, x1 = w, p0 = 0, step = 1, shift = 0, scroll = 0;
    let x = 0;
    if (this.deStart >= 0) {
      const res = this.resAt(this.deStart + 16) === 1 ? 1 : 0;
      const ste = this.m.ste;
      scroll = ste ? (this.hscroll || this.hscrollNoFetch) : 0;
      p0 = (this.deStart + PIXEL_DELAY - org) * cpc;
      x0 = Math.max(0, p0);
      x1 = Math.max(x0, Math.min(w, (this.deEnd + PIXEL_DELAY - org) * cpc));
      step = res === 1 ? 2 : 1;
      shift = cpc === 2 ? 1 : 0;
      if (!scroll && p0 >= 0 && step === 1 << shift && (li >= log.length || (log[li] - org) * cpc >= x1)) {
        // (the usual line: its resolution the frame's, not scrolled, no colour changed in the
        // picture: its planes made into colours as they are read; the rest is border)
        out.fill(cur[0], o, o + x0);
        this.fused(res, o + x0, o + x1, cur);
        x = x1;
        x0 = x1 = w;
      } else this.decode(res, this.lineAddr, this.bytes() + (ste && this.hscroll ? 8 : 0));
    }
    const px = this.pixels;
    while (x < w) {
      // to the next palette change, or the line's end
      let end = w;
      if (li < log.length) end = Math.min(w, Math.max(x, (log[li] - org) * cpc));
      if (end > x) {
        // the border before the picture, the picture, the border after it
        const b = cur[0];
        const a = Math.min(end, x0);
        if (x < a) { out.fill(b, o + x, o + a); x = a; }
        const e = Math.min(end, x1);
        if (x < e) {
          if (step === 1 << shift) {
            // (a pixel a column: the line's resolution is the frame's)
            for (let i = x - p0 + scroll, q = o + x, qe = o + e; q < qe; q++, i++) out[q] = cur[px[i]];
            x = e;
          } else for (; x < e; x++) out[o + x] = cur[px[(((x - p0) * step) >> shift) + scroll]];
        }
        if (x < end) { out.fill(b, o + x, o + end); x = end; }
      }
      if (li < log.length) { cur[log[li + 1]] = log[li + 3]; li += 4; }
    }
  }

  // the line's words from lineAddr made into colours (cur) at out[q .. qe), a pixel a column:
  // low resolution's groups of 4 planes, medium's of 2
  fused(res, q, qe, cur) {
    const mem = this.m.mem, mask = this.m.ramMask, out = this.fb;
    let a = this.lineAddr;
    if (res === 1) {
      for (; q < qe; a += 4) {
        for (let half = 0; half < 2 && q < qe; half++) {
          let v = SPREAD[mem[(a + half) & mask]] | (SPREAD[mem[(a + 2 + half) & mask]] << 1);
          const n = Math.min(8, qe - q);
          for (let i = 0; i < n; i++) { out[q++] = cur[v & 15]; v >>>= 4; }
        }
      }
      return;
    }
    for (; q < qe; a += 8) {
      for (let half = 0; half < 2 && q < qe; half++) {
        let v = SPREAD[mem[(a + half) & mask]] | (SPREAD[mem[(a + 2 + half) & mask]] << 1)
          | (SPREAD[mem[(a + 4 + half) & mask]] << 2) | (SPREAD[mem[(a + 6 + half) & mask]] << 3);
        const n = Math.min(8, qe - q);
        for (let i = 0; i < n; i++) { out[q++] = cur[v & 15]; v >>>= 4; }
      }
    }
  }

  // n bytes from addr as pixels' colour numbers in this.pixels: low resolution's groups of 4
  // planes (16 pixels a group), medium's of 2
  decode(res, addr, n) {
    const mem = this.m.mem, mask = this.m.ramMask, px = this.pixels;
    const planes = res === 1 ? 2 : 4;
    const groups = Math.min(Math.ceil(n / (planes * 2)), (px.length >> 4) - 1);
    let k = 0;
    for (let g = 0; g < groups; g++) {
      const a = addr + g * planes * 2;
      for (let half = 0; half < 2; half++) {
        let v = 0;
        for (let p = 0; p < planes; p++) v |= SPREAD[mem[(a + p * 2 + half) & mask]] << p;
        for (let i = 0; i < 8; i++) { px[k++] = v & 15; v >>>= 4; }
      }
    }
    px.fill(0, k, k + 16);
  }

  // a line of the monochrome monitor's frame
  drawMono(row) {
    const out = this.fb, w = this.width, o = row * w;
    const white = 0xffffffff, black = 0xff000000;
    if (this.deStart < 0) { out.fill(black, o, o + w); return; }
    const m = this.m, mem = m.mem, mask = m.ramMask;
    const one = this.pal[0] & 1 ? black : white, zero = this.pal[0] & 1 ? white : black;
    const scroll = m.ste ? this.hscroll : 0;
    const words = Math.min(41, (this.bytes() >> 1) + (scroll ? 1 : 0));
    const a0 = this.lineAddr;
    out.fill(black, o, o + w);
    for (let g = 0; g < words; g++) {
      const a = (a0 + g * 2) & mask;
      const word = (mem[a] << 8) | mem[a + 1];
      for (let b = 0; b < 16; b++) {
        const x = g * 16 + b - scroll;
        if (x >= 0 && x < 640) out[o + 32 + x] = (word >> (15 - b)) & 1 ? one : zero;
      }
    }
  }

  // the video counter now: during DE, where its words have been read to
  counterNow(now) {
    this.run(now);
    if (this.deStart >= 0 && this.deEnd < 0 && !this.counterWritten) {
      const c = now - this.lineStart - this.deStart;
      if (c > 0) return (this.lineAddr + Math.min(((GLUE.END_BLANK - this.deStart) >> 2) * 2, (c >> 2) * 2)) & 0x3ffffe;
    }
    return this.vcount;
  }

  // ---------------------------------------------------------------- registers
  setColour(i, v) {
    const ste = this.m.ste;
    v &= ste ? 0xfff : 0x777;
    this.pal[i] = v;
    const r = (v >> 8) & 15, g = (v >> 4) & 15, b = v & 15;
    const c = ste ? (n) => (((n & 7) << 1) | (n >> 3)) * 17 : (n) => Math.round((n & 7) * 255 / 7);
    this.rgba[i] = 0xff000000 | (c(b) << 16) | (c(g) << 8) | c(r);
  }

  // a palette register written at cycle now: logged for the line's drawing
  colourWrite(i, v, now) {
    const old = this.rgba[i];
    this.setColour(i, v);
    if (this.rgba[i] !== old) this.palLog.push(now - this.lineStart, i, old, this.rgba[i]);
  }

  // a byte of $FF8200-$FF82FF
  read(a, now) {
    const ste = this.m.ste;
    a &= 0xff;
    if (a >= 0x40 && a < 0x60) {
      const v = this.pal[(a - 0x40) >> 1];
      return a & 1 ? v & 0xff : v >> 8;
    }
    switch (a) {
      case 0x01: return (this.base >> 16) & 0x3f;
      case 0x03: return (this.base >> 8) & 0xff;
      case 0x05: return (this.counterNow(now) >> 16) & 0x3f;
      case 0x07: return (this.counterNow(now) >> 8) & 0xff;
      case 0x09: return this.counterNow(now) & 0xfe;
      case 0x0a: return this.sync & 3;
      case 0x0d: return ste ? this.base & 0xfe : 0;
      case 0x0f: return ste ? this.lineOffset : 0;
      case 0x60: return this.res & 3;
      case 0x64: return ste ? this.hscrollNoFetch : 0;
      case 0x65: return ste ? this.hscroll : 0;
    }
    return 0;
  }

  write(a, v, now) {
    const ste = this.m.ste;
    a &= 0xff;
    if (a >= 0x40 && a < 0x60) {
      // (a byte is written to the whole register: the 68000 puts it on both halves of the bus)
      this.colourWrite((a - 0x40) >> 1, (v << 8) | v, now);
      return;
    }
    switch (a) {
      case 0x01: this.base = ((v & 0x3f) << 16) | (this.base & 0xff00); return;
      case 0x03: this.base = (this.base & 0x3f0000) | (v << 8); return;
      case 0x05: if (ste) this.writeCounter((this.counterNow(now) & 0xffff) | ((v & 0x3f) << 16)); return;
      case 0x07: if (ste) this.writeCounter((this.counterNow(now) & 0x3f00ff) | (v << 8)); return;
      case 0x09: if (ste) this.writeCounter((this.counterNow(now) & 0x3fff00) | (v & 0xfe)); return;
      case 0x0a: if ((v & 3) !== this.sync) { this.syncLog.push(now - this.lineStart, this.sync, v & 3); this.sync = v & 3; } return;
      case 0x0d: if (ste) this.base = (this.base & 0x3fff00) | (v & 0xfe); return;
      case 0x0f: if (ste) this.lineOffset = v; return;
      case 0x60: if ((v & 3) !== this.res) { this.resLog.push(now - this.lineStart, this.res, v & 3); this.res = v & 3; } return;
      case 0x64: if (ste) this.hscrollNoFetch = v & 15; return;
      case 0x65: if (ste) this.hscroll = v & 15; return;
    }
  }

  // the STE's video counter written: where the next words are read from (during DE, the rest
  // of the line's are read from there on; the line drawn from its start)
  writeCounter(v) {
    this.vcount = v;
    if (this.deStart >= 0 && this.deEnd < 0) this.counterWritten = true;
  }

  // a whole palette register by word
  writeColourWord(a, v, now) { this.colourWrite(((a & 0xff) - 0x40) >> 1, v, now); }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      base: this.base, vcount: this.vcount, sync: this.sync, res: this.res, lineOffset: this.lineOffset, hscroll: this.hscroll,
      hscrollNoFetch: this.hscrollNoFetch, pal: Array.from(this.pal), line: this.line, lineStart: this.lineStart, frames: this.frames,
      vde: this.vde, width: this.width, height: this.height, mono: this.mono, frameHz: this.frameHz, fbFirst: this.fbFirst,
      lineCycles: this.lineCycles, lengthStage: this.lengthStage, vblDone: this.vblDone, startDone: this.startDone,
      deStart: this.deStart, deEnd: this.deEnd, endStage: this.endStage, timerBDone: this.timerBDone, lineAddr: this.lineAddr,
      counterWritten: this.counterWritten, wide: this.wide, wideHold: this.wideHold, cpc: this.cpc, origin: this.origin, left: this.left,
      topOpen: this.topOpen, bottomOpen: this.bottomOpen, leftOpen: this.leftOpen, rightOpen: this.rightOpen, displayLines: this.displayLines,
      resLog: this.resLog.slice(), syncLog: this.syncLog.slice(), palLog: this.palLog.slice(), fb: this.fb.slice(),
    };
  }

  loadState(s) {
    const { pal, fb, resLog, syncLog, palLog, ...rest } = s;
    Object.assign(this, rest);
    pal.forEach((v, i) => this.setColour(i, v));
    this.fb.set(fb.subarray(0, Math.min(fb.length, this.fb.length)));
    this.resLog = resLog ? resLog.slice() : [];
    this.syncLog = syncLog ? syncLog.slice() : [];
    this.palLog = palLog ? palLog.slice() : [];
    // (a state from before the GLUE was done to the cycle: the line goes on as if begun)
    if (this.lengthStage === undefined) {
      this.lengthStage = 2;
      this.startDone = true;
      this.deStart = -1; this.deEnd = -1; this.endStage = 3;
      this.timerBDone = true;
      this.lineAddr = this.vcount;
    }
    if (this.height === undefined) this.height = FB_LINES;
    if (this.cpc === undefined) { this.cpc = this.width === 768 ? 2 : 1; this.origin = ORIGIN; this.left = 32 * this.cpc; this.wide = false; this.wideHold = 0; }
    this.frameTiming = TIMING[this.frameHz];
    this.next = this.nextEvent();
  }
}

// a register's value at cycle c of the line: now's, with the writes after c taken back
// (log: [cycle, old, new] each)
function valueAt(log, now, c) {
  let v = now;
  for (let i = log.length - 3; i >= 0 && log[i] > c; i -= 3) v = log[i + 1];
  return v;
}
