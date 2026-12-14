// Makes Atari ST floppy disk images (.st): a FAT12 file system as TOS formats it, with files
// and folders (an AUTO folder's programs run at boot), and optionally a boot sector program.
// Written for STEmu in 2026. GPL v2 or later, see LICENSE.
//
// As a module (Hewco BASIC uses it too; the function itself is web/js/emu/mkdisk.js, which has
// no dependencies, so the page makes disks with it as well):
//
//   import { makeDisk } from './tools/mkdisk.mjs';
//   const st = makeDisk({
//     files: { 'AUTO\\GAME.PRG': prgBytes, 'DATA\\LEVEL1.DAT': bytes },  // \ or / between folders
//     bootSector: codeBytes,   // optional: up to 480 bytes of code (put at $1E, the sector made
//                              // executable), or a whole 512-byte sector (its BPB replaced)
//     sides: 2, sectors: 9,    // 720K (the default); sides: 1 for 360K; sectors: 10 or 11 for
//                              // 800K or 880K; 18 for a 1.44 MB high density disk
//     tracks: 80, label: 'GAME', serial: 0x123456, date: new Date(),
//   });                        // a Uint8Array: the disk's sectors, side by side for each track
//
// From the command line:
//
//   node tools/mkdisk.mjs out.st [folder or files...] [--boot boot.bin] [--sides 1]
//        [--sectors 10] [--tracks 82] [--label NAME]
//
// A folder's contents go onto the disk with its sub-folders; a file goes at the top. Names are
// made upper case and must fit 8.3.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeDisk } from '../web/js/emu/mkdisk.js';

export { makeDisk };

// ---------------------------------------------------------------- the command line
function fromFolder(dir, prefix, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) fromFolder(p, prefix + e.name + '\\', out);
    else out[prefix + e.name] = new Uint8Array(fs.readFileSync(p));
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opts = { files: {} };
  let out = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--boot') opts.bootSector = new Uint8Array(fs.readFileSync(args[++i]));
    else if (a === '--sides') opts.sides = +args[++i];
    else if (a === '--sectors') opts.sectors = +args[++i];
    else if (a === '--tracks') opts.tracks = +args[++i];
    else if (a === '--label') opts.label = args[++i];
    else if (!out) out = a;
    else if (fs.statSync(a).isDirectory()) fromFolder(a, '', opts.files);
    else opts.files[path.basename(a)] = new Uint8Array(fs.readFileSync(a));
  }
  if (!out) {
    console.log('node tools/mkdisk.mjs out.st [folder or files...] [--boot boot.bin] [--sides 1] [--sectors 10] [--tracks 82] [--label NAME]');
    process.exit(1);
  }
  try {
    fs.writeFileSync(out, makeDisk(opts));
    console.log(`${out}: ${Object.keys(opts.files).length} file(s)`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
