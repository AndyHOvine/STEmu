// The machine as Hewco BASIC's tools use it, in Node, with small 68000 programs written for these
// tests (prg.mjs makes them with the GNU assembler, and keeps them in tools/test/programs/):
// the PRG loader and its relocations, GEMDOS's files and memory, the BIOS and XBIOS calls, the
// VBL and the 200 Hz timer, Timer B's rasters in the picture, the borders opened, the IKBD's
// keys, joystick and mouse (through TOS's vectors and through the ACIA itself), the YM2149, the
// STE's scrolling, palette and DMA sound with its frame-end interrupts, the blitter, a boot
// sector and a disk's AUTO folder, the check of what a program leaves behind, crashes as bombs,
// the debugger's traps and save states. GPL v2 or later, see LICENSE.

import { AtariST, JOY } from '../../web/js/emu/st.js';
import { packMsa, readDisk } from '../../web/js/emu/disk.js';
import { FONT8 } from '../../web/js/emu/font.js';
import { program, prune } from './prg.mjs';

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed++;
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const hex = (v, n = 8) => '$' + (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
const asm = String.raw;
const enc = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
const text = (u8) => String.fromCharCode(...u8);

// macros every program has: system calls, into supervisor mode, the end
const PRELUDE = asm`
	.macro	gemdos fn, pop
	move.w	#\fn,-(sp)
	trap	#1
	lea	\pop(sp),sp
	.endm
	.macro	bios fn, pop
	move.w	#\fn,-(sp)
	trap	#13
	lea	\pop(sp),sp
	.endm
	.macro	xbios fn, pop
	move.w	#\fn,-(sp)
	trap	#14
	lea	\pop(sp),sp
	.endm
	.macro	super
	clr.l	-(sp)
	gemdos	0x20,6
	.endm
	.macro	pterm0
	clr.w	-(sp)
	trap	#1
	.endm
	.macro	waitquit
9:	tst.b	quit
	beq.s	9b
	.endm
	.text
`;

// a machine with a program in: { m, at(label) (the label's address), run(frames) }
function start(src, { opts = {}, files = {}, args = '', before = null } = {}) {
  const p = program(PRELUDE + src);
  const m = new AtariST(opts);
  for (const [k, v] of Object.entries(files)) m.files.set(k, typeof v === 'string' ? enc(v) : v);
  if (before) before(m);
  const prg = m.loadPrg(p.bytes, { args });
  const at = (label) => {
    if (p.syms[label] === undefined) throw new Error(`no label ${label}`);
    return prg.text + p.syms[label];
  };
  const run = (frames = 1, until = null) => {
    for (let i = 0; i < frames && !m.exited; i++) { m.runFrame(); if (until && until()) break; }
  };
  return { m, at, run, prg };
}
const blue = (c) => (c >>> 16) & 0xff;
const red = (c) => c & 0xff;

// ---------------------------------------------------------------- a program, its basepage and relocations
{
  const { m, at, run, prg } = start(asm`
start:	move.l	4(sp),a5		| the basepage
	move.l	a5,bp_seen
	move.b	128(a5),cmd_len
	move.b	129(a5),cmd_first
	pea	msg
	gemdos	9,6			| Cconws
	move.l	ptr,a0			| a pointer the relocations fixed
	move.l	(a0),word_seen
	move.w	sr,sr_seen
	move.w	#3,-(sp)
	move.w	#0x4c,-(sp)		| Pterm(3)
	trap	#1
	.data
msg:	.asciz	"Hello from the ST\r\n"
	.even
ptr:	.long	magic
magic:	.long	0x12345678
	.bss
bp_seen:	.ds.l	1
word_seen:	.ds.l	1
sr_seen:	.ds.w	1
cmd_len:	.ds.b	1
cmd_first:	.ds.b	1
quit:	.ds.b	1
`, { args: 'one two' });
  run(10);
  check('the program prints through GEMDOS (Cconws)', m.console === 'Hello from the ST\r\n', JSON.stringify(m.console));
  check('Pterm ends it with its code', m.exited && m.exitCode === 3, `${m.exited} ${m.exitCode}`);
  check('its basepage is where TOS would put it', m.peekLong(at('bp_seen')) === prg.basepage && prg.basepage === 0x8000, hex(m.peekLong(at('bp_seen'))));
  check('its relocations are done', m.peekLong(at('word_seen')) === 0x12345678, hex(m.peekLong(at('word_seen'))));
  check('it starts in user mode', (m.peekWord(at('sr_seen')) & 0x2000) === 0, hex(m.peekWord(at('sr_seen')), 4));
  check('the command line is in the basepage', m.peek(at('cmd_len')) === 7 && m.peek(at('cmd_first')) === 0x6f);
  check('the BSS is cleared and the text is in its place', prg.text === 0x8100 && prg.bss === prg.data + 28, JSON.stringify(prg));
  check('what it left behind is as it was', m.exitCheck && m.exitCheck.ok, JSON.stringify(m.exitCheck));
  // the text on the screen: 'H' in the first 8 x 8 cell, in colour 15 (black) on colour 0 (white)
  const ink = m.video.rgba[15] >>> 0, paper = m.video.rgba[0] >>> 0;
  let drawn = true;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if ((m.pixel(x, y) >>> 0) !== (FONT8[72 * 8 + y] & (0x80 >> x) ? ink : paper)) drawn = false;
  check('what it prints is on the screen (VT52, 8 x 8)', drawn && (m.pixel(0, 8) >>> 0) === paper);
  check('no error', m.error === null, m.error);
}

// ---------------------------------------------------------------- the console's VT52 codes
{
  const { m, run } = start(asm`
start:	pea	msg
	gemdos	9,6
	pterm0
	.data
msg:	.ascii	"top line\r\n"
	.byte	27
	.ascii	"Y"
	.byte	32+2, 32+5
	.ascii	"X"
	.byte	27
	.ascii	"b"
	.byte	1
	.ascii	"R"
	.byte	27, 0x62, 15, 27, 0x70
	.ascii	"V"
	.byte	27, 0x71, 27, 0x59, 32+24, 32+0
	.ascii	"bottom\n"
	.byte	0
	.bss
quit:	.ds.b	1
`);
  run(5);
  const ink = (c) => m.video.rgba[c] >>> 0;
  const cell = (col, row, ch, fg, bg = 0) => {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      if ((m.pixel(col * 8 + x, row * 8 + y) >>> 0) !== (FONT8[ch * 8 + y] & (0x80 >> x) ? ink(fg) : ink(bg))) return false;
    }
    return true;
  };
  // the line feed at the bottom scrolled everything up a row
  check('VT52: ESC Y puts the cursor', cell(5, 1, 0x58, 15), 'X');
  check('VT52: ESC b chooses the text colour', cell(6, 1, 0x52, 1), 'R');
  check('VT52: ESC p reverses', cell(7, 1, 0x56, 0, 15), 'V');
  check('VT52: a line feed on the last row scrolls up', cell(0, 23, 0x62, 15) && !cell(0, 0, 0x74, 15) && cell(0, 24, 0x20, 15));
}

