// The ST's sound for STEmu, written for it in 2026 (the YM2149 from ZXEmu's AY-3-8912). GPL v2
// or later, see LICENSE.
//
// The YM2149 at $FF8800/$FF8802 runs at 2 MHz (the CPU's clock / 4). It is the AY-3-8912 of
// the CPC and the 128K Spectrum with two differences that are heard: its envelope has 32 steps
// (the AY's 16), each half as long so a cycle takes as long, and its volume levels are its own
// 32 (a fixed volume n is level 2n + 1). Ports A and B are its I/O ports: on the ST, port A's
// bits are the floppy's side and drive selects, RS-232 RTS and DTR, the printer's strobe and
// the monitor's GPO; port B is the printer's data.
//
// The STE's DMA sound ($FF8900-$FF8921) plays 8-bit signed samples from memory, mono or
// stereo, at 6258, 12517, 25033 or 50066 Hz, once or looping; each frame's end is an event on
// the MFP's Timer A input and a pulse on GPIP 7. The Microwire ($FF8922/$FF8924) shifts
// commands out to the LMC1992, whose master, left and right volumes, and its mixing of the YM,
// are heard; bass and treble are kept but not applied.
//
// All of it is worked out in steps of 32 CPU cycles (8 YM clocks) and averaged into samples.
// The machine calls update(t) (t the CPU's cycle) before every change, so each lands when it
// happens. The output is stereo, left and right interleaved, as the family's other sounds.

const STEP = 32; // CPU cycles a step
const HIGH_PASS_HZ = 15;
const LOW_PASS_HZ = 12000;

// the YM2149's 32 levels (measured from a real chip, as ayumi uses them)
const YM_LEVELS = [
  0.0, 0.0, 0.00465400167849, 0.00772106507973, 0.0109559777218, 0.0139620050355, 0.0169985503929,
  0.0200198367285, 0.024368657969, 0.029694056611, 0.0350652323186, 0.0403906309606, 0.0485389486534,
  0.0583352407111, 0.0680552376593, 0.0777752346075, 0.0925154497597, 0.111085679408, 0.129747463188,
  0.148485542077, 0.17666895552, 0.211551079576, 0.246387426566, 0.281101701381, 0.333730067903,
  0.400427252613, 0.467383840696, 0.53443198291, 0.635172045472, 0.75800717174, 0.879926756695, 1.0,
];

// the envelope shapes: two parts each (0 down, 1 up, 2 stay at the top, 3 stay at the bottom)
const ENV_SHAPES = [
  [0, 3], [0, 3], [0, 3], [0, 3], [1, 3], [1, 3], [1, 3], [1, 3],
  [0, 0], [0, 3], [0, 1], [0, 2], [1, 1], [1, 2], [1, 0], [1, 3],
];

const REG_MASK = [0xff, 0x0f, 0xff, 0x0f, 0xff, 0x0f, 0x1f, 0xff, 0x1f, 0x1f, 0x1f, 0xff, 0xff, 0x0f, 0xff, 0xff];

// DMA sound: CPU cycles a sample at each rate
const DMA_PERIOD = [1280, 640, 320, 160];
export const DMA_RATES = [6258, 12517, 25033, 50066];

export class Sound {
  // clock: the CPU's; readByte(addr): memory for DMA sound; onFrameEnd(): a DMA frame ended
  constructor({ sampleRate = 48000, clock = 8021247, ste = false, readByte = null, onFrameEnd = null } = {}) {
    this.out = new Float32Array(16384);
    this.outLen = 0;
    this.enabled = true;
    this.clock = clock;
    this.ste = ste;
    this.readByte = readByte;
    this.onFrameEnd = onFrameEnd;
    this.regs = new Uint8Array(16);
    this.setSampleRate(sampleRate);
    this.reset();
  }

  setSampleRate(rate) {
    this.sampleRate = rate;
    this.cps = this.clock / rate; // CPU cycles a sample
    this.hpBeta = 1 - Math.exp((-2 * Math.PI * HIGH_PASS_HZ) / rate);
    this.lpBeta = 1 - Math.exp((-2 * Math.PI * LOW_PASS_HZ) / rate);
  }

  // the host's speed trim (factor near 1) to keep the sound card's queue steady
  setRateTrim(factor) {
    this.cps = (this.clock / this.sampleRate) * factor;
  }

