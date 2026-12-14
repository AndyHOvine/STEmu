// Floppy disk images for STEmu, written for it in 2026. GPL v2 or later, see LICENSE.
//
// .st (the raw sectors, side by side for each track) and .msa (Magic Shadow Archiver: tracks
// packed with a run-length code) are read into the same form: the raw sectors, with the disk's
// geometry taken from the boot sector's BIOS parameter block (BPB) or, failing that, from the
// image's size. A disk's FAT12 file system can be read into a map of files (folders with \
// between them), which is how STEmu's GEMDOS gives a program its disk's files.

export class Disk {
  constructor(data, name = '') {
    this.name = name;
    this.data = data;
    this.writeProtect = false; // the disk's write-protect tab
    this.dirty = false; // written since it was put in
    this.geometry();
  }

  // sectors a track, sides and tracks: from the BPB if it makes sense, else from the size
  geometry() {
    const d = this.data;
    const le = (o) => d[o] | (d[o + 1] << 8);
    let spt = le(24), sides = le(26), bps = le(11);
    const total = le(19);
    if (bps !== 512 || spt < 8 || spt > 22 || sides < 1 || sides > 2 || !total) {
      // from the size: the usual 9, 10 or 11 sectors, one or two sides, 80 to 84 tracks
      const sectors = d.length >> 9;
      const fits = [[9, 2], [9, 1], [10, 2], [10, 1], [11, 2], [11, 1], [18, 2]].find(([s, h]) => sectors % (s * h) === 0 && sectors / (s * h) <= 86 && sectors / (s * h) >= 40);
      [spt, sides] = fits || [9, 2];
    }
    this.spt = spt;
    this.sides = sides;
    this.tracks = Math.ceil((d.length >> 9) / (spt * sides));
  }

  // the offset of a sector (numbered from 1) on a track and side, or -1
  offset(track, side, sector) {
    if (sector < 1 || sector > this.spt || side >= this.sides || track >= this.tracks) return -1;
    const o = ((track * this.sides + side) * this.spt + sector - 1) * 512;
    return o + 512 <= this.data.length ? o : -1;
  }

  // the image laid out again for another number of sectors a track, sides or tracks (a format
  // that asks for them): each sector kept where it still fits, the rest blank
  reshape(spt, sides, tracks) {
    const out = new Uint8Array(spt * sides * tracks * 512);
    for (let t = 0; t < Math.min(tracks, this.tracks); t++) for (let h = 0; h < Math.min(sides, this.sides); h++) for (let s = 1; s <= Math.min(spt, this.spt); s++) {
      const from = this.offset(t, h, s);
      if (from >= 0) out.set(this.data.subarray(from, from + 512), ((t * sides + h) * spt + s - 1) * 512);
    }
    this.data = out;
    this.spt = spt; this.sides = sides; this.tracks = tracks;
  }

  // the image's bytes to save: as an .msa if its name says so, else the raw sectors (.st)
  bytes() { return /\.msa$/i.test(this.name) ? packMsa(this) : this.data.slice(); }

  // the boot sector's 256 words added up: $1234 when it is meant to be run
  bootChecksum() {
    let s = 0;
    for (let i = 0; i < 512; i += 2) s = (s + ((this.data[i] << 8) | this.data[i + 1])) & 0xffff;
    return s;
  }

  get bootable() { return this.data.length >= 512 && this.bootChecksum() === 0x1234; }