// ---------------------------------------------------------------- GEMDOS: files and memory
{
  const { m, at, run, prg } = start(asm`
start:	move.l	4(sp),a5
	move.l	#0x2000,-(sp)		| Mshrink(basepage, 8K)
	move.l	a5,-(sp)
	clr.w	-(sp)
	gemdos	0x4a,12
	move.l	d0,r_shrink
	move.l	#-1,-(sp)		| Malloc(-1): the most there is
	gemdos	0x48,6
	move.l	d0,r_free
	move.l	#4000,-(sp)		| Malloc(4000)
	gemdos	0x48,6
	move.l	d0,r_block
	move.l	d0,-(sp)		| Mfree
	gemdos	0x49,6
	move.l	d0,r_mfree
	clr.w	-(sp)			| Fcreate("OUT.TXT")
	pea	n_out
	gemdos	0x3c,8
	move.w	d0,d7
	move.l	d0,r_create
	pea	t_out			| Fwrite
	move.l	#11,-(sp)
	move.w	d7,-(sp)
	gemdos	0x40,12
	move.l	d0,r_write
	move.w	d7,-(sp)		| Fclose
	gemdos	0x3e,4
	clr.w	-(sp)			| Fopen("DATA\IN.DAT", read)
	pea	n_in
	gemdos	0x3d,8
	move.w	d0,d7
	move.l	d0,r_open
	clr.w	-(sp)			| Fseek(4, h, from the start)
	move.w	d7,-(sp)
	move.l	#4,-(sp)
	gemdos	0x42,10
	move.l	d0,r_seek
	pea	buf			| Fread(h, 100, buf)
	move.l	#100,-(sp)
	move.w	d7,-(sp)
	gemdos	0x3f,12
	move.l	d0,r_read
	move.w	d7,-(sp)
	gemdos	0x3e,4
	clr.w	-(sp)			| Fopen of a file that isn't there
	pea	n_none
	gemdos	0x3d,8
	move.l	d0,r_none
	pea	dta			| Fsetdta
	gemdos	0x1a,6
	moveq	#0,d5
	moveq	#0,d6
	clr.w	-(sp)			| Fsfirst("DATA\*.DAT"), then Fsnext
	pea	n_pat
	gemdos	0x4e,8
more:	tst.l	d0
	bne.s	done
	addq.w	#1,d6
	add.l	dta+26,d5
	gemdos	0x4f,2
	bra.s	more
done:	move.w	d6,r_count
	move.l	d5,r_sizes
	pea	n_gone			| Fdelete
	gemdos	0x41,6
	move.l	d0,r_delete
	pterm0
	.data
n_out:	.asciz	"OUT.TXT"
n_in:	.asciz	"A:\\DATA\\IN.DAT"
n_none:	.asciz	"NOTHERE.DAT"
n_pat:	.asciz	"DATA\\*.DAT"
n_gone:	.asciz	"GONE.TMP"
t_out:	.ascii	"Hello file\n"
	.even
	.bss
r_shrink:	.ds.l	1
r_free:	.ds.l	1
r_block:	.ds.l	1
r_mfree:	.ds.l	1
r_create:	.ds.l	1
r_write:	.ds.l	1
r_open:	.ds.l	1
r_seek:	.ds.l	1
r_read:	.ds.l	1
r_none:	.ds.l	1
r_sizes:	.ds.l	1
r_delete:	.ds.l	1
r_count:	.ds.w	1
dta:	.ds.b	44
buf:	.ds.b	100
quit:	.ds.b	1
`, { files: { 'DATA\\IN.DAT': '0123456789', 'DATA\\B.DAT': 'abc', 'DATA\\C.TXT': 'not this', 'GONE.TMP': 'x' } });
  run(20);
  const L = (n) => m.peekLong(at(n)) | 0;
  check('GEMDOS: the program ends', m.exited && m.exitCode === 0 && !m.error, m.error || m.console);
  check('Mshrink', L('r_shrink') === 0, L('r_shrink'));
  check('Malloc(-1): what is left above the program', L('r_free') === prg.top - (prg.basepage + 0x2000), `${hex(L('r_free'))} top ${hex(prg.top)}`);
  check('Malloc', L('r_block') === prg.basepage + 0x2000, hex(L('r_block')));
  check('Mfree', L('r_mfree') === 0);
  check('Fcreate gives a handle', L('r_create') >= 6, L('r_create'));
  check('Fwrite', L('r_write') === 11);
  check('the file written is in machine.files', m.files.has('OUT.TXT') && text(m.files.get('OUT.TXT')) === 'Hello file\n');
  check('Fopen with a drive and a folder', L('r_open') >= 6, L('r_open'));
  check('Fseek', L('r_seek') === 4, L('r_seek'));
  check('Fread to the end', L('r_read') === 6 && text(m.mem.subarray(at('buf'), at('buf') + 6)) === '456789', L('r_read'));
  check('Fopen of a missing file: EFILNF', L('r_none') === -33, L('r_none'));
  check('Fsfirst and Fsnext find the files that match', m.peekWord(at('r_count')) === 2 && L('r_sizes') === 13, `${m.peekWord(at('r_count'))} ${L('r_sizes')}`);
  check('Fdelete', L('r_delete') === 0 && !m.files.has('GONE.TMP'));
}

// ---------------------------------------------------------------- the BIOS and XBIOS
function fat12(bootSector, files) {
  // a 720K disk (2 sides, 80 tracks, 9 sectors), 1K clusters, its files and folders
  const img = new Uint8Array(1440 * 512);
  img.set(bootSector.subarray(0, 512));
  const dataStart = 18 * 512, CL = 1024;
  const fat = new Array(712).fill(0);
  fat[0] = 0xff9; fat[1] = 0xfff;
  let next = 2;
  const alloc = (bytes) => {
    const n = Math.max(1, Math.ceil(bytes.length / CL)), first = next;
    for (let i = 0; i < n; i++) fat[first + i] = i === n - 1 ? 0xfff : first + i + 1;
    img.set(bytes, dataStart + (first - 2) * CL);
    next += n;
    return first;
  };
  const entry = (table, i, name, attr, cluster, size) => {
    const [base, ext = ''] = name.split('.');
    const o = i * 32;
    for (let j = 0; j < 11; j++) table[o + j] = 0x20;
    for (let j = 0; j < base.length; j++) table[o + j] = base.charCodeAt(j);
    for (let j = 0; j < ext.length; j++) table[o + 8 + j] = ext.charCodeAt(j);
    table[o + 11] = attr;
    table[o + 26] = cluster & 0xff; table[o + 27] = cluster >> 8;
    for (let j = 0; j < 4; j++) table[o + 28 + j] = (size >>> (j * 8)) & 0xff;
  };
  const root = new Uint8Array(112 * 32);
  const dirs = new Map();
  let ri = 0;
  for (const [name, data] of Object.entries(files)) {
    const parts = name.split('\\');
    if (parts.length === 1) { entry(root, ri++, name, 0, alloc(data), data.length); continue; }
    if (!dirs.has(parts[0])) {
      const table = new Uint8Array(CL);
      const cluster = alloc(table);
      entry(root, ri++, parts[0], 0x10, cluster, 0);
      entry(table, 0, '.', 0x10, cluster, 0);
      entry(table, 1, '..', 0x10, 0, 0);
      dirs.set(parts[0], { table, cluster, n: 2 });
    }
    const d = dirs.get(parts[0]);
    entry(d.table, d.n++, parts[1], 0, alloc(data), data.length);
  }
  for (const d of dirs.values()) img.set(d.table, dataStart + (d.cluster - 2) * CL);
  img.set(root, 11 * 512);
  for (const f of [512, 512 + 5 * 512]) {
    for (let c = 0; c < fat.length; c += 2) {
      const a = fat[c], b = fat[c + 1] || 0, o = f + (c * 3) / 2;
      img[o] = a & 0xff; img[o + 1] = (a >> 8) | ((b & 15) << 4); img[o + 2] = b >> 4;
    }
  }
  return img;
}

const BOOT = asm`
	bra.s	code
	.ascii	"STEmu "		| (the OEM name)
	.byte	1, 2, 3		| the serial number
	.byte	0, 2		| 512 bytes a sector
	.byte	2		| 2 sectors a cluster
	.byte	1, 0		| 1 reserved sector
	.byte	2		| 2 FATs
	.byte	112, 0		| 112 root directory entries
	.byte	0xa0, 0x05	| 1440 sectors
	.byte	0xf9		| media
	.byte	5, 0		| 5 sectors a FAT
	.byte	9, 0		| 9 sectors a track
	.byte	2, 0		| 2 sides
	.byte	0, 0		| no hidden sectors
code:	pea	msg(pc)
	move.w	#9,-(sp)
	trap	#1
	addq.l	#6,sp
	rts
msg:	.asciz	"Boot sector ran\r\n"
`;
const HELLO = asm`
start:	pea	msg
	gemdos	9,6
	pterm0
	.data
msg:	.asciz	"Hello from AUTO\r\n"
	.bss
quit:	.ds.b	1
`;