  reset(t = 0) {
    this.regs.fill(0);
    this.regs[7] = 0xff;
    this.select = 0;
    this.toneCnt = [0, 0, 0];
    this.toneOut = [0, 0, 0];
    this.noiseCnt = 0;
    this.noiseRng = 1;
    this.noiseOut = 0;
    this.envCnt = 0;
    this.envShape = 0;
    this.envSeg = 0;
    this.envStep = 0;
    this.lastT = t;
    this.next = t + this.cps;
    this.sumL = 0; this.sumR = 0; this.sumN = 0;
    this.hpL = 0; this.hpR = 0; this.lpL = 0; this.lpR = 0;
    // DMA sound
    this.dmaCtrl = 0; // bit 0 play, bit 1 loop
    this.dmaMode = 0; // bit 7 mono, bits 0-1 the rate
    this.dmaStartReg = 0; this.dmaEndReg = 0; // the registers
    this.dmaAddr = 0; this.dmaEnd = 0; this.dmaFrameStart = 0; // the frame being played
    this.dmaPhase = 0;
    this.dmaL = 0; this.dmaR = 0;
    this.dmaNext = Infinity; // when the frame ends (for the machine's events)
    // the LMC1992 (as after power on: full volume, the YM mixed in)
    this.master = 40; this.left = 20; this.right = 20; this.bass = 6; this.treble = 6; this.mix = 1;
    this.mwData = 0; this.mwMask = 0; this.mwStart = -Infinity;
    this.gains();
  }

  // ---------------------------------------------------------------- the YM2149
  selectReg(v) { this.select = v & 0x0f; }

  readReg() { return this.regs[this.select]; }

  writeReg(t, v) {
    this.update(t);
    const r = this.select;
    this.regs[r] = v & REG_MASK[r];
    if (r === 13) {
      this.envShape = v & 15;
      this.envSeg = 0;
      this.envStep = 0;
      this.envCnt = 0;
    }
    if (r === 14 && this.onPortA) this.onPortA(v);
  }

  envLevel() {
    switch (ENV_SHAPES[this.envShape][this.envSeg]) {
      case 0: return 31 - this.envStep;
      case 1: return this.envStep;
      case 2: return 31;
      default: return 0;
    }
  }

  // one step of the YM: 8 of its clocks
  ymStep() {
    const r = this.regs;
    for (let c = 0; c < 3; c++) {
      const period = (r[c * 2] | (r[c * 2 + 1] << 8)) || 1;
      if (++this.toneCnt[c] >= period) {
        this.toneCnt[c] = 0;
        this.toneOut[c] ^= 1;
      }
    }
    if (++this.noiseCnt >= ((r[6] || 1) << 1)) {
      this.noiseCnt = 0;
      const bit = (this.noiseRng ^ (this.noiseRng >> 3)) & 1;
      this.noiseRng = (this.noiseRng >> 1) | (bit << 16);
      this.noiseOut = this.noiseRng & 1;
    }
    // (the YM's 32 steps each take half the AY's 16's time)
    if (++this.envCnt >= ((r[11] | (r[12] << 8)) || 1)) {
      this.envCnt = 0;
      const kind = ENV_SHAPES[this.envShape][this.envSeg];
      if (kind < 2 && ++this.envStep > 31) {
        this.envStep = 0;
        this.envSeg ^= 1;
      }
    }
  }

  // ---------------------------------------------------------------- DMA sound
  // the register byte at $FF89xx (odd addresses)
  dmaRead(a, t) {
    this.update(t);
    const cnt = this.dmaCtrl & 1 ? this.dmaAddr : this.dmaStartReg;
    switch (a & 0x3f) {
      case 0x01: return this.dmaCtrl;
      case 0x03: return (this.dmaStartReg >> 16) & 0x3f;
      case 0x05: return (this.dmaStartReg >> 8) & 0xff;
      case 0x07: return this.dmaStartReg & 0xfe;
      case 0x09: return (cnt >> 16) & 0x3f;
      case 0x0b: return (cnt >> 8) & 0xff;
      case 0x0d: return cnt & 0xfe;
      case 0x0f: return (this.dmaEndReg >> 16) & 0x3f;
      case 0x11: return (this.dmaEndReg >> 8) & 0xff;
      case 0x13: return this.dmaEndReg & 0xfe;
      case 0x21: return this.dmaMode & 0x8f;
    }
    return 0;
  }

