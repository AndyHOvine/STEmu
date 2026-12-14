// Makes Atari ST floppy disk images (.st): a FAT12 file system as TOS formats it, with files
// and folders (an AUTO folder's programs run at boot), and optionally a boot sector program.
// Written for STEmu in 2026. GPL v2 or later, see LICENSE.
//
// As a module (no dependencies; Hewco BASIC uses it too):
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

// the BIOS parameter block for a geometry, as TOS's Protobt gives it for the usual disks
function bpb(sides, sectors, tracks) {
  const total = sides * sectors * tracks;
  const hd = sectors > 11;
  const spc = hd ? 1 : 2;
  const dirs = hd ? 224 : 112;
  const dirSectors = (dirs * 32) / 512;
  // the FAT big enough for the clusters (5 sectors at least, as TOS formats double density)
  let spf = hd ? 9 : 5;
  for (;;) {
    const clusters = Math.floor((total - 1 - 2 * spf - dirSectors) / spc);
    if (Math.ceil(((clusters + 2) * 3) / 2 / 512) <= spf) return { spc, dirs, dirSectors, spf, total, clusters, media: hd ? 0xf0 : sides === 1 ? 0xf8 : 0xf9 };
    spf++;
  }
}

const le16 = (a, o, v) => { a[o] = v & 0xff; a[o + 1] = (v >> 8) & 0xff; };
const le32 = (a, o, v) => { le16(a, o, v & 0xffff); le16(a, o + 2, v >>> 16); };