{
  const boot = program(BOOT, { boot: true }).bytes;
  const disk = fat12(boot, { 'README.TXT': enc('a disk for the tests\r\n'), 'AUTO\\HELLO.PRG': program(PRELUDE + HELLO).bytes });
  const { m, at, run } = start(asm`
start:	xbios	2,2			| Physbase
	move.l	d0,r_phys
	xbios	3,2			| Logbase
	move.l	d0,r_log
	xbios	4,2			| Getrez
	move.w	d0,r_rez
	lea	oldpal,a4		| Setcolor(n, -1): the palette as it is
	moveq	#0,d7
getpal:	move.w	#-1,-(sp)
	move.w	d7,-(sp)
	xbios	7,6
	move.w	d0,(a4)+
	addq.w	#1,d7
	cmp.w	#16,d7
	bne.s	getpal
	move.w	#0x123,-(sp)		| Setcolor(3, $123)
	move.w	#3,-(sp)
	xbios	7,6
	move.w	#-1,-(sp)
	move.w	#3,-(sp)
	xbios	7,6
	move.w	d0,r_col3
	pea	newpal			| Setpalette, then Vsync: in at the VBL
	xbios	6,6
	xbios	37,2
	move.w	#-1,-(sp)
	move.w	#5,-(sp)
	xbios	7,6
	move.w	d0,r_col5
	xbios	17,2			| Random
	move.l	d0,r_rnd1
	xbios	17,2
	move.l	d0,r_rnd2
	xbios	23,2			| Gettime
	move.l	d0,r_gettime
	gemdos	0x2c,2			| Tgettime
	move.l	d0,r_tgettime
	gemdos	0x2a,2			| Tgetdate
	move.l	d0,r_tgetdate
	pea	mpb			| Getmpb
	bios	0,6
	xbios	34,2			| Kbdvbase
	move.l	d0,r_kbdv
	pea	insuper			| Supexec
	xbios	38,6
	clr.l	-(sp)			| Super(0): into supervisor mode
	gemdos	0x20,6
	move.l	d0,r_ssp
	move.l	#1,-(sp)		| Super(1): which mode
	gemdos	0x20,6
	move.l	d0,r_super1
	move.l	r_ssp,-(sp)		| Super(old stack): back to user mode
	gemdos	0x20,6
	move.l	#1,-(sp)
	gemdos	0x20,6
	move.l	d0,r_super2
	move.w	#1,-(sp)		| Floprd(buf, 0, A:, sector 1, track 0, side 0, 1 sector)
	clr.w	-(sp)
	clr.w	-(sp)
	move.w	#1,-(sp)
	clr.w	-(sp)
	clr.l	-(sp)
	pea	sector
	xbios	8,20
	move.l	d0,r_floprd
	move.w	#0,-(sp)		| Getbpb(A:)
	bios	7,4
	move.l	d0,r_bpb
	move.l	#-1,-(sp)		| Setexc(vector $45, -1): read
	move.w	#0x45,-(sp)
	bios	5,8
	move.l	d0,r_setexc
	pea	oldpal			| the palette back as it was
	xbios	6,6
	xbios	37,2
	pterm0
insuper:
	move.l	0x4ba,r_hz200
	move.w	sr,r_sr
	rts
	.data
newpal:	.dc.w	0x000,0x111,0x222,0x333,0x444,0x555,0x666,0x777,0x700,0x070,0x007,0x770,0x077,0x707,0x123,0x321
	.bss
oldpal:	.ds.w	16
r_phys:	.ds.l	1
r_log:	.ds.l	1
r_rnd1:	.ds.l	1
r_rnd2:	.ds.l	1
r_gettime:	.ds.l	1
r_tgettime:	.ds.l	1
r_tgetdate:	.ds.l	1
r_kbdv:	.ds.l	1
r_ssp:	.ds.l	1
r_super1:	.ds.l	1
r_super2:	.ds.l	1
r_floprd:	.ds.l	1
r_bpb:	.ds.l	1
r_setexc:	.ds.l	1
r_hz200:	.ds.l	1
mpb:	.ds.l	3
r_rez:	.ds.w	1
r_col3:	.ds.w	1
r_col5:	.ds.w	1
r_sr:	.ds.w	1
sector:	.ds.b	512
quit:	.ds.b	1
`, { before: (m) => m.insertDisk(disk, { name: 'TEST.ST', files: false }), opts: { startTime: new Date(2026, 11, 14, 10, 30, 20) } });
  run(20);
  const L = (n) => m.peekLong(at(n)) | 0, W = (n) => m.peekWord(at(n));
  check('XBIOS: the program ends', m.exited && !m.error, m.error || '');
  check('Physbase', L('r_phys') === m.video.base && m.video.base === m.ramSize - 0x8000, hex(L('r_phys')));
  check('Logbase', L('r_log') === m.peekLong(0x44e) && L('r_log') === m.video.base, hex(L('r_log')));
  check('Getrez', W('r_rez') === 0);
  check('Setcolor', W('r_col3') === 0x123, hex(W('r_col3'), 3));
  check('Setpalette and Vsync', W('r_col5') === 0x555, hex(W('r_col5'), 3));
  check('the palette put back', m.exitCheck.ok, JSON.stringify(m.exitCheck));
  check('Random: 24 bits', L('r_rnd1') >= 0 && L('r_rnd1') < 0x1000000 && L('r_rnd1') !== L('r_rnd2'));
  const gt = L('r_gettime') >>> 0;
  check('Gettime: the clock given', gt >>> 25 === 46 && ((gt >> 21) & 15) === 12 && ((gt >> 16) & 31) === 14 && ((gt >> 11) & 31) === 10, hex(gt));
  check('Tgettime and Tgetdate', ((L('r_tgettime') >> 11) & 31) === 10 && ((L('r_tgettime') >> 5) & 63) === 30 && (L('r_tgetdate') >> 9) === 46, `${hex(L('r_tgettime'))} ${hex(L('r_tgetdate'))}`);
  check('Getmpb', m.peekLong(at('mpb')) !== 0 && m.peekLong(at('mpb')) === m.peekLong(at('mpb') + 8));
  check('Kbdvbase', L('r_kbdv') === 0x884, hex(L('r_kbdv')));
  check('Supexec runs in supervisor mode', (W('r_sr') & 0x2000) !== 0 && L('r_hz200') > 0, `${hex(W('r_sr'), 4)} ${L('r_hz200')}`);
  check('Super into supervisor mode and back', L('r_ssp') > 0 && L('r_super1') === -1 && L('r_super2') === 0, `${hex(L('r_ssp'))} ${L('r_super1')} ${L('r_super2')}`);
  check('Floprd reads the boot sector', L('r_floprd') === 0 && m.mem.subarray(at('sector'), at('sector') + 512).every((b, i) => b === disk[i]));
  check('Getbpb', L('r_bpb') > 0 && m.peekWord(L('r_bpb')) === 512 && m.peekWord(L('r_bpb') + 2) === 2, hex(L('r_bpb')));
  check('Setexc reads a vector', (L('r_setexc') >>> 0) === m.peekLong(0x114), hex(L('r_setexc')));

  // the disk booted: its boot sector, then AUTO\HELLO.PRG (and the same from an .msa)
  for (const [kind, bytes] of [['.st', disk], ['.msa', packMsa(readDisk(disk, 'T.ST'))]]) {
    const b = new AtariST();
    const d = b.insertDisk(bytes, { name: 'TEST' + kind });
    check(`the ${kind} disk's files are read`, b.files.has('AUTO\\HELLO.PRG') && text(b.files.get('README.TXT')) === 'a disk for the tests\r\n', [...b.files.keys()].join(' '));
    check(`the ${kind} disk is bootable (checksum $1234)`, d.bootable && d.spt === 9 && d.sides === 2 && d.tracks === 80);
    const ran = b.bootDisk();
    for (let i = 0; i < 20 && !b.exited; i++) b.runFrame();
    check(`the ${kind} disk's boot sector runs, then its AUTO folder`, ran && b.console === 'Boot sector ran\r\nHello from AUTO\r\n' && b.exited, JSON.stringify(b.console) + (b.error || ''));
  }
}

