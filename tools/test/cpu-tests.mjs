// Runs the SingleStepTests 68000 suite on STEmu's CPU. Fetch it first with
// fetch-cpu-tests.mjs; if it is not there the run is skipped. GPL v2 or later, see LICENSE.
//
//   node tools/test/cpu-tests.mjs                 every test (about a million)
//   node tools/test/cpu-tests.mjs ADD MOVE.w      only files whose names start so
//   node tools/test/cpu-tests.mjs --quick         the first 200 tests of each file
//   node tools/test/cpu-tests.mjs --show 3        print up to 3 failures a file
//   node tools/test/cpu-tests.mjs --dump ADD.w 12 that test, ours and the expected, as JSON
//
// Each test sets the registers, the prefetch queue and memory, runs one instruction (with the
// exception it may take), and compares three things, counted separately: the registers (and
// the prefetch queue), the memory listed, and the number of cycles taken.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Cpu68k } from '../../web/js/emu/cpu68k.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, 'downloads', '680x0', '68000', 'v1');
const REGS = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'usp', 'ssp', 'sr', 'pc'];

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const showAt = args.indexOf('--show');
const show = showAt >= 0 ? Number(args[showAt + 1]) : 1;
const dumpAt = args.indexOf('--dump');
const plain = args.filter((a, i) => !a.startsWith('--') && !(showAt >= 0 && i === showAt + 1) && !(dumpAt >= 0 && i > dumpAt));

if (!fs.existsSync(DIR)) {
  console.log('68000: not downloaded (node tools/test/fetch-cpu-tests.mjs), skipped');
  process.exit(0);
}

// 16 MB of memory, and the addresses a test touched, cleared before the next
const mem = new Uint8Array(0x1000000);
const touched = new Set();
const bus = {
  read8: (a) => mem[a],
  read16: (a) => (mem[a] << 8) | mem[a + 1],
  write8: (a, v) => { mem[a] = v; touched.add(a); },
  write16: (a, v) => { mem[a] = v >> 8; mem[a + 1] = v & 0xff; touched.add(a); touched.add(a + 1); },
};
const cpu = new Cpu68k(bus);

function setUp(t) {
  for (const a of touched) mem[a] = 0;
  touched.clear();
  const i = t.initial;
  for (const [a, v] of i.ram) { mem[a & 0xffffff] = v; touched.add(a & 0xffffff); }
  for (let r = 0; r < 8; r++) { cpu.d[r] = i['d' + r]; if (r < 7) cpu.a[r] = i['a' + r]; }
  cpu.s = (i.sr >> 13) & 1;
  if (cpu.s) { cpu.a[7] = i.ssp; cpu.usp = i.usp >>> 0; } else { cpu.a[7] = i.usp; cpu.ssp = i.ssp >>> 0; }
  cpu.setCcr(i.sr); cpu.t = (i.sr >> 15) & 1; cpu.intMask = (i.sr >> 8) & 7;
  cpu.ir = i.prefetch[0]; cpu.irc = i.prefetch[1];
  cpu.fetchAddr = (i.pc + 4) >>> 0;
  cpu.cycles = 0; cpu.stopped = false; cpu.halted = false; cpu.ipl = 0;
  cpu.group0Pc = undefined; cpu.ir0 = undefined; cpu.inException = false;
}

function state() {
  const o = {};
  for (let r = 0; r < 8; r++) { o['d' + r] = cpu.d[r] >>> 0; if (r < 7) o['a' + r] = cpu.a[r] >>> 0; }
  o.usp = cpu.getUsp(); o.ssp = cpu.getSsp(); o.sr = cpu.sr; o.pc = cpu.pc;
  o.prefetch = [cpu.ir, cpu.irc];
  return o;
}

function check(t) {
  setUp(t);
  cpu.execute(cpu.pc);
  const got = state();
  const f = t.final;
  const regErr = [];
  for (const r of REGS) if ((got[r] >>> 0) !== (f[r] >>> 0)) regErr.push(`${r} ${hex(got[r])} not ${hex(f[r])}`);
  if (got.prefetch[0] !== f.prefetch[0] || got.prefetch[1] !== f.prefetch[1]) regErr.push(`prefetch ${got.prefetch.map((v) => hex(v, 4))} not ${f.prefetch.map((v) => hex(v, 4))}`);
  const memErr = [];
  for (const [a, v] of f.ram) if (mem[a & 0xffffff] !== v) memErr.push(`[${hex(a, 6)}] ${hex(mem[a & 0xffffff], 2)} not ${hex(v, 2)}`);
  const cycErr = cpu.cycles !== t.length ? `${cpu.cycles} cycles not ${t.length}` : '';
  return { regErr, memErr, cycErr, got };
}

