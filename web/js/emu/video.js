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
// Drawn a line at a time: each line is drawn when its display ends (cycle 376 of a 50 Hz
// line), from the video counter and with the palette as they are then, so a palette changed
// between lines (rasters: Timer B, or the HBL) shows from the next line. The border round the
// picture is drawn in colour 0 as it is when each line is drawn.
//
// The picture (fb) is 384 x 276 in low resolution (768 x 276 in medium): 32 pixels of border
// either side, and lines 34 to 309 of a 50 Hz frame (29 lines of top border, 200 of picture, 47
// of bottom border). A 60 Hz frame's lines 5 to 262 are shown in the same place.
//
// Where the timings come from, and how sure they are (see README section 7): the line lengths,
// line counts and the first and last lines of the picture (63 and 263 at 50 Hz, 34 and 234 at
// 60 Hz) are those Hatari uses (its video.c) and the ST's documentation gives; DE from cycle 56
// to 376 at 50 Hz (52 to 372 at 60 Hz), Timer B's event 28 cycles after DE ends and the VBL
// 64 cycles into line 0 are Hatari's, unchecked here against a real ST. The borders open
// when the sync mode is 60 Hz at the end of line 33 (the top: the picture starts at line 34)
// or at the end of line 262 (the bottom: the picture goes on to line 310); this is right to the
// line, not to the cycle, which is enough for programs that switch in the usual places.
//
// High resolution (the SM124 monochrome monitor's 640 x 400): with the Shifter in resolution 2
// the GLUE makes the monochrome monitor's frame, 501 lines of 224 cycles (71.5 Hz, a line every
// 28 us), the picture on lines 34 to 433, DE for the first 160 cycles of a line (80 bytes).
// Its pixels are black and white: a 1 is black when bit 0 of colour 0 is set (TOS's black on
// white), white when it is clear. Its frame (fb) is 704 x 528, the picture in a black border of
// 32 pixels either side and 64 above and below (4:3, square pixels). These timings are the
// ones Hatari uses, unchecked here against a real ST. (A program that sets resolution 2 on a
// colour monitor gets the monochrome frame too: a real colour monitor would lose its sync.)
//
// The STE's: the screen's low byte ($FF820D, any even address), the video counter written
// ($FF8205/07/09), the line offset ($FF820F, words skipped at each line's end), the pixel
// scroll ($FF8265, with the extra 4 words fetched each line; $FF8264 without), and 4 bits a gun
// in the palette (the low bit of each kept in bit 3, 7, 11).

export const FB_LINES = 276;
const MONO_W = 704, MONO_H = 528, MONO_FIRST = -30;
const FIRST_FB_LINE_50 = 34;
const FIRST_FB_LINE_60 = 5;
const BORDER = 32; // low-resolution pixels of border either side

export const TIMING = {
  50: { lineCycles: 512, lines: 313, deStart: 56, deEnd: 376, first: 63, last: 263 },
  60: { lineCycles: 508, lines: 263, deStart: 52, deEnd: 372, first: 34, last: 234 },
  71: { lineCycles: 224, lines: 501, deStart: 0, deEnd: 160, first: 34, last: 434 },
};
const TIMERB_DELAY = 28;
const VBL_CYCLE = 64;
const BOTTOM_OPEN_END = 310;

export class Video {
  // machine: mem (RAM), ramMask, ste, and hbl(), vbl(), timerBEvent() to tell it of the
  // GLUE's signals
  constructor(machine) {
    this.m = machine;
    this.fb = new Uint32Array(MONO_W * MONO_H);
    this.pal = new Uint16Array(16);
    this.rgba = new Uint32Array(16);
    this.pixels = new Uint8Array(640 + 64); // a line's colour numbers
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
    this.line = 0; // the line of the frame now
    this.lineStart = now; // the cycle it began
    this.frames = 0;
    this.frameCompleted = 0;
    this.vde = false; // the picture's lines are being shown
    this.width = 384;
    this.height = FB_LINES;
    this.startFrame(now);
    this.beginLine(now);
  }

  // the frame's rate: 50 or 60 Hz from the sync mode, 71 (the monochrome monitor's) in high
  // resolution
  get hz() { return (this.res & 3) === 2 ? 71 : this.sync & 2 ? 50 : 60; }

  startFrame() {
    this.frameHz = this.hz;
    this.frameTiming = TIMING[this.frameHz];
    this.vcount = this.base;
    this.mono = this.frameHz === 71;
    this.width = this.mono ? MONO_W : this.res === 1 ? 768 : 384;
    this.height = this.mono ? MONO_H : FB_LINES;
    this.fbFirst = this.mono ? MONO_FIRST : this.frameHz === 50 ? FIRST_FB_LINE_50 : FIRST_FB_LINE_60;
    // (the monochrome frame's top rows come before its line 0: black)
    if (this.mono) this.fb.fill(0xff000000, 0, -MONO_FIRST * MONO_W);
    this.displayLines = 0;
    this.topOpen = false;
    this.bottomOpen = false;
  }