// ---------------------------------------------------------------- the VBL, the 200 Hz timer, 60 Hz
{
  const { m, at, run } = start(asm`
start:	super
	move.l	d0,oldssp
	move.l	0x466,d6		| _frclock
	move.l	0x4ba,d5		| _hz_200
	move.l	0x462,d4		| _vbclock
	moveq	#49,d7
loop:	xbios	37,2			| Vsync
	dbra	d7,loop
	move.l	0x466,d0
	sub.l	d6,d0
	move.l	d0,r_frames
	move.l	0x4ba,d0
	sub.l	d5,d0
	move.l	d0,r_200
	move.l	0x462,d0
	sub.l	d4,d0
	move.l	d0,r_vb
	move.l	oldssp,-(sp)
	gemdos	0x20,6
	pterm0
	.bss
oldssp:	.ds.l	1
r_frames:	.ds.l	1
r_200:	.ds.l	1
r_vb:	.ds.l	1
quit:	.ds.b	1
`);
  run(60);
  const L = (n) => m.peekLong(at(n));
  check('VBL: 50 Vsyncs are 50 frames', L('r_frames') === 50 && L('r_vb') === 50, `${L('r_frames')} ${L('r_vb')}`);
  check('Timer C: 200 Hz', Math.abs(L('r_200') - 200) <= 1, L('r_200'));
  check('50 Hz: 313 lines of 512 cycles', Math.abs(m.exitTime - 50 * 313 * 512 / 8021247) < 0.03, m.exitTime);
  const n = new AtariST({ hz: 60 });
  for (let i = 0; i < 60; i++) n.runFrame();
  check('60 Hz: 263 lines of 508 cycles', n.video.frames === 60 && Math.abs(n.cpu.cycles - 60 * 263 * 508) < 600, n.cpu.cycles);
}

// ---------------------------------------------------------------- Timer B's rasters
{
  const { m, at, run } = start(asm`
start:	super
	move.w	0xffff8240,oldcol
	move.l	0x120,oldtb
	move.l	0x70,oldvbl
	move.b	0xfffffa07,oldiera
	move.b	0xfffffa13,oldimra
	move.b	0xfffffa1b,oldtbcr
	move.w	#0x2700,sr
	clr.b	0xfffffa1b
	move.l	#timerb,0x120
	move.l	#vbl,0x70
	move.b	#1,0xfffffa21		| every line
	move.b	#8,0xfffffa1b		| event count mode
	bset	#0,0xfffffa07
	bset	#0,0xfffffa13
	move.w	#0x2300,sr
	waitquit
	move.w	#0x2700,sr
	clr.b	0xfffffa1b
	move.b	oldiera,0xfffffa07
	move.b	oldimra,0xfffffa13
	move.b	oldtbcr,0xfffffa1b
	move.l	oldtb,0x120
	move.l	oldvbl,0x70
	move.w	oldcol,0xffff8240
	move.w	#0x2300,sr
	pterm0
timerb:	move.w	d0,-(sp)
	addq.w	#1,line
	move.w	line,d0
	and.w	#7,d0
	move.w	d0,0xffff8240		| colour 0: blue, by the line
	move.w	(sp)+,d0
	bclr	#0,0xfffffa0f		| (software end of interrupt)
	rte
vbl:	clr.w	line
	clr.w	0xffff8240
	move.l	oldvbl,-(sp)
	rts
	.bss
oldtb:	.ds.l	1
oldvbl:	.ds.l	1
oldcol:	.ds.w	1
line:	.ds.w	1
oldiera:	.ds.b	1
oldimra:	.ds.b	1
oldtbcr:	.ds.b	1
quit:	.ds.b	1
`);
  run(3);
  const want = (k) => Math.round((k & 7) * 255 / 7);
  let bad = -1;
  for (let y = 0; y < 200 && bad < 0; y++) {
    const c = m.pixel(0, y);
    if (blue(c) !== want(y) || red(c) !== 0) bad = y;
  }
  check('Timer B: a colour a line in the picture', bad < 0, bad >= 0 ? `line ${bad}: ${hex(m.pixel(0, bad))}` : '');
  check('the top border in the VBL\'s colour', m.video.fb[0] === 0xff000000, hex(m.video.fb[0]));
  m.poke(at('quit'), 1);
  run(5);
  check('rasters: the program puts it all back', m.exited && m.exitCheck.ok, JSON.stringify(m.exitCheck) + (m.error || ''));
}

// ---------------------------------------------------------------- the top and bottom borders opened
{
  const src = (open) => asm`
start:	super
	move.l	0x68,oldhbl
	move.l	0x70,oldvbl
	move.l	#hbl,0x68
	move.l	#vbl,0x70
	move.w	#0x2100,sr		| the HBL let in
	waitquit
	move.w	#0x2300,sr
	move.l	oldhbl,0x68
	move.l	oldvbl,0x70
	move.b	#2,0xffff820a
	pterm0
hbl:	addq.w	#1,count
	tst.b	open
	beq.s	h4
	cmp.w	#33,count
	bne.s	h1
	clr.b	0xffff820a		| 60 Hz at the end of line 33
	rte
h1:	cmp.w	#34,count
	bne.s	h2
	move.b	#2,0xffff820a
	rte
h2:	cmp.w	#262,count
	bne.s	h3
	clr.b	0xffff820a		| and at the end of line 262
	rte
h3:	cmp.w	#263,count
	bne.s	h4
	move.b	#2,0xffff820a
h4:	rte
vbl:	clr.w	count			| (TOS's VBL left out: it is long enough to hold off the HBL
	rte				| of line 1, and the count would be behind)
	.data
open:	.byte	${open}
	.bss
oldhbl:	.ds.l	1
oldvbl:	.ds.l	1
count:	.ds.w	1
quit:	.ds.b	1
`;
  for (const open of [0, 1]) {
    const { m, at, run } = start(src(open));
    run(4);
    const f = m.video.lastFrame;
    if (open) check('borders: the top and bottom opened, 276 lines of picture', f.topOpen && f.bottomOpen && f.displayLines === 276 && f.hz === 50, JSON.stringify(f));
    else check('borders: closed, 200 lines of picture', !f.topOpen && !f.bottomOpen && f.displayLines === 200, JSON.stringify(f));
    m.poke(at('quit'), 1);
    run(3);
    check(`borders (${open ? 'open' : 'closed'}): the program puts it all back`, m.exited && m.exitCheck.ok, JSON.stringify(m.exitCheck) + (m.error || ''));
  }
}

