// The Mega ST's and Mega STE's real-time clock (a Ricoh RP5C15 at $FFFC21-$FFFC3F, the odd
// bytes) for STEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// Sixteen 4-bit registers. Bank 0 (the mode register's bit 0 clear): the time as digits, seconds
// (0, 1), minutes (2, 3), hours (4, 5), the day of the week (6), the day (7, 8), the month (9,
// 10), the year since 1980 (11, 12). Bank 1: the alarm and the clock output (kept, not used),
// 12 or 24 hours (10), the leap year counter (11). 13 is the mode register (bit 0 the bank, bit
// 2 the alarm, bit 3 the timer running), 14 the test register, 15 the reset. Reads give the 4
// bits (the machine puts $F in the high half). The time runs with the machine's own (its start
// time and the time since); digits written set it, once they are all in.

export class Rtc {
  // m: the machine (startTime, hz)
  constructor(m) {
    this.m = m;
    this.reset();
  }

  reset() {
    this.bank1 = new Uint8Array(13);
    this.bank1[10] = 1; // 24 hours
    this.mode = 0x08;
    this.offset = 0; // milliseconds the clock was set away from the machine's time
    this.edit = null; // digits being written
  }

  date(now) { return new Date(this.m.startTime.getTime() + now / this.m.hz * 1000 + this.offset); }

  digits(d) {
    const y = Math.max(0, d.getFullYear() - 1980), mo = d.getMonth() + 1, day = d.getDate();
    const h = d.getHours(), mi = d.getMinutes(), s = d.getSeconds();
    return [s % 10, (s / 10) | 0, mi % 10, (mi / 10) | 0, h % 10, (h / 10) | 0, d.getDay(), day % 10, (day / 10) | 0, mo % 10, (mo / 10) | 0, y % 10, ((y / 10) | 0) % 10];
  }

  // the digits written made the clock's time
  commit(now) {
    if (!this.edit) return;
    const e = this.edit;
    this.edit = null;
    const n = (lo, hi) => e[lo] + e[hi] * 10;
    const set = new Date(1980 + n(11, 12), n(9, 10) - 1, n(7, 8), n(4, 5), n(2, 3), n(0, 1));
    if (!Number.isNaN(set.getTime())) this.offset += set.getTime() - this.date(now).getTime();
  }

  read(r, now) {
    if (r === 13) return this.mode;
    if (r > 13) return 0;
    if (this.mode & 1) return this.bank1[r];
    this.commit(now);
    return this.digits(this.date(now))[r];
  }

  write(r, v, now) {
    v &= 15;
    if (r === 13) { this.mode = v; if (v & 8) this.commit(now); return; }
    if (r === 15) { if (v & 1) this.bank1.fill(0, 0, 10); return; }
    if (r === 14) return;
    if (this.mode & 1) { this.bank1[r] = v; return; }
    if (!this.edit) this.edit = this.digits(this.date(now));
    this.edit[r] = v;
  }

  saveState() { return { bank1: Array.from(this.bank1), mode: this.mode, offset: this.offset, edit: this.edit }; }
  loadState(s) { this.bank1.set(s.bank1); this.mode = s.mode; this.offset = s.offset; this.edit = s.edit; }
}