  // ---------------------------------------------------------------- the file system
  // the files on a FAT12 disk: a Map of NAME (with \ between folders) to Uint8Array
  files() {
    const d = this.data;
    const out = new Map();
    const le = (o) => d[o] | (d[o + 1] << 8);
    const bps = le(11) || 512, spc = d[13] || 2, res = le(14) || 1, nfats = d[16] || 2;
    const rootEntries = le(17) || 112, spf = le(22) || 5;
    if (bps !== 512) return out;
    const fatStart = res * bps;
    const rootStart = (res + nfats * spf) * bps;
    const dataStart = rootStart + rootEntries * 32;
    const clusterBytes = spc * bps;
    const fat = (n) => {
      const o = fatStart + Math.floor(n * 3 / 2);
      const v = d[o] | (d[o + 1] << 8);
      return n & 1 ? v >> 4 : v & 0xfff;
    };
    const chain = (start, size) => {
      const parts = [];
      let c = start, guard = 0, got = 0;
      while (c >= 2 && c < 0xff0 && guard++ < 4096 && (size < 0 || got < size)) {
        const o = dataStart + (c - 2) * clusterBytes;
        if (o >= d.length) break;
        parts.push(d.subarray(o, Math.min(o + clusterBytes, d.length)));
        got += clusterBytes;
        c = fat(c);
      }
      const all = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
      let at = 0;
      for (const p of parts) { all.set(p, at); at += p.length; }
      return size >= 0 ? all.slice(0, size) : all;
    };
    const dir = (bytes, prefix, depth) => {
      for (let o = 0; o + 32 <= bytes.length; o += 32) {
        const first = bytes[o];
        if (first === 0) break;
        if (first === 0xe5 || first === 0x2e) continue;
        const attr = bytes[o + 11];
        if (attr & 8) continue; // the volume label
        const name = String.fromCharCode(...bytes.subarray(o, o + 8)).trimEnd();
        const ext = String.fromCharCode(...bytes.subarray(o + 8, o + 11)).trimEnd();
        const full = prefix + name + (ext ? '.' + ext : '');
        const start = bytes[o + 26] | (bytes[o + 27] << 8);
        const size = (bytes[o + 28] | (bytes[o + 29] << 8) | (bytes[o + 30] << 16) | (bytes[o + 31] << 24)) >>> 0;
        if (attr & 0x10) { if (depth < 8) dir(chain(start, -1), full + '\\', depth + 1); } else out.set(full.toUpperCase(), chain(start, size));
      }
    };
    dir(d.subarray(rootStart, dataStart), '', 0);
    return out;
  }
}

// a disk image's bytes (an .st or an .msa) as a Disk
export function readDisk(bytes, name = '') {
  if (bytes.length >= 10 && bytes[0] === 0x0e && bytes[1] === 0x0f) return new Disk(unpackMsa(bytes), name);
  return new Disk(bytes.slice(), name);
}

// an .msa image's tracks unpacked
export function unpackMsa(b) {
  const be = (o) => (b[o] << 8) | b[o + 1];
  const spt = be(2), sides = be(4) + 1, first = be(6), last = be(8);
  const trackBytes = spt * 512;
  const out = new Uint8Array((last + 1) * sides * trackBytes);
  let p = 10;
  for (let t = first; t <= last; t++) {
    for (let s = 0; s < sides; s++) {
      const len = be(p); p += 2;
      let o = (t * sides + s) * trackBytes;
      const end = o + trackBytes;
      if (len === trackBytes) {
        out.set(b.subarray(p, p + len), o);
        p += len;
        continue;
      }
      const stop = p + len;
      while (p < stop && o < end) {
        const v = b[p++];
        if (v === 0xe5) {
          const rep = b[p++], n = be(p); p += 2;
          out.fill(rep, o, Math.min(end, o + n));
          o += n;
        } else out[o++] = v;
      }
      p = stop;
    }
  }
  return out;
}

// a Disk as an .msa (packed tracks)
export function packMsa(disk) {
  const { spt, sides, tracks, data } = disk;
  const parts = [];
  const head = new Uint8Array(10);
  const w = (a, o, v) => { a[o] = v >> 8; a[o + 1] = v & 0xff; };
  w(head, 0, 0x0e0f); w(head, 2, spt); w(head, 4, sides - 1); w(head, 6, 0); w(head, 8, tracks - 1);
  parts.push(head);
  for (let t = 0; t < tracks; t++) for (let s = 0; s < sides; s++) {
    const o = (t * sides + s) * spt * 512;
    const track = data.subarray(o, o + spt * 512);
    const packed = [];
    for (let i = 0; i < track.length;) {
      let n = 1;
      while (i + n < track.length && track[i + n] === track[i] && n < 0xffff) n++;
      if (n > 4 || track[i] === 0xe5) { packed.push(0xe5, track[i], n >> 8, n & 0xff); i += n; } else packed.push(track[i++]);
    }
    const use = packed.length < track.length ? Uint8Array.from(packed) : track;
    const len = new Uint8Array(2); w(len, 0, use.length);
    parts.push(len, use);
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}