// ---------------------------------------------------------------- the IKBD through TOS: keys, joystick, mouse
{
  const { m, at, run } = start(asm`
start:	super
	move.l	d0,oldssp
	xbios	34,2			| Kbdvbase
	move.l	d0,a4
	move.l	16(a4),oldmouse
	move.l	24(a4),oldjoy
	move.l	#mouse,16(a4)
	move.l	#joy,24(a4)
	gemdos	7,2			| Crawcin
	move.l	d0,key1
	gemdos	7,2
	move.l	d0,key2
	gemdos	1,2			| Cconin (echoed)
	move.l	d0,key3
wait:	tst.b	gotmouse
	beq.s	wait
	tst.b	gotjoy
	beq.s	wait
	move.l	oldmouse,16(a4)
	move.l	oldjoy,24(a4)
	move.l	oldssp,-(sp)
	gemdos	0x20,6
	pterm0
mouse:	move.b	(a0),mpkt
	move.b	1(a0),mpkt+1
	move.b	2(a0),mpkt+2
	st	gotmouse
	rts
joy:	move.b	(a0),jpkt
	move.b	1(a0),jpkt+1
	move.b	2(a0),jpkt+2
	st	gotjoy
	rts
	.bss
oldssp:	.ds.l	1
oldmouse:	.ds.l	1
oldjoy:	.ds.l	1
key1:	.ds.l	1
key2:	.ds.l	1
key3:	.ds.l	1
mpkt:	.ds.b	3
jpkt:	.ds.b	3
gotmouse:	.ds.b	1
gotjoy:	.ds.b	1
quit:	.ds.b	1
`);
  run(3);
  const tap = (code) => { m.key(code, true); run(2); m.key(code, false); run(2); };
  tap('KeyA');
  m.key('ShiftLeft', true); run(1); tap('KeyB'); m.key('ShiftLeft', false); run(1);
  tap('Digit7');
  m.setJoystick(JOY.UP | JOY.FIRE1);
  run(2);
  m.moveMouse(5, -3, 1);
  run(5);
  const L = (n) => m.peekLong(at(n));
  check('IKBD: keys through Crawcin (scan code and character)', L('key1') === 0x1e0061 && L('key2') === 0x300042, `${hex(L('key1'))} ${hex(L('key2'))}`);
  check('Cconin echoes the key', L('key3') === 0x080037 && m.console === '7', `${hex(L('key3'))} ${JSON.stringify(m.console)}`);
  const jp = [0, 1, 2].map((i) => m.peek(at('jpkt') + i)), mp = [0, 1, 2].map((i) => m.peek(at('mpkt') + i));
  check('the joystick\'s packet to joyvec ($FF, stick 1: up and fire)', jp[0] === 0xff && jp[2] === 0x81, jp.map((v) => hex(v, 2)).join(' '));
  check('the mouse\'s packet to mousevec (left button, 5, -3)', mp[0] === 0xfa && mp[1] === 5 && mp[2] === 0xfd, mp.map((v) => hex(v, 2)).join(' '));
  check('IKBD: the program ends', m.exited && m.exitCheck.ok, JSON.stringify(m.exitCheck) + (m.error || ''));
}

// ---------------------------------------------------------------- the ACIA itself: IKBD commands and answers
{
  const m0 = new AtariST();
  m0.setJoystick(JOY.RIGHT);
  for (let i = 0; i < 3; i++) m0.runFrame();
  const p = program(PRELUDE + asm`
start:	super
	bclr	#6,0xfffffa09		| the ACIA's interrupt off
	lea	0xfffffc00,a0
drain:	btst	#0,(a0)
	beq.s	sendit
	move.b	2(a0),d0
	bra.s	drain
sendit:	moveq	#0x16,d0		| interrogate the joysticks
	bsr.s	send
	lea	answer,a1
	bsr.s	recv
	bsr.s	recv
	bsr.s	recv
	move.b	#0x80,d0		| reset
	bsr.s	send
	moveq	#1,d0
	bsr.s	send
	bsr.s	recv
	bset	#6,0xfffffa09
	pterm0
send:	btst	#1,(a0)
	beq.s	send
	move.b	d0,2(a0)
	rts
recv:	btst	#0,(a0)
	beq.s	recv
	move.b	2(a0),(a1)+
	rts
	.bss
answer:	.ds.b	4
quit:	.ds.b	1
`);
  const prg = m0.loadPrg(p.bytes);
  for (let i = 0; i < 10 && !m0.exited; i++) m0.runFrame();
  const a = [0, 1, 2, 3].map((i) => m0.peek(prg.text + p.syms.answer + i));
  check('ACIA: $16 answered $FD and the sticks', a[0] === 0xfd && a[2] === 0x08, a.map((v) => hex(v, 2)).join(' '));
  check('ACIA: the reset ($80 $01) answered $F1', a[3] === 0xf1, hex(a[3], 2));
  check('ACIA: the program ends', m0.exited && m0.exitCheck.ok, JSON.stringify(m0.exitCheck) + (m0.error || ''));
}

// ---------------------------------------------------------------- the YM2149
{
  const { m, at, run } = start(asm`
start:	move.w	#0x80,-(sp)		| Giaccess(data, register | $80): write
	move.w	#0x1c,-(sp)
	xbios	28,6
	move.w	#0x81,-(sp)
	move.w	#0x01,-(sp)
	xbios	28,6
	pea	tone			| the rest by the chip's registers, in supervisor mode
	xbios	38,6
	clr.w	-(sp)			| Giaccess(0, register 0): read
	clr.w	-(sp)
	xbios	28,6
	move.w	d0,r_reg0
	waitquit
	move.w	#0x88,-(sp)		| channel A's volume off
	clr.w	-(sp)
	xbios	28,6
	pterm0
tone:	move.b	#7,0xffff8800		| the mixer: tone A on (ports' directions kept)
	move.b	0xffff8800,d0
	and.b	#0xc0,d0
	or.b	#0x3e,d0
	move.b	d0,0xffff8802
	move.b	#8,0xffff8800
	move.b	#15,0xffff8802
	move.b	#8,0xffff8800
	move.b	0xffff8800,r_reg8
	rts
	.bss
r_reg0:	.ds.w	1
r_reg8:	.ds.b	1
quit:	.ds.b	1
`);
  run(2);
  m.sound.take();
  run(10);
  const s = m.sound.take();
  let lo = 1e9, hi = -1e9;
  for (let i = 0; i < s.length; i += 2) { lo = Math.min(lo, s[i]); hi = Math.max(hi, s[i]); }
  check('YM: registers written through Giaccess and the chip', m.sound.regs[0] === 0x1c && m.sound.regs[1] === 1 && (m.sound.regs[7] & 0x3f) === 0x3e, Array.from(m.sound.regs.slice(0, 9)).map((v) => hex(v, 2)).join(' '));
  check('YM: registers read back', (m.peekWord(at('r_reg0')) & 0xff) === 0x1c && m.peek(at('r_reg8')) === 15, `${hex(m.peekWord(at('r_reg0')), 4)} ${m.peek(at('r_reg8'))}`);
  check('YM: a tone is heard', s.length > 9000 && hi - lo > 0.3, `${s.length} samples, ${lo.toFixed(3)} to ${hi.toFixed(3)}`);
  m.poke(at('quit'), 1);
  run(3);
  check('YM: the program ends with port A as it was', m.exited && m.exitCheck.ok, JSON.stringify(m.exitCheck));
}