  // the line's events: VBL (line 0), the draw at DE's end, Timer B, the line's end
  beginLine(now) {
    const t = TIMING[this.hz];
    this.lineStart = now;
    this.lineCycles = t.lineCycles;
    this.deStart = t.deStart;
    this.deEnd = t.deEnd;
    this.lineDrawn = false;
    this.timerBDone = false;
    this.vblDone = this.line !== 0;
    this.m.hbl();
    this.next = this.nextEvent();
  }

  nextEvent() {
    const s = this.lineStart;
    if (!this.vblDone) return s + VBL_CYCLE;
    if (!this.lineDrawn) return s + this.deEnd;
    if (!this.timerBDone) return s + (this.m.mfp.aer & 8 ? this.deStart : this.deEnd) + TIMERB_DELAY;
    return s + this.lineCycles;
  }

  // the GLUE's events due by now
  run(now) {
    while (this.next <= now) {
      const s = this.lineStart;
      if (!this.vblDone && s + VBL_CYCLE <= now) {
        this.vblDone = true;
        this.m.vbl();
      } else if (!this.lineDrawn) {
        this.lineDrawn = true;
        this.drawLine();
      } else if (!this.timerBDone) {
        this.timerBDone = true;
        if (this.vde) this.m.timerBEvent();
      } else {
        this.endLine(s + this.lineCycles);
      }
      this.next = this.nextEvent();
    }
  }

  // the line's end: the GLUE's decisions for the next line, and the frame's end
  endLine(at) {
    const next = this.line + 1;
    const t = TIMING[this.hz];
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
    if (next >= this.frameTiming.lines) {
      this.line = 0;
      this.vde = false;
      this.frames++;
      this.frameCompleted = 1;
      // the frame just ended, for tools: its lines of picture and the borders opened
      this.lastFrame = { hz: this.frameHz, displayLines: this.displayLines, topOpen: this.topOpen, bottomOpen: this.bottomOpen };
      this.startFrame();
    } else this.line = next;
    this.beginLine(at);
  }

  // ---------------------------------------------------------------- drawing
  drawLine() {
    const row = this.line - this.fbFirst;
    const show = row >= 0 && row < this.height;
    if (this.mono) { this.drawMono(row, show); return; }
    if (!this.vde) {
      if (show) this.fb.fill(this.rgba[0], row * this.width, (row + 1) * this.width);
      return;
    }
    this.displayLines++;
    const m = this.m;
    const ste = m.ste;
    const scroll = ste ? (this.hscroll || this.hscrollNoFetch) : 0;
    const extra = ste && this.hscroll && this.res !== 2 ? 8 : 0;
    if (show) {
      const mem = m.mem, mask = m.ramMask;
      const px = this.pixels;
      const res = this.res & 3;
      const a0 = this.vcount;
      const word = (a) => { a &= mask; return (mem[a] << 8) | mem[a + 1]; };
      const out = this.fb, w = this.width, o = row * w;
      if (res === 1) {
        // medium: 2 planes, 640 pixels (+16 for the scroll)
        for (let g = 0; g < 41; g++) {
          const p0 = word(a0 + g * 4), p1 = word(a0 + g * 4 + 2);
          for (let b = 0; b < 16; b++) {
            const s = 15 - b;
            px[g * 16 + b] = ((p0 >> s) & 1) | (((p1 >> s) & 1) << 1);
          }
        }
        const border = this.rgba[0];
        if (w === 768) {
          out.fill(border, o, o + BORDER * 2);
          for (let x = 0; x < 640; x++) out[o + BORDER * 2 + x] = this.rgba[px[x + scroll]];
          out.fill(border, o + BORDER * 2 + 640, o + w);
        } else {
          out.fill(border, o, o + BORDER);
          for (let x = 0; x < 320; x++) out[o + BORDER + x] = this.rgba[px[x * 2 + scroll]];
          out.fill(border, o + BORDER + 320, o + w);
        }
      } else {
        // low: 4 planes, 320 pixels (+16 for the scroll)
        for (let g = 0; g < 21; g++) {
          const a = a0 + g * 8;
          const p0 = word(a), p1 = word(a + 2), p2 = word(a + 4), p3 = word(a + 6);
          for (let b = 0; b < 16; b++) {
            const s = 15 - b;
            px[g * 16 + b] = ((p0 >> s) & 1) | (((p1 >> s) & 1) << 1) | (((p2 >> s) & 1) << 2) | (((p3 >> s) & 1) << 3);
          }
        }
        const border = this.rgba[0];
        if (w === 768) {
          out.fill(border, o, o + BORDER * 2);
          for (let x = 0; x < 320; x++) { const c = this.rgba[px[x + scroll]]; out[o + BORDER * 2 + x * 2] = c; out[o + BORDER * 2 + x * 2 + 1] = c; }
          out.fill(border, o + BORDER * 2 + 640, o + w);
        } else {
          out.fill(border, o, o + BORDER);
          for (let x = 0; x < 320; x++) out[o + BORDER + x] = this.rgba[px[x + scroll]];
          out.fill(border, o + BORDER + 320, o + w);
        }
      }
    }
    this.vcount = (this.vcount + 160 + extra + (ste ? this.lineOffset * 2 : 0)) & 0x3ffffe;
  }

