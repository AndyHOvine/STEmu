// Makes the test programs: 68000 assembler (in the tests' own text) into GEMDOS .PRG files with
// their relocation tables, or into boot sectors, through the GNU assembler and linker for the
// 68000 (m68k-linux-gnu-as and -ld, from binutils). Each result is kept in
// tools/test/programs/ (named by its source's hash), so the tests run without binutils once
// they have been made. GPL v2 or later, see LICENSE.
//
// The programs are linked from 0 with text, data and BSS one after another, and every 32-bit
// absolute address the linker filled in (an R_68K_32 relocation) goes into the .PRG's table.
// A boot sector is the text's first 510 bytes and the checksum word that makes its 256 words
// add up to $1234. The labels' offsets (from the text's start) come with each.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CACHE = path.join(here, 'programs');
const PREFIX = process.env.M68K_PREFIX || 'm68k-linux-gnu-';
const SCRIPT = 'SECTIONS { . = 0; .text : { *(.text) } .data : { *(.data) } .bss : { *(.bss) *(COMMON) } }\n';
export const used = new Set(); // the cache files the tests asked for

let have = null;
export function haveBinutils() {
  if (have === null) {
    try { execFileSync(PREFIX + 'as', ['--version'], { stdio: 'ignore' }); have = true; } catch { have = false; }
  }
  return have;
}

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

function assemble(src, boot) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stemu-prg-'));
  try {
    const s0 = path.join(tmp, 'p.s'), obj = path.join(tmp, 'p.o'), elf = path.join(tmp, 'p.elf'), ld = path.join(tmp, 'p.ld');
    fs.writeFileSync(s0, src + '\n');
    fs.writeFileSync(ld, SCRIPT);
    execFileSync(PREFIX + 'as', ['-m68000', '--register-prefix-optional', '-o', obj, s0], { stdio: ['ignore', 'inherit', 'inherit'] });
    execFileSync(PREFIX + 'ld', ['-T', ld, '-q', '--no-warn-rwx-segments', '-o', elf, obj], { stdio: ['ignore', 'inherit', 'inherit'] });
    const syms = {};
    for (const line of execFileSync(PREFIX + 'nm', [elf]).toString().split('\n')) {
      const mm = line.match(/^([0-9a-f]+) [a-zA-Z] (\w+)$/);
      if (mm) syms[mm[2]] = parseInt(mm[1], 16);
    }
    const s = sections(new Uint8Array(fs.readFileSync(elf)));
    const text = s['.text']?.data || new Uint8Array(0);
    const dataSec = s['.data'];
    const bss = s['.bss'];
    const textLen = dataSec && dataSec.size ? dataSec.addr : text.length;
    const body = new Uint8Array(textLen + (dataSec ? dataSec.size : 0));
    body.set(text, 0);
    if (dataSec && dataSec.size) body.set(dataSec.data, dataSec.addr);
    if (boot) {
      const sector = new Uint8Array(512);
      sector.set(body.subarray(0, 510));
      let sum = 0;
      for (let i = 0; i < 510; i += 2) sum = (sum + ((sector[i] << 8) | sector[i + 1])) & 0xffff;
      const fix = (0x1234 - sum) & 0xffff;
      sector[510] = fix >> 8; sector[511] = fix & 0xff;
      return { bytes: sector, syms };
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
    return { bytes: out, syms };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// a program from its source: { bytes, syms } (syms: each label's offset from the text's start).
// group: the test file it is for (the start of its cache file's name)
export function program(src, { boot = false, group = 'api' } = {}) {
  const key = group + '-' + crypto.createHash('sha1').update((boot ? 'boot\n' : 'prg\n') + src).digest('hex').slice(0, 16);
  const file = path.join(CACHE, key + '.json');
  used.add(key + '.json');
  if (fs.existsSync(file)) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { bytes: new Uint8Array(Buffer.from(j.bytes, 'base64')), syms: j.syms };
  }
  if (!haveBinutils()) throw new Error(`a test program isn't made yet and ${PREFIX}as isn't here to make it`);
  const r = assemble(src, boot);
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ bytes: Buffer.from(r.bytes).toString('base64'), syms: r.syms }) + '\n');
  return r;
}

// a group's files in the cache that no test used this run, removed (after a whole run of its tests)
export function prune(group = 'api') {
  for (const f of fs.readdirSync(CACHE)) if (f.startsWith(group + '-') && f.endsWith('.json') && !used.has(f)) fs.rmSync(path.join(CACHE, f));
}