// ---------------------------------------------------------------- the STE: scrolling, line offset, 4096 colours
{
  const { m, at, run } = start(asm`
start:	super
	move.l	0x44e,a0		| the screen
	move.w	0xffff8242,oldcol
	move.w	#0x0800,(a0)		| line 0: pixel 4
	move.w	#0x0800,176(a0)		| line 1 starts 160 + 8 + 4 words on
	move.w	#0x0f00,0xffff8242	| colour 1: the STE's brightest red
	move.b	#4,0xffff820f		| 4 words skipped a line
	move.b	#4,0xffff8265		| 4 pixels scrolled
	waitquit
	clr.b	0xffff820f
	clr.b	0xffff8265
	move.w	oldcol,0xffff8242
	pterm0
	.bss
oldcol:	.ds.w	1
quit:	.ds.b	1
`, { opts: { model: 'ste' } });
  run(3);
  const bg = m.pixel(100, 100), lit = 0xff0000ff;
  check('STE: a pixel scrolled 4 to the left', m.pixel(0, 0) === lit && m.pixel(1, 0) === bg && m.pixel(4, 0) === bg, `${hex(m.pixel(0, 0))} ${hex(m.pixel(4, 0))}`);
  check('STE: the line offset ($FF820F) and the 4 words fetched for the scroll', m.pixel(0, 1) === lit && m.pixel(0, 2) === bg, hex(m.pixel(0, 1)));
  check('STE: 4 bits a gun', m.peekWord(0xff8242) === 0x0f00 && m.peek(0xff820f) === 4 && m.peek(0xff8265) === 4, hex(m.peekWord(0xff8242), 4));
  m.poke(at('quit'), 1);
  run(3);
  check('STE: the program puts the registers back', m.exited && m.exitCheck.ok, JSON.stringify(m.exitCheck));
  const st = new AtariST();
  st.pokeWord(0xff8242, 0x0f00);
  check('ST: 3 bits a gun', st.peekWord(0xff8242) === 0x0700);
  const ste = new AtariST({ model: 'ste' });
  ste.runFrame();
  ste.poke(0xff8205, 0x01); ste.poke(0xff8207, 0x23); ste.poke(0xff8209, 0x46);
  check('STE: the video counter can be written', ste.video.vcount === 0x012346, hex(ste.video.vcount, 6));
}

// ---------------------------------------------------------------- STE DMA sound: frame ends to Timer A and GPIP 7
{
  const { m, at, run } = start(asm`
start:	super
	move.l	0x134,olda
	move.l	0x13c,old7
	move.b	0xfffffa07,oldiera
	move.b	0xfffffa13,oldimra
	lea	snd,a0			| a ramp of 1000 bytes
	move.w	#999,d0
fill:	move.b	d0,(a0)+
	dbra	d0,fill
	move.l	#snd,d0			| the frame's start
	swap	d0
	move.b	d0,0xffff8903
	move.l	#snd,d0
	lsr.w	#8,d0
	move.b	d0,0xffff8905
	move.l	#snd,d0
	move.b	d0,0xffff8907
	move.l	#snd+1000,d0		| and end
	swap	d0
	move.b	d0,0xffff890f
	move.l	#snd+1000,d0
	lsr.w	#8,d0
	move.b	d0,0xffff8911
	move.l	#snd+1000,d0
	move.b	d0,0xffff8913
	move.b	#0x81,0xffff8921	| mono, 12517 Hz
	move.w	#0x2700,sr
	clr.b	0xfffffa19
	move.l	#timera,0x134
	move.l	#gpip7,0x13c
	move.b	#1,0xfffffa1f		| Timer A: every frame's end
	move.b	#8,0xfffffa19		| event count mode
	or.b	#0xa0,0xfffffa07	| Timer A and GPIP 7
	or.b	#0xa0,0xfffffa13
	move.w	#0x2300,sr
	move.b	#3,0xffff8901		| play, and loop
	waitquit
	clr.b	0xffff8901
	move.w	#0x2700,sr
	clr.b	0xfffffa19
	move.b	oldiera,0xfffffa07
	move.b	oldimra,0xfffffa13
	move.l	olda,0x134
	move.l	old7,0x13c
	move.w	#0x2300,sr
	pterm0
timera:	addq.w	#1,cnt_a
	bclr	#5,0xfffffa0f
	rte
gpip7:	addq.w	#1,cnt_7
	bclr	#7,0xfffffa0f
	rte
	.bss
olda:	.ds.l	1
old7:	.ds.l	1
cnt_a:	.ds.w	1
cnt_7:	.ds.w	1
oldiera:	.ds.b	1
oldimra:	.ds.b	1
quit:	.ds.b	1
	.even
snd:	.ds.b	1000
`, { opts: { model: 'ste' } });
  run(1);
  m.sound.take();
  const t0 = m.time;
  run(50);
  const secs = m.time - t0;
  const ca = m.peekWord(at('cnt_a')), c7 = m.peekWord(at('cnt_7'));
  const want = secs * 12517 / 1000;
  check('DMA sound: a frame end each 1000 samples to Timer A', Math.abs(ca - want) <= 1.5, `${ca} in ${secs.toFixed(3)} s, about ${want.toFixed(1)} wanted`);
  check('DMA sound: and to GPIP 7', Math.abs(c7 - ca) <= 1, `${c7} ${ca}`);
  const s = m.sound.take();
  let lo = 1e9, hi = -1e9;
  for (let i = 0; i < s.length; i++) { lo = Math.min(lo, s[i]); hi = Math.max(hi, s[i]); }
  check('DMA sound: it is heard', hi - lo > 0.2, `${lo.toFixed(3)} to ${hi.toFixed(3)}`);
  const pos = (m.peek(0xff8909) << 16) | (m.peek(0xff890b) << 8) | m.peek(0xff890d);
  check('DMA sound: the counter is in the frame', pos >= at('snd') && pos <= at('snd') + 1000, hex(pos, 6));
  m.poke(at('quit'), 1);
  run(3);
  check('DMA sound: the program puts it all back', m.exited && m.exitCheck.ok, JSON.stringify(m.exitCheck));
  // the Microwire: the LMC1992's master volume
  const b = new AtariST({ model: 'ste' });
  b.pokeWord(0xff8924, 0x07ff);
  b.pokeWord(0xff8922, 0x4c0 | 20); // master volume: -40 dB
  b.runFrame();
  // (once sent, the data register has shifted out to 0 and the mask has turned back round, as
  // programs and EmuTOS wait for)
  check('Microwire: the master volume set', b.sound.master === 20 && b.peekWord(0xff8922) === 0 && b.peekWord(0xff8924) === 0x07ff, `${b.sound.master} ${hex(b.peekWord(0xff8922), 4)} ${hex(b.peekWord(0xff8924), 4)}`);
}

