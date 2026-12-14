// The ST's floppy disk controller (a WD1772) and the DMA chip in front of it, for STEmu, written
// for it in 2026. GPL v2 or later, see LICENSE.
//
// The CPU sees them at $FF8604-$FF860D. $FF8606 written is the DMA's mode: bit 1 and 2 choose
// the WD1772's register (A0, A1: status or command, track, sector, data), bit 3 the hard disk's
// controller (ACSI: nothing answers here), bit 4 the DMA's sector count instead, bit 8 the
// direction (0 disk to memory, 1 memory to disk; changing it empties the DMA and clears its
// count and error). $FF8606 read is the DMA's status (bit 0 no error, bit 1 the sector count not
// 0, bit 2 the WD1772's data request). $FF8604 is the register chosen. $FF8609, $FF860B,
// $FF860D are the DMA's address (high, middle, low), counted on as it moves the data.
//
// The WD1772's commands: type I restore, seek, step, step in and out (the head moved at the step
// rate, the track register updated, the track verified from an ID field if asked); type II read
// and write sector(s); type III read address, read track, write track (formatting); type IV
// force interrupt. The motor turns on with a command and waits 6 turns of the disk to spin up
// (unless the command's h bit says not to), and turns off after 9 turns without a command. The
// status register's bits are the chip's: motor on, write protect, spin-up done or record type,
// seek error or record not found, CRC error, track 0 or lost data, index or data request, busy.
// The end of a command (INTRQ) is the MFP's GPIP 5, low while it is set (reading the status or
// writing a command clears it).
//
// Drive select and side come from the YM2149's port A (register 14): bit 0 the side (0: side
// 1), bit 1 drive A and bit 2 drive B, each selected when 0. Drive B is there when the machine
// has 2 drives (the default). No drive selected, or no drive: no index pulses, no track 0, so a
// command waits as on a real ST until TOS gives up (restore fails after 255 steps).
//
// The disk turns at 300 rpm (200 ms a turn, 6250 bytes a track at 250 kbit/s, 32 us a byte);
// each track of an .st or .msa image is laid out as a standard 9 (10, 11) sector track: gap,
// then each sector's ID field and data field with their gaps, so a sector comes under the head
// when it would, and read track gives the bytes a real disk would (with the CRCs). Write track
// takes the bytes TOS formats with ($F5 a sync $A1, $F6 $C2, $F7 the CRC) and keeps the sectors
// it finds (numbered from 1, 512 bytes) in the image, growing it to more tracks or sides if
// the format asks. Writes go into the image (its `data`), and `onWrite(drive)` is told.
//
// fastDisk: the disk turns, the head steps and the motor spins up 20 times as fast, so a disk
// loads quickly in tests (the default in Node); everything else is as above.
//
// The DMA moves bytes to and from memory in 16-byte bursts, as the chip's FIFO does: whole
// sectors here, the address counted on at each sector's end (not byte by byte within it), and
// read address's 6 bytes (fewer than 16) stay in the FIFO.

const TRACK_BYTES = 6250;
const STEP_MS = [6, 12, 2, 3];
const SETTLE_MS = 15;
const SPINUP_TURNS = 6;
const MOTOR_OFF_TURNS = 9;
const RNF_TURNS = 5;
const INDEX_FRACTION = 0.02; // the index pulse: 4 ms of each turn

// the status bits
const BUSY = 1, INDEX = 2, DRQ = 2, TRACK0 = 4, LOST = 4, CRC = 8, RNF = 16, SPINUP = 32, WPROT = 64, MOTOR = 128;