  dmaWrite(a, v, t) {
    this.update(t);
    const set = (reg, shift, mask) => (reg & ~(0xff << shift)) | ((v & mask) << shift);
    switch (a & 0x3f) {
      case 0x01: {
        const was = this.dmaCtrl & 1;
        this.dmaCtrl = v & 3;
        if (!was && (v & 1)) this.dmaBegin(t);
        if (!(v & 1)) this.dmaNext = Infinity;
        return;
      }
      case 0x03: this.dmaStartReg = set(this.dmaStartReg, 16, 0x3f); return;
      case 0x05: this.dmaStartReg = set(this.dmaStartReg, 8, 0xff); return;
      case 0x07: this.dmaStartReg = set(this.dmaStartReg, 0, 0xfe); return;
      case 0x0f: this.dmaEndReg = set(this.dmaEndReg, 16, 0x3f); return;
      case 0x11: this.dmaEndReg = set(this.dmaEndReg, 8, 0xff); return;
      case 0x13: this.dmaEndReg = set(this.dmaEndReg, 0, 0xfe); return;
      case 0x21: this.dmaMode = v & 0x8f; this.dmaSchedule(t); return;
    }
  }

  // a frame begins: the start and end registers taken
  dmaBegin(t) {
    this.dmaAddr = this.dmaFrameStart = this.dmaStartReg;
    this.dmaEnd = this.dmaEndReg;
    this.dmaPhase = 0;
    this.dmaSchedule(t);
  }

  dmaSchedule(t) {
    if (!(this.dmaCtrl & 1)) { this.dmaNext = Infinity; return; }
    const left = Math.max(0, this.dmaEnd - this.dmaAddr);
    const samples = this.dmaMode & 0x80 ? left : left / 2;
    this.dmaNext = t + Math.max(1, samples) * DMA_PERIOD[this.dmaMode & 3] - this.dmaPhase;
    if (this.onSchedule) this.onSchedule(this.dmaNext);
  }

  // the next sample (or pair) from memory, and the frame's end
  dmaSample() {
    const rd = this.readByte;
    if (this.dmaAddr >= this.dmaEnd) {
      this.dmaFrameEnded();
      if (!(this.dmaCtrl & 1)) { this.dmaL = this.dmaR = 0; return; }
    }
    const b = (v) => ((v << 24) >> 24) / 128;
    if (this.dmaMode & 0x80) {
      this.dmaL = this.dmaR = b(rd(this.dmaAddr));
      this.dmaAddr += 1;
    } else {
      this.dmaL = b(rd(this.dmaAddr));
      this.dmaR = b(rd(this.dmaAddr + 1));
      this.dmaAddr += 2;
    }
    if (this.dmaAddr >= this.dmaEnd) this.dmaFrameEnded();
  }

  dmaFrameEnded() {
    if (this.onFrameEnd) this.onFrameEnd(this.lastT);
    if (this.dmaCtrl & 2) {
      this.dmaAddr = this.dmaFrameStart = this.dmaStartReg;
      this.dmaEnd = this.dmaEndReg;
      if (this.dmaEnd <= this.dmaAddr) this.dmaEnd = this.dmaAddr + 2;
    } else {
      this.dmaCtrl &= ~1;
    }
    this.dmaSchedule(this.lastT);
  }

  // ---------------------------------------------------------------- Microwire and the LMC1992
  // the data ($FF8922) or mask ($FF8924) register, as the shifting has turned it by now
  mwRead(a, t) {
    const bits = Math.max(0, Math.min(16, Math.floor((t - this.mwStart) / 8)));
    // (the mask turns round as it goes out, back as it was after 16; the data is shifted out,
    // 0 once it has all gone: programs and EmuTOS wait for one or the other)
    const rot = (v) => (bits % 16 ? ((v << bits) | (v >>> (16 - bits))) & 0xffff : v);
    return a === 0x22 ? (this.mwData << bits) & 0xffff : rot(this.mwMask);
  }

  mwWrite(a, v, t) {
    if (a === 0x24) { this.mwMask = v & 0xffff; return; }
    this.update(t);
    this.mwData = v & 0xffff;
    this.mwStart = t;
    // the bits sent: those where the mask is set, the first of them the highest; the last 11
    // make the command (2 address bits, 10 for the LMC1992; 3 for the command; 6 of data)
    let cmd = 0, n = 0;
    for (let b = 15; b >= 0; b--) if (this.mwMask & (1 << b)) { cmd = ((cmd << 1) | ((v >> b) & 1)) & 0x7ff; n++; }
    if (n < 11 || (cmd >> 9) !== 2) return;
    const d = cmd & 0x3f;
    switch ((cmd >> 6) & 7) {
      case 0: this.mix = d & 3; break;
      case 1: this.bass = Math.min(d & 0xf, 12); break;
      case 2: this.treble = Math.min(d & 0xf, 12); break;
      case 3: this.master = Math.min(d & 0x3f, 40); break;
      case 4: this.right = Math.min(d & 0x1f, 20); break;
      case 5: this.left = Math.min(d & 0x1f, 20); break;
    }
    this.gains();
  }