// ---------------------------------------------------------------- the blitter
{
  const SRC = asm`
start:	super
	move.l	d0,oldssp
	move.w	#-1,-(sp)		| Blitmode(-1)
	xbios	64,4
	move.w	d0,r_mode
	lea	0xffff8a00,a6
	| copy: 4 words by 2 lines
	move.w	#2,0x20(a6)
	move.w	#2,0x22(a6)
	move.l	#src,0x24(a6)
	move.w	#-1,0x28(a6)
	move.w	#-1,0x2a(a6)
	move.w	#-1,0x2c(a6)
	move.w	#2,0x2e(a6)
	move.w	#2,0x30(a6)
	move.l	#dst,0x32(a6)
	move.w	#4,0x36(a6)
	move.w	#2,0x38(a6)
	move.b	#2,0x3a(a6)		| HOP: the source
	move.b	#3,0x3b(a6)		| OP: copy
	clr.b	0x3d(a6)
	move.b	#0xc0,0x3c(a6)		| busy, hog
	bsr	wait
	| fill: 3 words with the end masks
	move.w	#0x00ff,0x28(a6)
	move.w	#0xffff,0x2a(a6)
	move.w	#0xff00,0x2c(a6)
	move.l	#fill,0x32(a6)
	move.w	#3,0x36(a6)
	move.w	#1,0x38(a6)
	move.b	#15,0x3b(a6)		| OP: all ones
	move.b	#0xc0,0x3c(a6)
	bsr	wait
	| halftone: a word by 4 lines
	lea	ht,a0
	moveq	#15,d0
	move.l	a6,a1
copyht:	move.w	(a0)+,(a1)+
	dbra	d0,copyht
	move.w	#-1,0x28(a6)
	move.l	#half,0x32(a6)
	move.w	#1,0x36(a6)
	move.w	#4,0x38(a6)
	move.b	#1,0x3a(a6)		| HOP: halftone
	move.b	#3,0x3b(a6)
	move.b	#0xc0,0x3c(a6)		| (from halftone line 0)
	bsr	wait
	| skew 4, the first source word fetched first (FXSR)
	move.w	#-1,0x28(a6)
	move.w	#-1,0x2a(a6)
	move.w	#-1,0x2c(a6)
	move.l	#ssrc,0x24(a6)
	move.l	#sdst,0x32(a6)
	move.w	#2,0x36(a6)
	move.w	#1,0x38(a6)
	move.b	#2,0x3a(a6)
	move.b	#3,0x3b(a6)
	move.b	#0x84,0x3d(a6)
	move.b	#0xc0,0x3c(a6)
	bsr	wait
	move.l	oldssp,-(sp)
	gemdos	0x20,6
	pterm0
wait:	btst	#7,0x3c(a6)
	bne.s	wait
	rts
	.data
src:	.dc.w	0x1111,0x2222,0x3333,0x4444,0x5555,0x6666,0x7777,0x8888
dst:	.dc.w	0,0,0,0,0,0,0,0
fill:	.dc.w	0xaaaa,0xaaaa,0xaaaa
ht:	.dc.w	0x0101,0x0202,0x0303,0x0404,0x0505,0x0606,0x0707,0x0808
	.dc.w	0x0909,0x0a0a,0x0b0b,0x0c0c,0x0d0d,0x0e0e,0x0f0f,0x1010
half:	.dc.w	0,0,0,0
ssrc:	.dc.w	0x1234,0x5678,0x9abc
sdst:	.dc.w	0,0
	.bss
oldssp:	.ds.l	1
r_mode:	.ds.w	1
quit:	.ds.b	1
`;
  for (const opts of [{ model: 'ste' }, { model: 'megast' }]) {
    const { m, at, run } = start(SRC, { opts });
    run(5);
    const words = (l, n) => Array.from({ length: n }, (_, i) => m.peekWord(at(l) + i * 2));
    const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    const show = (a) => a.map((v) => hex(v, 4)).join(' ');
    const name = opts.model === 'ste' ? 'STE' : 'Mega ST';
    check(`${name} blitter: the program ends`, m.exited && !m.error && m.exitCheck.ok, m.error || JSON.stringify(m.exitCheck));
    check(`${name} blitter: Blitmode says it is there`, (m.peekWord(at('r_mode')) & 2) !== 0);
    check(`${name} blitter: copy`, eq(words('dst', 8), words('src', 8)), show(words('dst', 8)));
    check(`${name} blitter: fill with the end masks`, eq(words('fill', 3), [0xaaff, 0xffff, 0xffaa]), show(words('fill', 3)));
    check(`${name} blitter: halftone, a line at a time`, eq(words('half', 4), [0x0101, 0x0202, 0x0303, 0x0404]), show(words('half', 4)));
    check(`${name} blitter: skew with FXSR`, eq(words('sdst', 2), [0x4567, 0x89ab]), show(words('sdst', 2)));
  }
  const { m, run } = start(SRC);
  run(5);
  check('a plain ST has no blitter: a bus error (bombs)', /bus error/.test(m.error || ''), m.error);
}

// ---------------------------------------------------------------- crashes: bombs
for (const [name, src, opts, want] of [
  ['an odd address: an address error', asm`
start:	lea	start+1(pc),a0
	move.w	(a0),d0
	pterm0
	.bss
quit:	.ds.b	1
`, {}, /address error at \$0081/],
  ['the hardware from user mode: a bus error', asm`
start:	move.w	0xffff8240,d0
	pterm0
	.bss
quit:	.ds.b	1
`, {}, /bus error/],
  ['the STE\'s DMA sound on an ST: a bus error', asm`
start:	super
	move.b	0xffff8901,d0
	pterm0
	.bss
quit:	.ds.b	1
`, {}, /bus error/],
  ['an illegal instruction', asm`
start:	.dc.w	0x4afc
	.bss
quit:	.ds.b	1
`, {}, /illegal instruction/],
  ['division by zero', asm`
start:	moveq	#0,d1
	divu	d1,d0
	.bss
quit:	.ds.b	1
`, {}, /division by zero/],
]) {
  const { m, run } = start(src, { opts });
  run(5);
  check(`bombs: ${name}`, m.exited && want.test(m.error || ''), m.error);
}

// ---------------------------------------------------------------- the exit check
{
  const { m, run } = start(asm`
start:	super
	move.l	#0xfc1234,0x100
	move.w	#0x123,0xffff8240
	move.b	#0,0xffff820a
	pterm0
	.bss
quit:	.ds.b	1
`);
  run(5);
  const d = m.exitCheck ? m.exitCheck.differences.join('; ') : '';
  check('the exit check: what was left changed', m.exited && !m.exitCheck.ok && /vector \$100/.test(d) && /colour 0/.test(d) && /sync/.test(d), d);
}

// ---------------------------------------------------------------- the debugger's traps
{
  const { m, at, run } = start(asm`
start:	moveq	#5,d0
here:	move.w	#1,flag
there:	addq.w	#1,d0
	move.w	d0,seen
	pterm0
	.bss
seen:	.ds.w	1
flag:	.ds.w	1
quit:	.ds.b	1
`, { before: (m) => { m.cpu.trapFlags = new Uint8Array(1 << 24); } });
  const hits = [];
  m.cpu.trapFlags[at('here')] = 1;
  m.cpu.trapFlags[at('there')] = 1;
  m.cpu.onTrap = (pc) => {
    hits.push({ pc, d0: m.cpu.d[0] });
    if (pc === at('here')) { m.cpu.pc = at('there'); return true; } // skipped, and on to the next
    return false;
  };
  run(5);
  check('traps: each trapped instruction reported before it runs', hits.length === 2 && hits[0].pc === at('here') && hits[0].d0 === 5 && hits[1].pc === at('there'), JSON.stringify(hits));
  check('traps: a true return skips it', m.peekWord(at('flag')) === 0 && m.peekWord(at('seen')) === 6 && m.exited);
}

// ---------------------------------------------------------------- save states
{
  const { m, at, run } = start(asm`
start:	super
	move.l	0x44e,a0
loop:	addq.l	#1,count
	move.l	count,d0
	move.w	d0,(a0)+
	cmp.l	#0x80000,count
	bne.s	more
	move.l	0x44e,a0
more:	move.w	d0,0xffff8240
	tst.b	quit
	beq.s	loop
	move.w	#0,0xffff8240
	pterm0
	.bss
count:	.ds.l	1
quit:	.ds.b	1
`);
  run(5);
  const s = structuredClone(m.saveState());
  run(5);
  const a = { count: m.peekLong(at('count')), fb: m.video.fb.slice(), cycles: m.cpu.cycles, sound: m.sound.take().length };
  m.loadState(s);
  m.sound.take();
  run(5);
  const b = { count: m.peekLong(at('count')), fb: m.video.fb, cycles: m.cpu.cycles, sound: m.sound.take().length };
  check('save states: the same after loading', a.count === b.count && a.cycles === b.cycles && a.fb.every((v, i) => v === b.fb[i]), `${a.count} ${b.count} ${a.cycles} ${b.cycles}`);
  const n = new AtariST({ model: 'ste' });
  let refused = false;
  try { n.loadState(s); } catch { refused = true; }
  check('save states: another model\'s refused', refused);
}

