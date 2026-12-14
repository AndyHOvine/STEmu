// Assembles STEmu's own small ROM (tools/rom/strom.s) into web/js/emu/strom.js: its bytes and
// the offsets of its labels. Needs the GNU assembler for the 68000 (m68k-linux-gnu-as, from
// binutils); the result is part of the project, so running STEmu doesn't. GPL v2 or later,
// see LICENSE.
//
//   node tools/make-rom.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'tools', 'rom', 'strom.s');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'strom-'));
const obj = path.join(tmp, 'strom.o'), bin = path.join(tmp, 'strom.bin');
const prefix = process.env.M68K_PREFIX || 'm68k-linux-gnu-';
execFileSync(prefix + 'as', ['-m68000', '--register-prefix-optional', '-o', obj, src], { stdio: 'inherit' });
execFileSync(prefix + 'objcopy', ['-O', 'binary', '-j', '.text', obj, bin]);
const bytes = fs.readFileSync(bin);
const syms = {};
for (const line of execFileSync(prefix + 'nm', [obj]).toString().split('\n')) {
  const m = line.match(/^([0-9a-f]+) t (\w+)$/i);
  if (m && !/^\.?L/.test(m[2])) syms[m[2]] = parseInt(m[1], 16);
}
const hex = [];
for (let i = 0; i < bytes.length; i += 16) hex.push('  ' + Array.from(bytes.subarray(i, i + 16), (b) => '0x' + b.toString(16).padStart(2, '0')).join(', ') + ',');
const out = `// STEmu's own small ROM, assembled from tools/rom/strom.s by tools/make-rom.mjs: do not edit.
// GPL v2 or later, see LICENSE.

export const ROM = new Uint8Array([
${hex.join('\n')}
]);

// the labels' offsets in the ROM
export const SYM = ${JSON.stringify(syms, null, 2).replace(/"(\w+)":/g, '$1:')};
`;
fs.writeFileSync(path.join(root, 'web', 'js', 'emu', 'strom.js'), out);
fs.rmSync(tmp, { recursive: true });
console.log(`web/js/emu/strom.js: ${bytes.length} bytes, ${Object.keys(syms).length} labels`);