  // the LMC1992's volumes as gains
  gains() {
    const db = (v) => 10 ** (v / 20);
    const m = this.ste ? db((this.master - 40) * 2) : 1;
    this.gainL = m * (this.ste ? db((this.left - 20) * 2) : 1);
    this.gainR = m * (this.ste ? db((this.right - 20) * 2) : 1);
    this.ymGain = !this.ste ? 1 : this.mix === 1 ? 1 : this.mix === 0 ? db(-12) : 0;
  }

  // ---------------------------------------------------------------- output
  // works the sound out up to CPU cycle t
  update(t) {
    let at = this.lastT;
    if (t <= at) return;
    const r = this.regs;
    const dmaOn = this.ste && (this.dmaCtrl & 1);
    const per = DMA_PERIOD[this.dmaMode & 3];
    while (at + STEP <= t) {
      at += STEP;
      this.lastT = at;
      this.ymStep();
      const mix = r[7];
      let ym = 0, env = -1;
      for (let c = 0; c < 3; c++) {
        const on = ((this.toneOut[c] | ((mix >> c) & 1)) & (this.noiseOut | ((mix >> (c + 3)) & 1)));
        if (!on) continue;
        const vr = r[8 + c];
        if (vr & 0x10) { if (env < 0) env = this.envLevel(); ym += YM_LEVELS[env]; } else ym += YM_LEVELS[((vr & 15) << 1) | 1];
      }
      let l = ym * 0.3 * this.ymGain, rr = l;
      if (dmaOn || this.dmaL || this.dmaR) {
        if (this.dmaCtrl & 1) {
          this.dmaPhase += STEP;
          while (this.dmaPhase >= per && (this.dmaCtrl & 1)) { this.dmaPhase -= per; this.dmaSample(); }
        }
        l += this.dmaL * 0.5;
        rr += this.dmaR * 0.5;
      }
      this.sumL += l * this.gainL; this.sumR += rr * this.gainR; this.sumN++;
      if (at >= this.next) {
        this.next += this.cps;
        this.emit(this.sumL / this.sumN, this.sumR / this.sumN);
        this.sumL = this.sumR = 0; this.sumN = 0;
      }
    }
    this.lastT = at;
  }

  emit(l, r) {
    this.lpL += (l - this.lpL) * this.lpBeta;
    this.lpR += (r - this.lpR) * this.lpBeta;
    this.hpL += (this.lpL - this.hpL) * this.hpBeta;
    this.hpR += (this.lpR - this.hpR) * this.hpBeta;
    if (!this.enabled) return;
    if (this.outLen + 2 > this.out.length) {
      const bigger = new Float32Array(this.out.length * 2);
      bigger.set(this.out);
      this.out = bigger;
    }
    this.out[this.outLen++] = this.lpL - this.hpL;
    this.out[this.outLen++] = this.lpR - this.hpR;
  }

  // the samples made since the last take (stereo, interleaved)
  take() {
    const s = this.out.subarray(0, this.outLen);
    this.outLen = 0;
    return s.slice();
  }

  saveState() {
    const { out, outLen, readByte, onFrameEnd, onSchedule, onPortA, regs, ...rest } = this;
    const o = { ...rest, regs: regs.slice(), toneCnt: this.toneCnt.slice(), toneOut: this.toneOut.slice() };
    for (const k of Object.keys(o)) if (o[k] === Infinity) o[k] = 'Inf'; else if (o[k] === -Infinity) o[k] = '-Inf';
    return o;
  }

  loadState(s) {
    const { regs, ...rest } = s;
    this.regs.set(regs);
    for (const [k, v] of Object.entries(rest)) {
      if (['sampleRate', 'cps', 'hpBeta', 'lpBeta', 'enabled', 'clock', 'ste'].includes(k)) continue;
      this[k] = v === 'Inf' ? Infinity : v === '-Inf' ? -Infinity : Array.isArray(v) ? v.slice() : v;
    }
    this.next = this.lastT + this.cps;
    this.sumL = this.sumR = this.sumN = 0;
    this.gains();
  }
}