// ---------------------------------------------------------------- models, memory, cookies, the Mega STE
{
  const cookie = (m, name) => {
    for (let p = m.peekLong(0x5a0); m.peekLong(p); p += 8) {
      if (String.fromCharCode(m.peek(p), m.peek(p + 1), m.peek(p + 2), m.peek(p + 3)) === name) return m.peekLong(p + 4);
    }
    return null;
  };
  const want = { st: [0, 0x80000, 0x104], '1040': [0, 0x100000, 0x104], megast: [0, 0x100000, 0x104], ste: [0x10000, 0x100000, 0x162], megaste: [0x10010, 0x100000, 0x206] };
  for (const [model, [mch, ram, ver]] of Object.entries(want)) {
    const m = new AtariST({ model });
    const os = m.peekLong(0x4f2);
    check(`${model}: _MCH, phystop and the OS header's version`, cookie(m, '_MCH') === mch && m.peekLong(0x42e) === ram && m.peekWord(os + 2) === ver && m.peekLong(4) === m.peekLong(os + 4),
      `${hex(cookie(m, '_MCH'))} ${hex(m.peekLong(0x42e))} ${hex(m.peekWord(os + 2), 4)}`);
  }
  const m4 = new AtariST({ model: 'ste', memory: 4096 });
  check('4 MB', m4.peekLong(0x42e) === 0x400000 && m4.video.base === 0x400000 - 0x8000);
  const mste = new AtariST({ model: 'megaste' });
  mste.poke(0xff8e21, 3);
  check('Mega STE: 16 MHz and the cache ($FF8E21)', mste.cpu.speed === 2 && (mste.peek(0xff8e21) & 3) === 3);
  const med = new AtariST();
  med.poke(0xff8260, 1);
  med.runFrame(); med.runFrame();
  check('medium resolution: a 768-pixel-wide picture', med.screenshot().width === 768 && med.screenshot().height === 276);
}

// ---------------------------------------------------------------- the GLUE and Shifter to the cycle
// The registers written at chosen cycles of a line (the CPU waiting in STEmu's ROM): a colour
// changed part way along a line, the borders opened, the lines' lengths
{
  // to cycle c of line n (the next time it comes): true if there exactly
  const to = (m, n, c) => {
    const v = m.video;
    while (v.line !== n) m.runLine();
    m.runCycles(c - (m.cpu.cycles - v.lineStart));
    return m.cpu.cycles - v.lineStart === c;
  };
  // writes ([cycle, address, value, 'b' or 'w']) on line n of a frame; the bytes DE read on it
  const line = (m, n, writes) => {
    const v = m.video;
    let ok = to(m, n, 0);
    v.lastLineBytes = 0;
    for (const [c, a, val, size] of writes) {
      ok = to(m, n, c) && ok;
      if (size === 'w') m.pokeWord(a, val); else m.poke(a, val);
    }
    while (v.line === n) m.runLine();
    return ok ? v.lastLineBytes : -1;
  };
  const SYNC = 0xff820a, RES = 0xff8260;
  const cases = [
    ['a normal line: 160 bytes', [], 160],
    ['60 Hz over cycle 52: DE from 52, 162 bytes', [[40, SYNC, 0], [60, SYNC, 2]], 162],
    ['60 Hz over cycle 372: DE to 372, 158 bytes', [[300, SYNC, 0], [400, SYNC, 2]], 158],
    ['60 Hz from cycle 56: no DE, 0 bytes', [[56, SYNC, 0], [100, SYNC, 2]], 0],
    ['high resolution over cycle 164: DE to 164, 54 bytes', [[100, RES, 2], [200, RES, 0]], 54],
    ['the left border: high resolution over cycle 4, 186 bytes', [[0, RES, 2], [8, RES, 0]], 186],
    ['the right border: 60 Hz from cycle 376, 204 bytes', [[376, SYNC, 0], [384, SYNC, 2]], 204],
    ['both side borders: 230 bytes', [[0, RES, 2], [8, RES, 0], [376, SYNC, 0], [384, SYNC, 2]], 230],
  ];
  for (const [name, writes, want] of cases) {
    const m = new AtariST();
    m.runFrame();
    const v = m.video;
    const orig = v.endDisplay.bind(v);
    v.endDisplay = (e) => { orig(e); v.lastLineBytes = v.bytes(); };
    v.lastLineBytes = 0;
    const got = line(m, 100, writes);
    check(`GLUE: ${name}`, got === want, `${got}`);
  }
  {
    // the counter moved on by the line's bytes; the line after it reads from there
    const m = new AtariST();
    m.runFrame();
    const v = m.video;
    to(m, 100, 200);
    const a = v.counterNow(m.cpu.cycles);
    line(m, 100, [[376, SYNC, 0], [384, SYNC, 2]]);
    to(m, 101, 10);
    const b = v.counterNow(m.cpu.cycles);
    check('GLUE: the counter after a 204-byte line', b === ((a - 72) + 204), `${hex(a, 6)} ${hex(b, 6)}`);
  }
  {
    // 60 Hz over cycle 508: a line of 508 cycles
    const m = new AtariST();
    m.runFrame();
    const v = m.video;
    to(m, 100, 500);
    m.poke(SYNC, 0);
    to(m, 100, 507);
    const start = v.lineStart;
    m.runCycles(4);
    m.poke(SYNC, 2);
    check('GLUE: 60 Hz over cycle 508, a line of 508 cycles', v.line === 101 && v.lineStart - start === 508, `${v.line} ${v.lineStart - start}`);
  }
  {
    // a colour changed at cycles 200 and 300 of line 100 (row 37): shown from the pixel the
    // Shifter shows then (a pixel a cycle, the picture's first at cycle 96), in the border too
    const m = new AtariST();
    m.runFrame();
    const v = m.video;
    const rgb = (x, y) => m.pixel(x, y) & 0xffffff;
    line(m, 100, [[0, 0xff8240, 0x000, 'w'], [200, 0xff8240, 0x700, 'w'], [300, 0xff8240, 0x070, 'w']]);
    m.runFrame();
    const red = 0x0000ff, green = 0x00ff00;
    const okRow = rgb(103, 37) === 0 && rgb(104, 37) === red && rgb(203, 37) === red && rgb(204, 37) === green && rgb(319, 37) === green;
    const right = v.fb[(37 + 63 - v.fbFirst) * v.width + v.width - 1] & 0xffffff;
    const left = v.fb[(37 + 63 - v.fbFirst) * v.width] & 0xffffff;
    check('Shifter: a colour changed part way along a line, where it changed', okRow && right === green && left === 0,
      `${hex(rgb(103, 37), 6)} ${hex(rgb(104, 37), 6)} ${hex(rgb(204, 37), 6)} ${hex(right, 6)}`);
    check('Shifter: the next line in the colour last set', rgb(0, 38) === green && (v.fb[(38 + 63 - v.fbFirst) * v.width] & 0xffffff) === green);
  }
  {
    // both side borders open on line 100: the frames after it are 464 wide, the line's first
    // word shown 4 pixels from the left, 52 pixels before a normal line's
    const m = new AtariST();
    m.runFrame();
    const v = m.video;
    m.pokeWord(0xff8242, 0x700);
    const addr = v.base + 37 * 160;
    for (let f = 0; f < 2; f++) {
      m.pokeWord(addr, 0xffff); // (plane 0 of the line's first 16 pixels: colour 1)
      line(m, 100, [[0, RES, 2], [8, RES, 0], [376, SYNC, 0], [384, SYNC, 2]]);
      m.runFrame();
    }
    const lf = v.lastFrame;
    const row = (37 + 63 - v.fbFirst) * v.width;
    const red = 0xff0000ff;
    const px = (x) => v.fb[row + x] >>> 0;
    check('Shifter: side borders opened, the frame 464 wide', lf.leftOpen === 1 && lf.rightOpen === 1 && lf.wide && v.width === 464 && m.screenshot().width === 464, JSON.stringify(lf));
    check('Shifter: the left border\'s line shown from 52 pixels further left', px(3) !== red && px(4) === red && px(19) === red && px(20) !== red && px(v.left) !== red,
      [3, 4, 19, 20, v.left].map((x) => hex(px(x), 8)).join(' '));
    for (let f = 0; f < 51; f++) m.runFrame();
    check('Shifter: 50 frames without, the frame 384 wide again', v.width === 384 && !v.wide, `${v.width}`);
  }
}

prune();
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