export function crc16(bytes, crc = 0xffff) {
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

// a track's layout: where each sector's ID and data are, in bytes from the index
export function trackLayout(spt) {
  const bytes = spt > 11 ? TRACK_BYTES * 2 : TRACK_BYTES;
  const gap1 = spt >= 11 ? 10 : 60;
  const gap2 = spt >= 11 ? 12 : 22;
  const rec = 12 + 3 + 1 + 4 + 2 + gap2 + 12 + 3 + 1 + 512 + 2;
  const gap3 = Math.max(1, Math.min(40, Math.floor((bytes - gap1 - 16) / spt) - rec));
  const sectors = [];
  let p = gap1;
  for (let s = 1; s <= spt; s++) {
    const id = p + 12; // the ID field's first $A1
    const data = id + 3 + 1 + 4 + 2 + gap2 + 12; // the data field's first $A1
    sectors.push({ sector: s, id, data, end: data + 3 + 1 + 512 + 2 });
    p += rec + gap3;
  }
  return { bytes, gap1, gap2, gap3, sectors };
}

class Drive {
  constructor(present) {
    this.present = present;
    this.disk = null;
    this.head = 0; // the track the head is on
    this.changeAt = -Infinity; // a disk put in or taken out then (the write-protect sensor's flicker)
    this.changeEnd = -Infinity;
  }
}

export class Fdc {
  // m: the machine (cpu.cycles, hz, sound.regs for port A, dmaByte and dmaPutByte for memory,
  // fdcIrq(level) for GPIP 5, reschedule)
  constructor(m, { drives = 2, fast = false } = {}) {
    this.m = m;
    this.drives = [new Drive(true), new Drive(drives > 1)];
    this.setFast(fast);
    this.onWrite = null; // (drive): a write went into its disk's image
    this.reset(0);
  }

  setFast(fast) {
    this.fast = !!fast;
    const k = this.fast ? 20 : 1;
    const hz = this.m.hz;
    this.turn = 0.2 * hz / k;
    this.ms = hz / 1000 / k;
  }

  reset(now) {
    // the DMA
    this.mode = 0;
    this.addr = 0;
    this.count = 0;
    this.dmaError = false;
    // the WD1772
    this.status = 0;
    this.track = 0;
    this.sector = 1;
    this.data = 0;
    this.cmd = 0;
    this.type = 1;
    this.busy = false;
    this.irq = false;
    this.dir = 1; // the last step's direction (1 in, -1 out)
    this.motorOn = false;
    this.motorOff = Infinity; // the motor stops then
    this.spinUpAt = 0;
    this.phase = null; // what the command does at `next`
    this.next = Infinity;
    this.ctx = null;
    this.now = now;
    this.m.fdcIrq(false);
  }

  // ---------------------------------------------------------------- drives
  get selected() {
    const pa = this.m.sound.regs[14];
    if (!(pa & 2)) return this.drives[0].present ? this.drives[0] : null;
    if (!(pa & 4)) return this.drives[1].present ? this.drives[1] : null;
    return null;
  }

  get side() { return (this.m.sound.regs[14] & 1) ^ 1; }

  // a disk put in (or taken out: null); swap: while the machine runs (the write-protect
  // sensor flickers as it goes in), not before it is switched on
  insert(n, disk, now, swap = true) {
    const d = this.drives[n & 1];
    d.disk = disk;
    if (swap) { d.changeAt = now; d.changeEnd = now + 0.3 * this.m.hz; } else d.changeEnd = -Infinity;
  }

  // the write-protect sensor: on with no disk; while a disk goes in or out it flickers (off,
  // then on), so TOS sees the change
  writeProtected(d, now) {
    if (now < d.changeEnd) return now < d.changeAt + 0.1 * this.m.hz ? false : true;
    return !d.disk || !!d.disk.writeProtect;
  }

  // the index pulse now, on the selected drive (none without a disk turning)
  indexNow(now) {
    const d = this.selected;
    if (!d || !d.disk || !this.motorRunning(now)) return false;
    return (now % this.turn) < this.turn * INDEX_FRACTION;
  }

  motorRunning(now) { return this.motorOn && now < this.motorOff; }

  // the time from `now` until a byte position of the track comes under the head
  untilByte(pos, bytes, now) {
    const at = (now % this.turn) / this.turn * bytes;
    let d = pos - at;
    if (d < 0) d += bytes;
    return d / bytes * this.turn;
  }

  byteTime(bytes) { return this.turn / bytes; }

  // ---------------------------------------------------------------- the registers
  read(a, now) {
    this.update(now);
    if ((a & 0xff) === 0x06) return this.dmaStatus();
    if ((a & 0xff) === 0x04) {
      if (this.mode & 0x10) return this.count;
      if (this.mode & 0x08) return 0xff; // (the hard disk's controller: none)
      switch ((this.mode >> 1) & 3) {
        case 0: return this.readStatus(now);
        case 1: return this.track;
        case 2: return this.sector;
        default: return this.data;
      }
    }
    if ((a & 0xff) === 0x08) return (this.addr >> 16) & 0xff;
    if ((a & 0xff) === 0x0a) return (this.addr >> 8) & 0xff;
    if ((a & 0xff) === 0x0c) return this.addr & 0xff;
    if ((a & 0xff) === 0x0e) return this.density || 0;
    return 0xffff;
  }

  // a word register written
  writeWord(a, v, now) {
    this.update(now);
    const r = a & 0xff;
    if (r === 0x06) {
      // the mode; the direction changed empties the DMA
      if ((v ^ this.mode) & 0x100) { this.count = 0; this.dmaError = false; }
      this.mode = v & 0x1ff;
      return;
    }
    if (r === 0x04) {
      v &= 0xff;
      if (this.mode & 0x10) { this.count = v; return; }
      if (this.mode & 0x08) return; // (no hard disk)
      switch ((this.mode >> 1) & 3) {
        case 0: this.command(v, now); return;
        case 1: if (!this.busy) this.track = v; return;
        case 2: if (!this.busy) this.sector = v; return;
        default: this.data = v; return;
      }
    }
    if (r >= 0x08) this.writeByte(a | 1, v & 0xff, now);
  }

  // a byte written: the DMA's address (its odd bytes), or half of a word register
  writeByte(a, v, now) {
    const r = a & 0xff;
    if (r === 0x09) this.addr = (this.addr & 0x00ffff) | ((v & 0x3f) << 16);
    else if (r === 0x0b) this.addr = (this.addr & 0x3f00ff) | (v << 8);
    else if (r === 0x0d) this.addr = (this.addr & 0x3fff00) | (v & 0xfe);
    else if (r === 0x0f) this.density = v & 3;
    else if (r === 0x06) this.writeWord(0x06, ((v & 1) << 8) | (this.mode & 0xff), now); // (the mode's high byte: its direction)
    else if (r === 0x05 || r === 0x07) this.writeWord(r - 1, (r === 0x07 ? this.mode & 0x100 : 0) | v, now);
  }

  dmaStatus() {
    return 0xfff8 | (this.dmaError ? 0 : 1) | (this.count ? 2 : 0) | (this.status & DRQ && this.type !== 1 ? 4 : 0);
  }

  // the status register: reading it clears INTRQ (but not one forced by $D8)
  readStatus(now) {
    if ((this.cmd & 0xfc) !== 0xd8) this.setIrq(false);
    const d = this.selected;
    let s = this.status & (BUSY | RNF | CRC);
    if (this.motorRunning(now)) s |= MOTOR;
    if (this.type === 1) {
      if (this.motorRunning(now) && now >= this.spinUpAt) s |= SPINUP;
      if (d && d.head === 0) s |= TRACK0;
      if (this.indexNow(now)) s |= INDEX;
      if (!d || this.writeProtected(d, now)) s |= WPROT;
    } else s |= this.status & (WPROT | SPINUP | LOST | DRQ);
    return s;
  }

  setIrq(on) {
    if (on === this.irq) return;
    this.irq = on;
    this.m.fdcIrq(on);
  }

  // ---------------------------------------------------------------- commands
  command(v, now) {
    if ((v & 0xf0) === 0xd0) { this.forceInterrupt(v, now); return; }
    if (this.busy) return; // (the chip ignores another command while busy)
    this.setIrq(false);
    this.cmd = v;
    this.busy = true;
    this.type = v & 0x80 ? (v & 0x40 ? 3 : 2) : 1;
    this.status = BUSY;
    // the motor: on, and spun up after 6 turns unless h (bit 3) says it already is
    let t = now;
    if (!this.motorRunning(now)) {
      this.motorOn = true;
      if (!(v & 8)) t += this.untilIndex(now) + (SPINUP_TURNS - 1) * this.turn;
      this.spinUpAt = t;
    }
    this.motorOff = Infinity;
    if (this.type === 1) this.typeOne(v, t);
    else if (this.type === 2) this.typeTwo(v, t);
    else this.typeThree(v, t);
  }

  untilIndex(now) {
    const r = now % this.turn;
    return r === 0 ? 0 : this.turn - r;
  }

  at(t, phase) {
    this.phase = phase;
    this.next = t;
    this.m.reschedule(t);
  }

  // the command over: INTRQ (unless forced off), the motor to stop after 9 turns
  done(now, bits = 0) {
    this.status = (this.status & ~BUSY & ~DRQ) | bits;
    this.busy = false;
    this.phase = null;
    this.next = Infinity;
    this.motorOff = now + MOTOR_OFF_TURNS * this.turn + this.untilIndex(now);
    this.setIrq(true);
  }

  typeOne(v, t) {
    const d = this.selected;
    const rate = STEP_MS[v & 3] * this.ms;
    let steps = 0;
    let fail = false;
    const op = v >> 4;
    if (op === 0) {
      // restore: out until track 0 (255 steps at most)
      if (d) { steps = d.head; d.head = 0; this.track = 0; } else { steps = 255; fail = true; }
      this.dir = -1;
    } else if (op === 1) {
      // seek: to the data register's track
      const to = this.data;
      const n = to - this.track;
      this.dir = n >= 0 ? 1 : -1;
      steps = Math.abs(n);
      this.track = to;
      if (d) d.head = Math.max(0, Math.min(85, d.head + n));
    } else {
      // step (the same way again), step in, step out; u (bit 4) updates the track register
      if (op >= 4) this.dir = op >= 6 ? -1 : 1;
      steps = 1;
      if (v & 0x10) this.track = (this.track + this.dir) & 0xff;
      if (d) d.head = Math.max(0, Math.min(85, d.head + this.dir));
    }
    t += steps * rate;
    if (fail) { this.at(t, () => this.done(this.next, RNF)); return; }
    if (v & 4) {
      // verify: an ID field of this track under the head
      t += SETTLE_MS * this.ms;
      this.at(t, () => {
        const now = this.next;
        const found = this.findId(now, (id) => id.track === this.track);
        if (!found) this.at(now + RNF_TURNS * this.turn, () => this.done(this.next, RNF));
        else if (found.wait === Infinity) this.at(Infinity, null);
        else this.at(now + found.wait + 10 * this.byteTime(found.bytes), () => this.done(this.next));
      });
    } else this.at(t, () => this.done(this.next));
  }

  // the next ID field under the head that `want` accepts: { id: { track, side, sector, size },
  // wait (until its end), bytes (the track's) }; wait Infinity with no disk turning (no index
  // pulses: the chip waits for ever); null if this track has none
  findId(now, want) {
    const d = this.selected;
    if (!d || !d.disk) return { wait: Infinity };
    const disk = d.disk, side = this.side;
    if (d.head >= disk.tracks || side >= disk.sides) return null;
    const lay = trackLayout(disk.spt);
    let best = null;
    for (const s of lay.sectors) {
      const id = { track: d.head, side, sector: s.sector, size: 2 };
      if (!want(id)) continue;
      const wait = this.untilByte(s.id, lay.bytes, now) + 10 * this.byteTime(lay.bytes);
      if (!best || wait < best.wait) best = { id, wait, s, bytes: lay.bytes };
    }
    return best;
  }

  typeTwo(v, t) {
    const d = this.selected;
    const write = !!(v & 0x20);
    if (v & 4) t += SETTLE_MS * this.ms;
    if (write && d && this.writeProtected(d, t)) { this.at(t, () => this.done(this.next, WPROT)); return; }
    const sectorStep = () => {
      const now = this.next;
      const found = this.findId(now, (id) => id.track === this.track && id.sector === this.sector);
      if (!found) { this.at(now + RNF_TURNS * this.turn, () => this.done(this.next, RNF)); return; }
      if (found.wait === Infinity) { this.at(Infinity, null); return; }
      // the data field: 512 bytes after the ID, then the CRC
      const end = now + found.wait + this.byteTime(found.bytes) * (found.s.end - found.s.id - 10);
      this.at(end, () => {
        const disk = this.selected?.disk;
        const o = disk ? disk.offset(found.id.track, found.id.side, found.id.sector) : -1;
        let lost = false;
        if (o >= 0) {
          if (write) {
            const bytes = this.dmaRead(512);
            if (!bytes) lost = true;
            else { disk.data.set(bytes, o); this.wrote(); }
          } else if (!this.dmaWrite(disk.data.subarray(o, o + 512))) lost = true;
        }
        if (v & 0x10) {
          // multiple sectors: on to the next, until one isn't found
          this.sector = (this.sector + 1) & 0xff;
          sectorStep();
          if (lost) this.status |= LOST;
          return;
        }
        this.done(this.next, lost ? LOST : 0);
      });
    };
    this.at(t, sectorStep);
  }

  typeThree(v, t) {
    const d = this.selected;
    const op = (v >> 4) & 0xf;
    if (v & 4) t += SETTLE_MS * this.ms;
    if (op === 0xc) {
      // read address: the next ID field's 6 bytes (to the DMA's FIFO); its track to the sector register
      this.at(t, () => {
        const now = this.next;
        const found = this.findId(now, () => true);
        if (!found) { this.at(now + RNF_TURNS * this.turn, () => this.done(this.next, RNF)); return; }
        if (found.wait === Infinity) { this.at(Infinity, null); return; }
        this.at(now + found.wait, () => { this.sector = found.id.track; this.done(this.next); });
      });
      return;
    }
    if (op === 0xf && d && this.writeProtected(d, t)) { this.at(t, () => this.done(this.next, WPROT)); return; }
    // read track and write track start at the index pulse and last one turn
    this.at(t, () => {
      const now = this.next;
      const dd = this.selected;
      if (!dd || !dd.disk) { this.at(Infinity, null); return; }
      const start = now + this.untilIndex(now);
      this.at(start + this.turn, () => {
        const disk = this.selected?.disk;
        if (!disk) { this.done(this.next); return; }
        const lay = trackLayout(disk.spt);
        if (op === 0xe) {
          const raw = this.rawTrack(disk, this.selected.head, this.side);
          const ok = this.dmaWrite(raw.subarray(0, raw.length & ~15), true);
          this.done(this.next, ok ? 0 : LOST);
        } else {
          const bytes = this.dmaRead(lay.bytes, true);
          if (bytes) this.formatTrack(disk, this.selected.head, this.side, bytes);
          this.done(this.next, bytes && bytes.length >= lay.bytes ? 0 : LOST);
        }
      });
    });
  }

  forceInterrupt(v, now) {
    if (this.busy) {
      this.busy = false;
      this.status &= ~(BUSY | DRQ);
      this.phase = null;
      this.next = Infinity;
      this.motorOff = now + MOTOR_OFF_TURNS * this.turn;
    } else {
      this.type = 1;
      this.status &= ~(RNF | CRC);
    }
    this.cmd = v;
    // $D8: an interrupt at once; $D4: at the next index pulse (taken as at once); $D0: none
    if (v & 0x0c) this.setIrq(true); else this.setIrq(false);
  }

  // what is due by now
  update(now) {
    this.now = now;
    while (this.next <= now && this.phase) {
      const p = this.phase;
      this.phase = null;
      p();
    }
  }

  run(now) { this.update(now); }

  wrote() {
    const d = this.selected;
    if (d && d.disk) d.disk.dirty = true;
    if (this.onWrite) this.onWrite(this.drives.indexOf(d));
  }

  // ---------------------------------------------------------------- the DMA
  // bytes from the disk into memory, a sector (512 bytes) of the sector count at a time; partial
  // bursts (under 16 bytes) stay in the FIFO. False if the DMA wasn't taking them.
  dmaWrite(bytes, raw = false) {
    if (this.mode & 0x100) return false;
    let i = 0;
    while (i < bytes.length) {
      if (!this.count) return false;
      const n = Math.min(512, bytes.length - i);
      for (let j = 0; j < (n & ~15); j++) this.m.dmaPutByte(this.addr + j, bytes[i + j]);
      this.addr = (this.addr + (n & ~15)) & 0x3fffff;
      i += n;
      if (n === 512 || !raw) this.count = (this.count - 1) & 0xff;
    }
    return true;
  }

  // bytes from memory for the disk (n of them, as many as the sector count gives); null if none
  dmaRead(n, partial = false) {
    if (!(this.mode & 0x100)) return null;
    const out = [];
    while (out.length < n) {
      if (!this.count) break;
      const k = Math.min(512, n - out.length);
      for (let j = 0; j < k; j++) out.push(this.m.dmaByte(this.addr + j));
      this.addr = (this.addr + 512) & 0x3fffff;
      this.count = (this.count - 1) & 0xff;
    }
    if (out.length < n && !partial) return null;
    return out.length ? Uint8Array.from(out) : null;
  }

  // ---------------------------------------------------------------- tracks
  // the bytes read track gives for a track of an image: gaps, IDs, data, CRCs
  rawTrack(disk, track, side) {
    const lay = trackLayout(disk.spt);
    const out = new Uint8Array(lay.bytes).fill(0x4e);
    if (track >= disk.tracks || side >= disk.sides) {
      // unformatted: noise
      let x = track * 31 + side;
      for (let i = 0; i < out.length; i++) { x = (x * 1103515245 + 12345) >>> 0; out[i] = x >>> 24; }
      return out;
    }
    for (const s of lay.sectors) {
      out.fill(0, s.id - 12, s.id);
      const id = [0xa1, 0xa1, 0xa1, 0xfe, track, side, s.sector, 2];
      const c = crc16(id);
      out.set(id, s.id);
      out[s.id + 8] = c >> 8; out[s.id + 9] = c & 0xff;
      out.fill(0, s.data - 12, s.data);
      const o = disk.offset(track, side, s.sector);
      const body = o >= 0 ? disk.data.subarray(o, o + 512) : new Uint8Array(512);
      out.set([0xa1, 0xa1, 0xa1, 0xfb], s.data);
      out.set(body, s.data + 4);
      const dc = crc16(body, crc16([0xa1, 0xa1, 0xa1, 0xfb]));
      out[s.data + 516] = dc >> 8; out[s.data + 517] = dc & 0xff;
    }
    return out;
  }

  // the bytes write track was given: the sectors found in them kept in the image
  formatTrack(disk, track, side, bytes) {
    // what the chip writes: $F5 a sync $A1, $F6 $C2, $F7 two CRC bytes
    const out = [];
    for (const b of bytes) {
      if (b === 0xf5) out.push(0xa1);
      else if (b === 0xf6) out.push(0xc2);
      else if (b === 0xf7) out.push(0, 0);
      else out.push(b);
    }
    const found = [];
    for (let i = 0; i + 7 < out.length; i++) {
      if (out[i] !== 0xa1 || out[i + 1] !== 0xfe) continue;
      const sector = out[i + 4], size = out[i + 5];
      // its data field: the next $A1 $FB (or $F8, deleted) within the gap
      for (let j = i + 8; j < Math.min(out.length - 1, i + 80); j++) {
        if (out[j] === 0xa1 && (out[j + 1] === 0xfb || out[j + 1] === 0xf8)) {
          if (size === 2 && j + 2 + 512 <= out.length) found.push({ sector, data: Uint8Array.from(out.slice(j + 2, j + 2 + 512)) });
          i = j;
          break;
        }
      }
    }
    const usable = found.filter((f) => f.sector >= 1 && f.sector <= 22);
    if (!usable.length) return;
    const n = Math.max(...usable.map((f) => f.sector));
    // a format with other sectors a track (decided by track 0, side 0), or more sides or tracks
    // than the image has: the image laid out again
    const spt = track === 0 && side === 0 ? n : Math.max(n, disk.spt);
    const sides = Math.max(disk.sides, side + 1), tracks = Math.min(86, Math.max(disk.tracks, track + 1));
    if (spt !== disk.spt || sides !== disk.sides || tracks !== disk.tracks) disk.reshape(spt, sides, tracks);
    for (const f of usable) {
      const o = disk.offset(track, side, f.sector);
      if (o >= 0) disk.data.set(f.data, o);
    }
    this.wrote();
  }

  // ---------------------------------------------------------------- save states
  saveState() {
    const { m, drives, phase, onWrite, ...rest } = this;
    void m; void phase; void onWrite;
    return {
      ...rest,
      drives: drives.map((d) => ({ present: d.present, head: d.head, changeAt: d.changeAt, changeEnd: d.changeEnd })),
      // (a command part way through is finished as soon as the state is loaded)
      pending: !!this.phase,
    };
  }

  loadState(s) {
    const { drives, pending, ...rest } = s;
    Object.assign(this, rest);
    drives.forEach((d, i) => Object.assign(this.drives[i], d));
    this.phase = pending ? () => this.done(this.next) : null;
    if (!pending) this.next = Infinity;
  }
}
