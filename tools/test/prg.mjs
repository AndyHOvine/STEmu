// Makes the test programs: 68000 assembler (tools/test/programs/*.s) into GEMDOS .PRG files
// with their relocation tables, through the GNU assembler and linker for the 68000
// (m68k-linux-gnu-as and -ld, from binutils). The .PRG files are kept in the project, so the
// tests run without binutils; this remakes them when it is there. GPL v2 or later, see LICENSE.
//
//   node tools/test/prg.mjs            every program whose .s is newer than its .prg
//   node tools/test/prg.mjs --all      all of them
//
// The programs are linked from 0 with text, data and BSS one after another, and every 32-bit
// absolute address the linker filled in (an R_68K_32 relocation) goes into the .PRG's table.
// A file assembled as a boot sector (its name starting "boot") is made into 512 bytes instead,
// with the checksum word that makes its words add up to $1234.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, 'programs');
const PREFIX = process.env.M68K_PREFIX || 'm68k-linux-gnu-';

export function haveBinutils() {
  try { execFileSync(PREFIX + 'as', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

const SCRIPT = 'SECTIONS { . = 0; .text : { *(.text) } .data : { *(.data) } .bss : { *(.bss) *(COMMON) } }\n';

// the ELF's sections by name: { addr, offset, size, type, data }
function sections(elf) {
  const dv = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
  const shoff = dv.getUint32(0x20), shentsize = dv.getUint16(0x2e), shnum = dv.getUint16(0x30), shstrndx = dv.getUint16(0x32);
  const sh = [];
  for (let i = 0; i < shnum; i++) {
    const o = shoff + i * shentsize;
    sh.push({ name: dv.getUint32(o), type: dv.getUint32(o + 4), addr: dv.getUint32(o + 12), offset: dv.getUint32(o + 16), size: dv.getUint32(o + 20) });
  }
  const strs = sh[shstrndx];
  const out = {};
  for (const s of sh) {
    let n = '';
    for (let p = strs.offset + s.name; elf[p]; p++) n += String.fromCharCode(elf[p]);
    s.data = s.type === 8 ? null : elf.subarray(s.offset, s.offset + s.size);
    out[n] = s;
  }
  return out;
}

// a .s file into a .PRG (or a 512-byte boot sector)
export function assemble(src) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stemu-prg-'));
  try {
    const obj = path.join(tmp, 'p.o'), elf = path.join(tmp, 'p.elf'), ld = path.join(tmp, 'p.ld');
    fs.writeFileSync(ld, SCRIPT);
    execFileSync(PREFIX + 'as', ['-m68000', '--register-prefix-optional', '-o', obj, src], { stdio: ['ignore', 'inherit', 'inherit'] });
    execFileSync(PREFIX + 'ld', ['-T', ld, '-q', '-o', elf, obj], { stdio: ['ignore', 'inherit', 'inherit'] });
    const s = sections(new Uint8Array(fs.readFileSync(elf)));
    const text = s['.text']?.data || new Uint8Array(0);
    const dataSec = s['.data'];
    const bss = s['.bss'];
    const textLen = dataSec && dataSec.size ? dataSec.addr : text.length;
    const body = new Uint8Array(textLen + (dataSec ? dataSec.size : 0));
    body.set(text, 0);
    if (dataSec) body.set(dataSec.data, dataSec.addr);
    if (path.basename(src).startsWith('boot')) {
      const sector = new Uint8Array(512);
      sector.set(body.subarray(0, 510));
      let sum = 0;
      for (let i = 0; i < 510; i += 2) sum = (sum + ((sector[i] << 8) | sector[i + 1])) & 0xffff;
      const fix = (0x1234 - sum) & 0xffff;
      sector[510] = fix >> 8; sector[511] = fix & 0xff;
      return sector;
    }
    const fixups = [];
    for (const name of ['.rela.text', '.rela.data']) {
      const r = s[name];
      if (!r) continue;
      const dv = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
      for (let o = 0; o + 12 <= r.data.length; o += 12) if ((dv.getUint32(o + 4) & 0xff) === 1) fixups.push(dv.getUint32(o));
    }
    fixups.sort((a, b) => a - b);
    const rel = [];
    if (fixups.length) {
      rel.push(...[24, 16, 8, 0].map((sh) => (fixups[0] >>> sh) & 0xff));
      for (let i = 1; i < fixups.length; i++) {
        let d = fixups[i] - fixups[i - 1];
        while (d > 254) { rel.push(1); d -= 254; }
        rel.push(d);
      }
      rel.push(0);
    } else rel.push(0, 0, 0, 0);
    const head = new Uint8Array(28);
    const dv = new DataView(head.buffer);
    dv.setUint16(0, 0x601a);
    dv.setUint32(2, textLen);
    dv.setUint32(6, dataSec ? dataSec.size : 0);
    dv.setUint32(10, bss ? bss.size : 0);
    const out = new Uint8Array(28 + body.length + rel.length);
    out.set(head, 0); out.set(body, 28); out.set(rel, 28 + body.length);
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// remakes the programs whose source is newer (or all)
export function buildAll(all = false) {
  const made = [];
  for (const f of fs.readdirSync(DIR).filter((n) => n.endsWith('.s'))) {
    const src = path.join(DIR, f);
    const out = path.join(DIR, f.replace(/\.s$/, f.startsWith('boot') ? '.bin' : '.prg'));
    if (!all && fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(src).mtimeMs) continue;
    fs.writeFileSync(out, assemble(src));
    made.push(path.basename(out));
  }
  return made;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (!haveBinutils()) { console.log(`${PREFIX}as not found: the programs already made are used`); process.exit(0); }
  const made = buildAll(process.argv.includes('--all'));
  console.log(made.length ? `made ${made.join(', ')}` : 'the programs are up to date');
}