// a name as a directory entry's 11 bytes (8.3, upper case)
function name83(name) {
  const up = name.toUpperCase();
  const dot = up.lastIndexOf('.');
  const base = dot > 0 ? up.slice(0, dot) : up;
  const ext = dot > 0 ? up.slice(dot + 1) : '';
  if (!base || base.length > 8 || ext.length > 3 || /[^A-Z0-9_\-!#$%&'()@^`{}~]/.test(base + ext)) {
    throw new Error(`"${name}" is not a TOS file name (8 characters, a dot and 3 at most)`);
  }
  return (base.padEnd(8, ' ') + ext.padEnd(3, ' ')).split('').map((c) => c.charCodeAt(0));
}

function dosTime(d) { return (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1); }
function dosDate(d) { return (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(); }

// a disk image: see the top of this file
export function makeDisk({ files = {}, bootSector = null, sides = 2, sectors = 9, tracks = 80, label = '', serial = null, date = new Date() } = {}) {
  if (sides !== 1 && sides !== 2) throw new Error('sides must be 1 or 2');
  if (sectors < 8 || sectors > 22) throw new Error('sectors (a track) must be 8 to 22');
  const g = bpb(sides, sectors, tracks);
  const img = new Uint8Array(g.total * 512);
  const cluster = g.spc * 512;
  const fatStart = 1, rootStart = 1 + 2 * g.spf, dataStart = rootStart + g.dirSectors;
  const fat = new Uint16Array(g.clusters + 2);
  fat[0] = 0xf00 | g.media;
  fat[1] = 0xfff;
  let free = 2;
  const time = dosTime(date), day = dosDate(date);

  // clusters for some bytes, chained in the FAT; the first's number (0 for none)
  const store = (bytes, minClusters = 0) => {
    const n = Math.max(minClusters, Math.ceil(bytes.length / cluster));
    if (!n) return 0;
    if (free + n > fat.length) throw new Error('the files do not fit on the disk');
    const first = free;
    for (let i = 0; i < n; i++) fat[first + i] = i === n - 1 ? 0xfff : first + i + 1;
    img.set(bytes, (dataStart + (first - 2) * g.spc) * 512);
    free += n;
    return first;
  };
  const entry = (table, i, nameBytes, attr, first, size) => {
    const o = i * 32;
    table.set(nameBytes, o);
    table[o + 11] = attr;
    le16(table, o + 22, time);
    le16(table, o + 24, day);
    le16(table, o + 26, first);
    le32(table, o + 28, size);
  };

  // the folders as a tree: { files: Map(name -> bytes), dirs: Map(name -> tree) }
  const tree = { files: new Map(), dirs: new Map() };
  for (const [p, data] of Object.entries(files)) {
    const parts = p.split(/[\\/]+/).filter(Boolean);
    let t = tree;
    for (const d of parts.slice(0, -1)) {
      const k = d.toUpperCase();
      if (!t.dirs.has(k)) t.dirs.set(k, { files: new Map(), dirs: new Map() });
      t = t.dirs.get(k);
    }
    t.files.set(parts[parts.length - 1].toUpperCase(), data instanceof Uint8Array ? data : new Uint8Array(data));
  }

  // a folder's table written into its clusters (sub-folders first, so their numbers are known)
  const writeDir = (t, table, self, parent) => {
    let i = 0;
    if (self) {
      entry(table, i++, [0x2e, ...Array(10).fill(0x20)], 0x10, self, 0);
      entry(table, i++, [0x2e, 0x2e, ...Array(9).fill(0x20)], 0x10, parent, 0);
    }
    for (const [name, sub] of t.dirs) {
      const n = 2 + sub.files.size + sub.dirs.size;
      const subTable = new Uint8Array(Math.max(1, Math.ceil((n * 32) / cluster)) * cluster);
      const first = store(subTable);
      writeDir(sub, subTable, first, self);
      img.set(subTable, (dataStart + (first - 2) * g.spc) * 512); // (again, with its entries)
      entry(table, i++, name83(name), 0x10, first, 0);
    }
    for (const [name, data] of t.files) entry(table, i++, name83(name), 0, store(data), data.length);
  };
  const root = new Uint8Array(g.dirs * 32);
  const rootCount = tree.files.size + tree.dirs.size + (label ? 1 : 0);
  if (rootCount > g.dirs) throw new Error(`too many files at the top (${g.dirs} at most)`);
  let rootAt = 0;
  if (label) {
    const l = label.toUpperCase().slice(0, 11).padEnd(11, ' ').split('').map((c) => c.charCodeAt(0));
    entry(root, rootAt++, l, 0x08, 0, 0);
  }
  writeDir(tree, root.subarray(rootAt * 32), 0, 0);
  img.set(root, rootStart * 512);

  // the two FATs
  for (const at of [fatStart, fatStart + g.spf]) {
    const o0 = at * 512;
    for (let c = 0; c < fat.length; c += 2) {
      const a = fat[c], b = c + 1 < fat.length ? fat[c + 1] : 0, o = o0 + (c * 3) / 2;
      img[o] = a & 0xff;
      img[o + 1] = (a >> 8) | ((b & 15) << 4);
      img[o + 2] = b >> 4;
    }
  }

  // the boot sector: a branch over the BPB, the BPB, any code, the checksum
  const boot = img.subarray(0, 512);
  if (bootSector && bootSector.length > 512) throw new Error('a boot sector is 512 bytes at most');
  if (bootSector && bootSector.length > 480) boot.set(bootSector);
  else {
    boot[0] = 0x60; boot[1] = 0x1c; // bra.s $1E
    if (bootSector) boot.set(bootSector, 30);
  }
  boot.set([0x4c, 0x6f, 0x61, 0x64, 0x65, 0x72], 2); // "Loader"
  let sn = serial;
  if (sn === null) {
    // the same files give the same number (a disk's number tells TOS it was changed)
    sn = 0x2f1a3;
    for (let i = 0; i < img.length; i += 97) sn = (sn * 31 + img[i]) & 0xffffff;
  }
  boot[8] = sn & 0xff; boot[9] = (sn >> 8) & 0xff; boot[10] = (sn >> 16) & 0xff;
  le16(boot, 11, 512);
  boot[13] = g.spc;
  le16(boot, 14, 1);
  boot[16] = 2;
  le16(boot, 17, g.dirs);
  le16(boot, 19, g.total);
  boot[21] = g.media;
  le16(boot, 22, g.spf);
  le16(boot, 24, sectors);
  le16(boot, 26, sides);
  le16(boot, 28, 0);
  let sum = 0;
  for (let i = 0; i < 510; i += 2) sum = (sum + ((boot[i] << 8) | boot[i + 1])) & 0xffff;
  // executable: the 256 words add up to $1234; else anything but
  const fix = bootSector ? (0x1234 - sum) & 0xffff : sum === 0x1234 ? 1 : 0;
  boot[510] = fix >> 8; boot[511] = fix & 0xff;
  return img;
}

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
