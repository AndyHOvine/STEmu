// The text console for STEmu's GEMDOS and BIOS: what a program prints drawn on the ST's screen,
// as TOS's VT52 emulator draws it, written for STEmu in 2026. GPL v2 or later, see LICENSE.
//
// Characters are 8 x 8 (font.js) in the screen memory TOS writes to (Logbase, $44E): 40 x 25
// in low resolution, 80 x 25 in medium, in the colours the escape codes choose (the text
// colour index 15 in low resolution and 3 in medium, on colour 0, as TOS starts them); 80 x 25
// of 8 x 16 in high resolution (the 8 x 8 font's rows doubled), black on white. The VT52
// codes TOS knows: ESC A B C D (cursor up, down, right, left), E (clear and home), H (home), I
// (up, scrolling down at the top), J (clear to the end of the screen), K (to the end of the
// line), L M (insert, delete a line), Y r c (to row r - 32, column c - 32), b c (text and
// background colours), d (clear to the start of the screen), e f (cursor shown, hidden), j k
// (save, restore the place), l (clear the line), o (to the start of the line), p q (reverse
// on, off), v w (wrap at the line's end on, off); and BS, LF (scrolling up at the bottom),
// CR, BEL (nothing) and TAB (to the next of every 8 columns).
//
// The cursor is drawn as TOS draws it: its cell inverted in the screen memory, taken away while
// something is printed and put back after, blinking (every 20 VBLs, unchecked) or steady. It is
// on when ESC e or Cursconf turn it on, and for a .TOS or .TTP program from the start (as the
// desktop starts those); off for a .PRG (a GEM program's screen is its own).

import { FONT8 } from './font.js';

export class Vt52 {
  // m: the machine (mem, video, ramSize)
  constructor(m) {
    this.m = m;
    this.reset();
  }

  reset() {
    this.x = 0; this.y = 0;
    this.fg = 15; this.bg = 0;
    this.reverse = false;
    this.wrap = true;
    this.esc = 0; // the escape sequence's bytes so far
    this.args = [];
    this.saved = { x: 0, y: 0 };
    this.cursor = false; // shown (ESC e, Cursconf 1)
    this.blink = true; // blinking, not steady (Cursconf 2, 3)
    this.rate = 20; // VBLs between the blinks (Cursconf 4)
    this.count = 0;
    this.drawn = null; // where the cursor's cell is inverted now: { x, y, base }
  }

  // the screen's shape now: planes, columns, the start of its memory
  get layout() {
    const res = this.m.video.res & 3;
    const mono = res === 2;
    const base = ((this.m.mem[0x44e] << 24) | (this.m.mem[0x44f] << 16) | (this.m.mem[0x450] << 8) | this.m.mem[0x451]) >>> 0;
    return { planes: mono ? 1 : res ? 2 : 4, cols: res ? 80 : 40, base, colours: mono ? 1 : res ? 3 : 15, cellH: mono ? 16 : 8, line: mono ? 80 : 160 };
  }

  // text: bytes (as a string of char codes); raw: every byte a character (Bconout's device 5)
  write(text, raw = false) {
    this.hideCursor();
    for (let i = 0; i < text.length; i++) this.put(text.charCodeAt(i) & 0xff, raw);
    this.count = 0;
    this.showCursor();
  }

  // ---------------------------------------------------------------- the cursor
  // its cell's bytes inverted (every plane), at a character place
  invert(x, y, base) {
    const L = this.layout, mem = this.m.mem;
    const step = L.planes * 2;
    const at = base + y * L.cellH * L.line + (x >> 1) * step + (x & 1);
    if (at + (L.cellH - 1) * L.line + step > this.m.ramSize) return;
    for (let r = 0; r < L.cellH; r++) for (let p = 0; p < L.planes; p++) mem[at + r * L.line + p * 2] ^= 0xff;
  }

  hideCursor() {
    if (!this.drawn) return;
    this.invert(this.drawn.x, this.drawn.y, this.drawn.base);
    this.drawn = null;
  }

  showCursor() {
    if (!this.cursor || this.drawn) return;
    const L = this.layout;
    const x = Math.min(this.x, L.cols - 1);
    this.drawn = { x, y: this.y, base: L.base };
    this.invert(x, this.y, L.base);
  }

  // each VBL: the blink
  tick() {
    if (!this.cursor || !this.blink) return;
    if (++this.count < this.rate) return;
    this.count = 0;
    if (this.drawn) this.hideCursor(); else this.showCursor();
  }

  // Cursconf: 0 hide, 1 show, 2 blink, 3 steady, 4 the blink's rate, 5 (the rate's answer)
  conf(mode, rate) {
    switch (mode) {
      case 0: this.hideCursor(); this.cursor = false; break;
      case 1: this.cursor = true; this.showCursor(); break;
      case 2: this.blink = true; break;
      case 3: this.blink = false; this.showCursor(); break;
      case 4: this.rate = Math.max(1, rate & 0xff); break;
      case 5: return this.rate;
    }
    return 0;
  }

  put(c, raw) {
    const L = this.layout;
    if (raw) { this.glyph(c, L); return; }
    if (this.esc) { this.escape(c, L); return; }
    switch (c) {
      case 27: this.esc = 1; this.args = []; return;
      case 7: return;
      case 8: if (this.x > 0) this.x--; return;
      case 9: this.x = Math.min(L.cols - 1, (this.x + 8) & ~7); return;
      case 10: case 11: case 12: this.lineFeed(L); return;
      case 13: this.x = 0; return;
    }
    if (c < 32) return;
    this.glyph(c, L);
  }