  // a line of the monochrome monitor's frame
  drawMono(row, show) {
    const out = this.fb, w = this.width, o = row * w;
    if (!this.vde) {
      if (show) out.fill(0xff000000, o, o + w);
      return;
    }
    this.displayLines++;
    const m = this.m, ste = m.ste;
    if (show) {
      const mem = m.mem, mask = m.ramMask;
      const white = 0xffffffff, black = 0xff000000;
      const one = this.pal[0] & 1 ? black : white, zero = this.pal[0] & 1 ? white : black;
      const scroll = ste ? this.hscroll : 0;
      const a0 = this.vcount;
      out.fill(black, o, o + 32);
      for (let g = 0; g < 41; g++) {
        const a = (a0 + g * 2) & mask;
        const word = (mem[a] << 8) | mem[a + 1];
        for (let b = 0; b < 16; b++) {
          const x = g * 16 + b - scroll;
          if (x >= 0 && x < 640) out[o + 32 + x] = (word >> (15 - b)) & 1 ? one : zero;
        }
      }
      out.fill(black, o + 32 + 640, o + w);
    }
    this.vcount = (this.vcount + 80 + (ste ? this.lineOffset * 2 + (this.hscroll ? 2 : 0) : 0)) & 0x3ffffe;
  }

  // the video counter now: during a line of the picture, where its words have been read to
  counterNow(now) {
    if (this.vde && !this.lineDrawn) {
      const c = now - this.lineStart - this.deStart;
      if (c > 0) return (this.vcount + Math.min(this.mono ? 80 : 160, (c >> 2) * 2)) & 0x3ffffe;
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
      this.setColour((a - 0x40) >> 1, (v << 8) | v);
      return;
    }
    switch (a) {
      case 0x01: this.base = ((v & 0x3f) << 16) | (this.base & (ste ? 0xff00 : 0xff00)); if (ste) this.base &= ~0xff; return;
      case 0x03: this.base = (this.base & 0x3f0000) | (v << 8); return;
      case 0x05: if (ste) this.vcount = (this.vcount & 0xffff) | ((v & 0x3f) << 16); return;
      case 0x07: if (ste) this.vcount = (this.vcount & 0x3f00ff) | (v << 8); return;
      case 0x09: if (ste) this.vcount = (this.vcount & 0x3fff00) | (v & 0xfe); return;
      case 0x0a: this.sync = v & 3; return;
      case 0x0d: if (ste) this.base = (this.base & 0x3fff00) | (v & 0xfe); return;
      case 0x0f: if (ste) this.lineOffset = v; return;
      case 0x60: this.res = v & 3; return;
      case 0x64: if (ste) this.hscrollNoFetch = v & 15; return;
      case 0x65: if (ste) this.hscroll = v & 15; return;
    }
  }

  // a whole palette register by word
  writeColourWord(a, v) { this.setColour(((a & 0xff) - 0x40) >> 1, v); }

  // ---------------------------------------------------------------- save states
  saveState() {
    return {
      base: this.base, vcount: this.vcount, sync: this.sync, res: this.res, lineOffset: this.lineOffset, hscroll: this.hscroll,
      hscrollNoFetch: this.hscrollNoFetch, pal: Array.from(this.pal), line: this.line, lineStart: this.lineStart, frames: this.frames,
      vde: this.vde, width: this.width, height: this.height, mono: this.mono, frameHz: this.frameHz, fbFirst: this.fbFirst, lineDrawn: this.lineDrawn,
      timerBDone: this.timerBDone, vblDone: this.vblDone, lineCycles: this.lineCycles, deStart: this.deStart, deEnd: this.deEnd,
      topOpen: this.topOpen, bottomOpen: this.bottomOpen, displayLines: this.displayLines, fb: this.fb.slice(),
    };
  }

  loadState(s) {
    const { pal, fb, ...rest } = s;
    Object.assign(this, rest);
    pal.forEach((v, i) => this.setColour(i, v));
    this.fb.set(fb.subarray(0, Math.min(fb.length, this.fb.length)));
    if (this.height === undefined) this.height = FB_LINES;
    this.frameTiming = TIMING[this.frameHz];
    this.next = this.nextEvent();
  }
}