const hex = (v, n = 8) => (v >>> 0).toString(16).padStart(n, '0');

let files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json.gz')).sort();
if (dumpAt >= 0) {
  const name = args[dumpAt + 1], idx = Number(args[dumpAt + 2] || 0);
  const tests = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, name + '.json.gz'))));
  const t = tests[idx];
  const r = check(t);
  console.log(JSON.stringify({ name: t.name, initial: { ...t.initial, ram: undefined }, expected: { ...t.final, ram: undefined }, got: r.got, regErr: r.regErr, memErr: r.memErr, cycErr: r.cycErr, length: t.length, transactions: t.transactions }, null, 1));
  process.exit(0);
}
if (plain.length) files = files.filter((f) => plain.some((p) => f.startsWith(p)));

// Where STEmu and the suite are known to disagree (README section 6): ASR by as many places as
// the size or more leaves X and C as the sign (as WinUAE, Musashi and Hatari do; the suite has
// them clear), and three tests whose expected results look wrong (ASL.b #1582 and #1760 change
// all of D2; DIVU #5744's exception frame). Only these may fail for npm test to pass.
function known(file, i, r) {
  if (/^ASR\./.test(file) && !r.memErr.length && !r.cycErr && r.regErr.length === 1) {
    const m = r.regErr[0].match(/^sr ([0-9a-f]+) not ([0-9a-f]+)$/);
    return !!m && ((parseInt(m[1], 16) ^ parseInt(m[2], 16)) & ~0x11) === 0;
  }
  return (file === 'ASL.b' && (i === 1582 || i === 1760)) || (file === 'DIVU' && i === 5744);
}

const totals = { n: 0, all: 0, regs: 0, mem: 0, cycles: 0 };
let unknown = 0;
const rows = [];
const t0 = Date.now();
for (const file of files) {
  const tests = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, file))));
  const list = quick ? tests.slice(0, 200) : tests;
  const s = { n: 0, all: 0, regs: 0, mem: 0, cycles: 0 };
  let shown = 0;
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    let r;
    try { r = check(t); } catch (e) { r = { regErr: ['threw ' + e.message], memErr: [], cycErr: 'threw' }; }
    s.n++;
    if (!r.regErr.length) s.regs++;
    if (!r.memErr.length) s.mem++;
    if (!r.cycErr) s.cycles++;
    if (!r.regErr.length && !r.memErr.length && !r.cycErr) s.all++;
    else if (!known(file.replace('.json.gz', ''), i, r)) unknown++;
    if (r.regErr.length || r.memErr.length || r.cycErr) if (shown++ < show) console.log(`  ${file.replace('.json.gz', '')} #${i} ${t.name}: ${[...r.regErr, ...r.memErr.slice(0, 4), r.cycErr].filter(Boolean).join('; ')}`);
  }
  for (const k of Object.keys(totals)) totals[k] += s[k];
  rows.push([file.replace('.json.gz', ''), s]);
}
const pct = (a, n) => (n ? (100 * a / n).toFixed(2) : '0.00').padStart(6) + '%';
console.log(`\n${'file'.padEnd(14)} ${'tests'.padStart(6)}  ${'all'.padStart(7)}  ${'regs'.padStart(7)}  ${'memory'.padStart(7)}  ${'cycles'.padStart(7)}`);
for (const [name, s] of rows) {
  if (s.all === s.n && !args.includes('--all')) continue;
  console.log(`${name.padEnd(14)} ${String(s.n).padStart(6)}  ${pct(s.all, s.n)}  ${pct(s.regs, s.n)}  ${pct(s.mem, s.n)}  ${pct(s.cycles, s.n)}`);
}
console.log(`${'total'.padEnd(14)} ${String(totals.n).padStart(6)}  ${pct(totals.all, totals.n)}  ${pct(totals.regs, totals.n)}  ${pct(totals.mem, totals.n)}  ${pct(totals.cycles, totals.n)}`);
console.log(`(${files.length} files, ${((Date.now() - t0) / 1000).toFixed(1)} s; files with every test passed are left out of the table unless --all)`);
console.log(`${totals.all} of ${totals.n} passed in full; registers ${totals.regs}, memory ${totals.mem}, cycles ${totals.cycles}`);
console.log(unknown ? `${unknown} failure(s) not among the known disagreements` : 'every failure is a known disagreement (see the source)');
process.exit(unknown ? 1 : 0);