  glyph(c, L) {
    if (this.x >= L.cols) {
      if (!this.wrap) { this.x = L.cols - 1; } else { this.x = 0; this.lineFeed(L); }
    }
    this.draw(this.x, this.y, c, L);
    this.x++;
  }

  lineFeed(L) {
    if (this.y < 24) { this.y++; return; }
    this.scroll(L, 0, 1);
  }

  // the lines from row `from` moved up a row (dir 1) or down (dir -1), the freed row cleared
  scroll(L, from, dir) {
    const mem = this.m.mem, rowBytes = L.cellH * L.line, end = L.base + 25 * rowBytes;
    if (end > this.m.ramSize) return;
    if (dir > 0) {
      mem.copyWithin(L.base + from * rowBytes, L.base + (from + 1) * rowBytes, end);
      this.clearRows(L, 24, 25);
    } else {
      mem.copyWithin(L.base + (from + 1) * rowBytes, L.base + from * rowBytes, end - rowBytes);
      this.clearRows(L, from, from + 1);
    }
  }

  clearRows(L, from, to) {
    for (let r = from; r < to; r++) for (let x = 0; x < L.cols; x++) this.draw(x, r, 32, L, true);
  }

  clearCells(L, row, from, to) {
    for (let x = from; x < to; x++) this.draw(x, row, 32, L, true);
  }

  // a character cell: each plane's byte the glyph's row where the text colour has the bit,
  // its inverse where the background has it
  draw(x, y, c, L, blank = false) {
    const mem = this.m.mem;
    let fg = this.fg & L.colours, bg = this.bg & L.colours;
    if (this.reverse && !blank) [fg, bg] = [bg, fg];
    if (blank) fg = bg;
    const step = L.planes * 2;
    const at = L.base + y * L.cellH * L.line + (x >> 1) * step + (x & 1);
    if (at + (L.cellH - 1) * L.line + step > this.m.ramSize) return;
    const tall = L.cellH === 16 ? 1 : 0;
    for (let row = 0; row < L.cellH; row++) {
      const bits = FONT8[c * 8 + (row >> tall)];
      const a = at + row * L.line;
      for (let p = 0; p < L.planes; p++) {
        const on = (fg >> p) & 1, off = (bg >> p) & 1;
        mem[a + p * 2] = (on ? bits : 0) | (off ? ~bits & 0xff : 0);
      }
    }
  }

  escape(c, L) {
    // ESC Y r c, ESC b n and ESC c n take arguments
    if (this.esc === 2) {
      this.args.push(c);
      const op = this.args[0];
      if (op === 0x59 && this.args.length < 3) return;
      this.esc = 0;
      if (op === 0x59) {
        this.y = Math.max(0, Math.min(24, this.args[1] - 32));
        this.x = Math.max(0, Math.min(L.cols - 1, this.args[2] - 32));
      } else if (op === 0x62) this.fg = c & 15;
      else if (op === 0x63) this.bg = c & 15;
      return;
    }
    if (c === 0x59 || c === 0x62 || c === 0x63) { this.esc = 2; this.args = [c]; return; }
    this.esc = 0;
    switch (String.fromCharCode(c)) {
      case 'A': if (this.y > 0) this.y--; break;
      case 'B': if (this.y < 24) this.y++; break;
      case 'C': if (this.x < L.cols - 1) this.x++; break;
      case 'D': if (this.x > 0) this.x--; break;
      case 'E': this.clearRows(L, 0, 25); this.x = 0; this.y = 0; break;
      case 'H': this.x = 0; this.y = 0; break;
      case 'I': if (this.y > 0) this.y--; else this.scroll(L, 0, -1); break;
      case 'J': this.clearCells(L, this.y, this.x, L.cols); this.clearRows(L, this.y + 1, 25); break;
      case 'K': this.clearCells(L, this.y, this.x, L.cols); break;
      case 'L': this.scroll(L, this.y, -1); this.x = 0; break;
      case 'M': {
        // the line deleted: those below move up
        const mem = this.m.mem, rowBytes = L.cellH * L.line, end = L.base + 25 * rowBytes;
        if (end <= this.m.ramSize) { mem.copyWithin(L.base + this.y * rowBytes, L.base + (this.y + 1) * rowBytes, end); this.clearRows(L, 24, 25); }
        this.x = 0;
        break;
      }
      case 'd': this.clearRows(L, 0, this.y); this.clearCells(L, this.y, 0, this.x + 1); break;
      case 'e': this.cursor = true; break;
      case 'f': this.hideCursor(); this.cursor = false; break;
      case 'j': this.saved = { x: this.x, y: this.y }; break;
      case 'k': this.x = this.saved.x; this.y = this.saved.y; break;
      case 'l': this.clearCells(L, this.y, 0, L.cols); this.x = 0; break;
      case 'o': this.clearCells(L, this.y, 0, this.x + 1); break;
      case 'p': this.reverse = true; break;
      case 'q': this.reverse = false; break;
      case 'v': this.wrap = true; break;
      case 'w': this.wrap = false; break;
    }
  }

  saveState() {
    return {
      x: this.x, y: this.y, fg: this.fg, bg: this.bg, reverse: this.reverse, wrap: this.wrap, esc: this.esc, args: this.args.slice(), saved: { ...this.saved },
      cursor: this.cursor, blink: this.blink, rate: this.rate, count: this.count, drawn: this.drawn && { ...this.drawn },
    };
  }

  loadState(s) { Object.assign(this, { blink: true, rate: 20, count: 0, drawn: null }, s, { args: s.args.slice(), saved: { ...s.saved } }); }
}
