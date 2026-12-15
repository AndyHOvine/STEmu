// The floppy controller at register level, and a real TOS booted: EmuTOS (web/roms/emutos.img,
// see web/roms/README.md) to its desktop on an ST and an STE, a disk's boot sector and AUTO
// folder run under it, a program that takes the machine over and gives it back with another
// writing a file to the disk after it, the memory controller's size test, the Mega STE's clock;
// the monochrome monitor (high resolution at 71 Hz, with and without EmuTOS) and the console's
// cursor.
// The 68000 programs are made by prg.mjs and kept in tools/test/programs/ (group 'tos').
// GPL v2 or later, see LICENSE.
//
// The programs leave what they saw for the tests in the post-mortem area's unused end
// ($3F0-$3FF: TOS writes the area below it only after a crash).

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AtariST } from '../../web/js/emu/st.js';
import { readDisk } from '../../web/js/emu/disk.js';
import { crc16 } from '../../web/js/emu/fdc.js';
import { FONT8 } from '../../web/js/emu/font.js';
import { makeDisk } from '../mkdisk.mjs';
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
const tag = (s) => ((s.charCodeAt(0) << 24) | (s.charCodeAt(1) << 16) | (s.charCodeAt(2) << 8) | s.charCodeAt(3)) >>> 0;
const prg = (src) => program(PRELUDE + src, { group: 'tos' }).bytes;

const PRELUDE = asm`
	.macro	gemdos fn, pop
	move.w	#\fn,-(sp)
	trap	#1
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
	.text
`;

// ---------------------------------------------------------------- the WD1772 and DMA, without TOS
// a program driving the controller's registers itself: restore, seek, read a sector, write
// one, a sector that isn't there, format a track (write track), read it back (read track) and
// read an ID (read address); each status, the DMA's address after a read
const FDC = asm`
start:	super
	move.l	0x4ba.w,r_t0		| _hz_200 at the start
	lea	0xffff8604.w,a5		| the controller's register
	lea	0xffff8606.w,a6		| the DMA's mode and status
	move.b	#14,0xffff8800.w	| drive A, side 0 (port A: bit 0 high side 0, bit 1 low drive A)
	move.b	0xffff8800.w,d0
	move.b	d0,r_porta
	and.b	#0xf8,d0
	or.b	#5,d0
	move.b	d0,0xffff8802.w
	move.w	#0x80,(a6)
	move.w	#0x03,(a5)		| restore, spin-up, 3 ms steps
	bsr	wait
	move.w	d1,r_irq
	move.w	(a5),r_restore
	move.l	0x4ba.w,r_t1		| (the spin-up's time)
	move.w	#0x86,(a6)		| seek to track 5
	move.w	#5,(a5)
	move.w	#0x80,(a6)
	move.w	#0x17,(a5)		| (with verify)
	bsr	wait
	move.w	(a5),r_seek
	move.w	#0x82,(a6)
	move.w	(a5),r_track
	move.l	#buf1,d0		| read sector 3 into buf1
	bsr	setdma
	move.w	#0x190,(a6)
	move.w	#0x90,(a6)		| (read: the direction changed, the DMA emptied)
	move.w	#1,(a5)			| 1 sector
	move.w	#0x84,(a6)
	move.w	#3,(a5)
	move.w	#0x80,(a6)
	move.w	#0x80,(a5)		| read sector
	bsr	wait
	move.w	(a5),r_read
	move.w	(a6),r_dma
	moveq	#0,d0
	move.b	0xffff8609.w,d0
	lsl.l	#8,d0
	move.b	0xffff860b.w,d0
	lsl.l	#8,d0
	move.b	0xffff860d.w,d0
	move.l	d0,r_addr
	move.l	#buf2,d0		| write buf2 to sector 4
	bsr	setdma
	move.w	#0x90,(a6)
	move.w	#0x190,(a6)		| (write)
	move.w	#1,(a5)
	move.w	#0x184,(a6)
	move.w	#4,(a5)
	move.w	#0x180,(a6)
	move.w	#0xa0,(a5)		| write sector
	bsr	wait
	move.w	(a5),r_write
	move.l	#buf1,d0		| sector 12 isn't on the track
	bsr	setdma
	move.w	#0x190,(a6)
	move.w	#0x90,(a6)
	move.w	#1,(a5)
	move.w	#0x84,(a6)
	move.w	#12,(a5)
	move.w	#0x80,(a6)
	move.w	#0x88,(a5)		| (h: the motor is on)
	bsr	wait
	move.w	(a5),r_rnf
	move.w	#0x86,(a6)		| to track 6, to format it
	move.w	#6,(a5)
	move.w	#0x80,(a6)
	move.w	#0x13,(a5)
	bsr	wait
	move.l	#fmt,d0
	bsr	setdma
	move.w	#0x90,(a6)
	move.w	#0x190,(a6)
	move.w	#14,(a5)		| 14 sectors' worth of bytes
	move.w	#0x180,(a6)
	move.w	#0xf0,(a5)		| write track
	bsr	wait
	move.w	(a5),r_format
	move.l	#buf3,d0		| read track 6 back
	bsr	setdma
	move.w	#0x190,(a6)
	move.w	#0x90,(a6)
	move.w	#13,(a5)
	move.w	#0x80,(a6)
	move.w	#0xe0,(a5)		| read track
	bsr	wait
	move.w	(a5),r_rtrack
	move.w	#0x80,(a6)
	move.w	#0xc0,(a5)		| read address
	bsr	wait
	move.w	(a5),r_raddr
	move.w	#0x84,(a6)
	move.w	(a5),r_idtrack		| (its track, in the sector register)
	move.w	#0x80,(a6)
	move.w	#0xd0,(a5)		| force interrupt: the type I status again
	move.w	(a5),r_forced
	move.l	0x4ba.w,r_t2
	move.b	#14,0xffff8800.w	| port A back as it was
	move.b	r_porta,0xffff8802.w
	move.b	#1,done
	pterm0

| until INTRQ (GPIP 5 low); d1 0 if it came
wait:	move.l	#400000,d1
1:	btst	#5,0xfffffa01.w
	beq.s	2f
	subq.l	#1,d1
	bne.s	1b
	moveq	#-1,d1
	rts
2:	moveq	#0,d1
	rts

setdma:	move.b	d0,0xffff860d.w
	lsr.l	#8,d0
	move.b	d0,0xffff860b.w
	lsr.l	#8,d0
	move.b	d0,0xffff8609.w
	rts

	.data
	.even
buf2:	.rept	128
	.long	0x57524954		| "WRIT"
	.endr
| a track as TOS's Flopfmt writes it: 9 sectors, each filled with $40 + its number
fmt:	.rept	60
	.byte	0x4e
	.endr
	.irp	sec,1,2,3,4,5,6,7,8,9
	.rept	12
	.byte	0
	.endr
	.byte	0xf5,0xf5,0xf5,0xfe,6,0,\sec,2,0xf7
	.rept	22
	.byte	0x4e
	.endr
	.rept	12
	.byte	0
	.endr
	.byte	0xf5,0xf5,0xf5,0xfb
	.rept	512
	.byte	0x40+\sec
	.endr
	.byte	0xf7
	.rept	40
	.byte	0x4e
	.endr
	.endr
	.rept	1600
	.byte	0x4e
	.endr
	.bss
	.even
buf1:	.ds.b	512
buf3:	.ds.b	7168
r_t0:	.ds.l	1
r_t1:	.ds.l	1
r_t2:	.ds.l	1
r_addr:	.ds.l	1
r_irq:	.ds.w	1
r_restore:	.ds.w	1
r_seek:	.ds.w	1
r_track:	.ds.w	1
r_read:	.ds.w	1
r_dma:	.ds.w	1
r_write:	.ds.w	1
r_rnf:	.ds.w	1
r_format:	.ds.w	1
r_rtrack:	.ds.w	1
r_raddr:	.ds.w	1
r_idtrack:	.ds.w	1
r_forced:	.ds.w	1
r_porta:	.ds.b	1
done:	.ds.b	1
`;

function fdcRun(opts, diskOpts = {}) {
  const p = program(PRELUDE + FDC, { group: 'tos' });
  const disk = makeDisk({ files: { 'DATA.BIN': new Uint8Array(20000).map((_, i) => i * 7) } });
  // a recognisable sector 3 on track 5, side 0
  const o = ((5 * 2 + 0) * 9 + 2) * 512;
  for (let i = 0; i < 512; i++) disk[o + i] = (i * 13 + 1) & 0xff;
  const m = new AtariST(opts);
  const d = m.insertDisk(disk, { name: 'FDC.ST', files: false, ...diskOpts });
  let writes = 0;
  m.onDiskWrite = () => { writes++; };
  const prog = m.loadPrg(p.bytes, { name: 'FDC.PRG' });
  const at = (l) => prog.text + p.syms[l];
  for (let i = 0; i < 1500 && !m.exited; i++) m.runFrame();
  return { m, d, at, writes, original: disk };
}

{
  const { m, d, at, writes } = fdcRun({ model: 'st' });
  const W = (l) => m.peekWord(at(l));
  check('FDC: the program ran to its end', m.exited && m.peek(at('done')) === 1 && !m.error, `${m.exited} ${m.error}`);
  check('FDC: restore ends with INTRQ on GPIP 5', W('r_irq') === 0, hex(W('r_irq'), 4));
  check('FDC: restore\'s status: motor on, spun up, track 0', (W('r_restore') & 0xa5) === 0xa4, hex(W('r_restore'), 2));
  check('FDC: seek with verify finds track 5', (W('r_seek') & 0x19) === 0 && W('r_track') === 5, `${hex(W('r_seek'), 2)} ${W('r_track')}`);
  const buf1 = at('buf1');
  let same = true;
  for (let i = 0; i < 512; i++) if (m.peek(buf1 + i) !== ((i * 13 + 1) & 0xff)) same = false;
  // (buf1 was read into again by the sector that isn't there: nothing came, so it is as read)
  check('FDC: read sector brings track 5\'s sector 3 by DMA', same && (W('r_read') & 0x1d) === 0, hex(W('r_read'), 2));
  check('FDC: the DMA\'s address counted on 512 bytes, its count to 0, no error', m.peekLong(at('r_addr')) === buf1 + 512 && (W('r_dma') & 3) === 1, `${hex(m.peekLong(at('r_addr')), 6)} ${hex(W('r_dma'), 4)}`);
  const o4 = d.offset(5, 0, 4);
  check('FDC: write sector puts the DMA\'s bytes into the image', text(d.data.subarray(o4, o4 + 8)) === 'WRITWRIT' && (W('r_write') & 0x5d) === 0 && writes > 0, `${JSON.stringify(text(d.data.subarray(o4, o4 + 8)))} ${hex(W('r_write'), 2)} ${writes}`);
  check('FDC: a sector that isn\'t there: record not found', (W('r_rnf') & 0x10) === 0x10, hex(W('r_rnf'), 2));
  let formatted = (W('r_format') & 0x45) === 0;
  for (let s = 1; s <= 9; s++) { const o = d.offset(6, 0, s); if (d.data[o] !== 0x40 + s || d.data[o + 511] !== 0x40 + s) formatted = false; }
  check('FDC: write track formats track 6, its sectors kept in the image', formatted, hex(W('r_format'), 2));
  const raw = [];
  for (let i = 0; i < 6240; i++) raw.push(m.peek(at('buf3') + i));
  const idAt = raw.findIndex((b, i) => b === 0xa1 && raw[i + 1] === 0xa1 && raw[i + 2] === 0xa1 && raw[i + 3] === 0xfe);
  const id = raw.slice(idAt, idAt + 10);
  const crcOk = idAt >= 0 && crc16(id.slice(0, 8)) === ((id[8] << 8) | id[9]);
  const dataAt = raw.findIndex((b, i) => i > idAt && b === 0xa1 && raw[i + 3] === 0xfb);
  check('FDC: read track gives the track\'s ID fields (with their CRC) and data', crcOk && id[4] === 6 && id[6] === 1 && raw[dataAt + 4] === 0x41 && (W('r_rtrack') & 0x1d) === 0,
    `${idAt} ${id.map((b) => b.toString(16)).join(' ')} ${hex(W('r_rtrack'), 2)}`);
  check('FDC: read address puts the ID\'s track in the sector register', W('r_idtrack') === 6 && (W('r_raddr') & 0x19) === 0, `${W('r_idtrack')} ${hex(W('r_raddr'), 2)}`);
  check('FDC: force interrupt leaves the type I status (not busy, not on track 0)', (W('r_forced') & 0x05) === 0 && (W('r_forced') & 0x80), hex(W('r_forced'), 2));
  const t = m.peekLong(at('r_t2')) - m.peekLong(at('r_t0'));
  check('FDC: fastDisk (Node\'s default) takes little time', t < 60, `${t} ticks of 200 Hz`);
  check('FDC: the image as an .st again', d.bytes().length === 737280 && readDisk(d.bytes(), 'X.ST').files().get('DATA.BIN')?.length === 20000);
}
{
  // the disk at its real speed: the spin-up (6 turns) and a turn for write track and read track
  const { m, at } = fdcRun({ model: 'st', fastDisk: false });
  const spin = m.peekLong(at('r_t1')) - m.peekLong(at('r_t0'));
  const all = m.peekLong(at('r_t2')) - m.peekLong(at('r_t0'));
  check('FDC: at 300 rpm the motor spins up in 6 turns (1 to 1.2 s)', spin >= 200 && spin <= 245, `${spin} ticks`);
  check('FDC: at 300 rpm the whole program takes as long as a real ST would (2.5 to 4.5 s)', all >= 500 && all <= 900, `${all} ticks`);
}
{
  // a write-protected disk: write sector refused, the image as it was
  const { m, d, at, original } = fdcRun({ model: 'st' }, { writeProtect: true });
  const o4 = d.offset(5, 0, 4);
  let same = true;
  for (let i = 0; i < 512; i++) if (d.data[o4 + i] !== original[o4 + i]) same = false;
  check('FDC: a write-protected disk: write sector stops with the write protect bit', (m.peekWord(at('r_write')) & 0x40) && same, hex(m.peekWord(at('r_write')), 2));
}
{
  // no disk: read sector waits (no index pulses) until the program gives up
  const m = new AtariST({ model: 'st' });
  const p = program(PRELUDE + FDC, { group: 'tos' });
  const prog = m.loadPrg(p.bytes, { name: 'FDC.PRG' });
  for (let i = 0; i < 3000 && !m.exited; i++) m.runFrame();
  const r = m.peekWord(prog.text + p.syms.r_read);
  check('FDC: no disk: read sector stays busy, as on an ST (TOS times out)', m.exited && (r & 1) === 1, hex(r, 2));
}

// ---------------------------------------------------------------- the memory controller
{
  // TOS's own size test, without TOS: $FF8001 set to 2 MB + 2 MB, patterns written, and where
  // they show again tells the chips' size
  for (const [kb, want] of [[512, 0x04], [1024, 0x05], [2048, 0x08], [4096, 0x0a]]) {
    const m = new AtariST({ model: 'st', memory: kb });
    m.cpu.setSuper(1);
    m.poke(0xff8001, 0x0a);
    // as the CPU sees it now: the bytes go through the controller
    const w = (a, v) => { m.cpu.s = 1; m.write16(a, v); };
    const r = (a) => { m.cpu.s = 1; return m.read16(a); };
    let v = 0;
    for (let a = 8; a < 0x200; a += 2) { w(a, v); w(0x200000 + a, v); v = (v + 0xfa54) & 0xffff; }
    const has = (base) => { let x = 0; for (let a = base; a < base + 0x1f8; a += 2) { if (r(a) !== x) return false; x = (x + 0xfa54) & 0xffff; } return true; };
    let cfg = 0;
    for (const bank of [0x200000, 0]) {
      cfg >>= 2;
      if (has(bank + 0x40008) || has(bank + 0x208)) cfg |= 0;
      else if (has(bank + 0x80008) || has(bank + 0x408)) cfg |= 4;
      else if (has(bank + 8)) cfg |= 8;
    }
    check(`memory controller: ${kb}K found by TOS's size test ($FF8001 = ${hex(want, 2)})`, cfg === want, hex(cfg, 2));
  }
}

// ---------------------------------------------------------------- EmuTOS
const romFile = fileURLToPath(new URL('../../web/roms/emutos.img', import.meta.url));
const ROM = fs.existsSync(romFile) ? new Uint8Array(fs.readFileSync(romFile)) : null;

// the boot sector: in supervisor mode, at boot, before the AUTO folder
const BOOT = asm`
	move.l	#0x424f4f54,0x3f0.w	| "BOOT"
	rts
`;
// takes the machine over: supervisor mode, its own VBL and Timer B (a raster every 50 lines),
// its own palette and screen; after 100 VBLs gives everything back as it was and ends
const TAKEOVER = asm`
start:	super
	move.l	d0,oldssp
	move.w	sr,oldsr
	move.w	#0x2700,sr
	move.l	0x70.w,oldvbl
	move.l	0x120.w,oldtb
	move.b	0xfffffa07.w,oldiera
	move.b	0xfffffa13.w,oldimra
	move.b	0xfffffa1b.w,oldtbcr
	movem.l	0xffff8240.w,d0-d7
	movem.l	d0-d7,oldpal
	move.b	0xffff8201.w,oldscr
	move.b	0xffff8203.w,oldscr+1
	move.b	0xffff820a.w,oldsync
	move.b	0xffff8260.w,oldres
	move.l	#screen+255,d0		| its own screen: colour 1 everywhere
	clr.b	d0
	move.l	d0,a0
	move.w	#3999,d1
1:	move.l	#0xffff0000,(a0)+
	clr.l	(a0)+
	dbf	d1,1b
	lsr.l	#8,d0
	move.b	d0,0xffff8203.w
	lsr.l	#8,d0
	move.b	d0,0xffff8201.w
	clr.b	0xffff8260.w		| low resolution
	movem.l	pal,d0-d7
	movem.l	d0-d7,0xffff8240.w
	move.l	#vbl,0x70.w
	move.l	#tb,0x120.w
	clr.b	0xfffffa1b.w
	bset	#0,0xfffffa07.w		| Timer B on
	bset	#0,0xfffffa13.w
	move.l	#0x52554e53,0x3f4.w	| "RUNS"
	move.w	#0x2300,sr
2:	cmp.l	#100,vbls
	blo.s	2b
	move.w	#0x2700,sr		| everything back
	clr.b	0xfffffa1b.w
	move.b	oldiera,0xfffffa07.w
	move.b	oldimra,0xfffffa13.w
	move.b	oldtbcr,0xfffffa1b.w
	move.l	oldvbl,0x70.w
	move.l	oldtb,0x120.w
	movem.l	oldpal,d0-d7
	movem.l	d0-d7,0xffff8240.w
	move.b	oldscr,0xffff8201.w
	move.b	oldscr+1,0xffff8203.w
	move.b	oldsync,0xffff820a.w
	move.b	oldres,0xffff8260.w
	move.l	#0x54414b45,0x3f4.w	| "TAKE"
	move.l	vbls,0x3f8.w
	move.l	tbs,0x3fc.w
	move.w	oldsr,sr
	move.l	oldssp,-(sp)
	gemdos	0x20,6
	pterm0

vbl:	addq.l	#1,vbls
	clr.w	line
	move.w	#0x007,0xffff8240.w	| blue at the top
	clr.b	0xfffffa1b.w
	move.b	#50,0xfffffa21.w
	move.b	#8,0xfffffa1b.w		| Timer B: every 50 lines of the picture
	rte
tb:	addq.l	#1,tbs
	movem.l	d0/a0,-(sp)
	move.w	line,d0
	addq.w	#2,line
	lea	rasters,a0
	move.w	(a0,d0.w),0xffff8240.w
	movem.l	(sp)+,d0/a0
	move.b	#0xfe,0xfffffa0f.w	| end of interrupt (TOS's MFP: software end of interrupt)
	rte

	.data
	.even
pal:	.word	0x007,0x700,0x070,0x770,0x007,0x707,0x077,0x555
	.word	0x333,0x733,0x373,0x773,0x337,0x737,0x377,0x000
rasters:	.word	0x700,0x070,0x770,0x707,0x077,0x777
	.bss
	.even
oldssp:	.ds.l	1
oldvbl:	.ds.l	1
oldtb:	.ds.l	1
oldpal:	.ds.l	8
vbls:	.ds.l	1
tbs:	.ds.l	1
oldsr:	.ds.w	1
line:	.ds.w	1
oldscr:	.ds.b	2
oldiera:	.ds.b	1
oldimra:	.ds.b	1
oldtbcr:	.ds.b	1
oldsync:	.ds.b	1
oldres:	.ds.b	1
	.even
screen:	.ds.b	32256
`;
// runs after it: writes RESULT.TXT on the disk with what the first left in $3F0-$3FF and the
// vectors and colour 0 as they are now
const WRITE = asm`
start:	super
	move.l	d0,-(sp)
	lea	out,a1
	lea	0x3f0.w,a0		| BOOT, TAKE: as they are
	moveq	#7,d1
1:	move.b	(a0)+,(a1)+
	dbf	d1,1b
	move.b	#32,(a1)+
	move.l	0x3f8.w,d0
	bsr	hex8
	move.l	0x3fc.w,d0
	bsr	hex8
	move.l	0x70.w,d0
	bsr	hex8
	move.l	0x118.w,d0
	bsr	hex8
	moveq	#0,d0
	move.w	0xffff8240.w,d0
	bsr	hex8
	move.b	#13,(a1)+
	move.b	#10,(a1)+
	move.l	a1,d7
	sub.l	#out,d7
	gemdos	0x20,6			| (the old stack is on the stack)
	clr.w	-(sp)
	pea	name
	gemdos	0x3c,8			| Fcreate
	move.w	d0,d6
	bmi.s	9f
	pea	out
	move.l	d7,-(sp)
	move.w	d6,-(sp)
	gemdos	0x40,12			| Fwrite
	move.w	d6,-(sp)
	gemdos	0x3e,4			| Fclose
9:	pterm0

| d0 as 8 hex digits and a space at (a1)+
hex8:	moveq	#7,d2
1:	rol.l	#4,d0
	move.b	d0,d3
	and.w	#15,d3
	move.b	digits(pc,d3.w),(a1)+
	dbf	d2,1b
	move.b	#32,(a1)+
	rts
digits:	.ascii	"0123456789ABCDEF"

	.data
name:	.asciz	"A:\\RESULT.TXT"
	.bss
out:	.ds.b	128
`;

function bootTos(model, disk, frames, { memory = 0, until = null, each = null } = {}) {
  const m = new AtariST({ model, memory, tos: ROM });
  if (disk) m.insertDisk(disk, { name: 'TEST.ST' });
  let f = 0;
  for (; f < frames; f++) {
    m.runFrame();
    if (each) each(m, f);
    if (until && until(m)) break;
  }
  return { m, frames: f };
}

// the picture as a .ppm in tools/test/out/ (to look at when a test fails)
function shot(m, name) {
  const { width, height, rgba } = m.screenshot();
  const out = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) { out[i * 3] = rgba[i * 4]; out[i * 3 + 1] = rgba[i * 4 + 1]; out[i * 3 + 2] = rgba[i * 4 + 2]; }
  const dir = fileURLToPath(new URL('out/', import.meta.url));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + name + '.ppm', Buffer.concat([Buffer.from(`P6 ${width} ${height} 255\n`), out]));
  return `tools/test/out/${name}.ppm`;
}

// which of red, green and blue a colour (0xBBGGRR) is mostly
const hue = (c) => { const r = c & 0xff, g = (c >> 8) & 0xff, b = (c >> 16) & 0xff; return r > 128 && g < 64 && b < 64 ? 'red' : g > 128 && r < 64 && b < 64 ? 'green' : b > 128 && r < 64 && g < 64 ? 'blue' : 'other'; };

// the left border's colour on a line of the picture
function border(m, y) {
  const v = m.video;
  return v.fb[(y + (v.frameHz === 50 ? 63 : 34) - v.fbFirst) * v.width] & 0xffffff;
}

// the GEM desktop on the screen: the menu bar's line all black, its titles above, the
// desktop's pattern under it
function desktop(m) {
  const black = (x, y) => (m.pixel(x, y) & 0xffffff) === 0;
  let line = true, titles = 0, pattern = 0;
  for (let x = 0; x < 320; x++) {
    if (!black(x, 10)) line = false;
    for (let y = 1; y < 9; y++) if (black(x, y)) titles++;
    if (hue(m.pixel(x, 125)) === 'green') pattern++;
  }
  return line && titles > 100 && pattern > 100;
}

// ---------------------------------------------------------------- the monochrome monitor, without TOS
// Getrez, the VBLs in a second (by _hz_200), text in 8 x 16 cells, the cursor (Cursconf)
const MONO = asm`
start:	super
	xbios	4,2			| Getrez
	move.w	d0,r_rez
	move.l	0x466.w,d6		| _frclock
	move.l	0x4ba.w,d5		| _hz_200: a second
	add.l	#200,d5
1:	cmp.l	0x4ba.w,d5
	bhi.s	1b
	move.l	0x466.w,d0
	sub.l	d6,d0
	move.l	d0,r_vbls
	pea	msg
	gemdos	9,6			| Cconws
	move.w	#0,-(sp)
	move.w	#3,-(sp)
	xbios	21,6			| Cursconf: steady
	move.l	0x44e.w,a0
	move.b	2(a0),r_on		| the cursor's cell (column 2), its top row
	move.b	80*15+2(a0),r_on+1	| ... and its 16th
	move.w	#0,-(sp)
	clr.w	-(sp)
	xbios	21,6			| Cursconf: hidden
	move.b	2(a0),r_off
	pterm0
msg:	.asciz	"HI"
	.bss
r_rez:	.ds.w	1
r_vbls:	.ds.l	1
r_on:	.ds.b	2
r_off:	.ds.b	2
`;

for (const name of ['MONO.TOS', 'MONO.PRG']) {
  const p = program(PRELUDE + MONO, { group: 'tos' });
  const m = new AtariST({ model: 'st', monitor: 'mono' });
  const prog = m.loadPrg(p.bytes, { name });
  const at = (l) => prog.text + p.syms[l];
  for (let i = 0; i < 200 && !m.exited; i++) m.runFrame();
  m.runFrame(); // (the picture with the text in it: it ended during a frame)
  const tos = name.endsWith('.TOS');
  if (tos) {
    const v = m.video;
    check('Mono: the program ran to its end', m.exited && !m.error, `${m.exited} ${m.error}`);
    check('Mono: Getrez says high resolution (2)', m.peekWord(at('r_rez')) === 2, m.peekWord(at('r_rez')));
    const vbls = m.peekLong(at('r_vbls'));
    check('Mono: 71 VBLs in a second (501 lines of 224 cycles)', vbls >= 70 && vbls <= 72, vbls);
    check('Mono: the frame is 704 x 528, the picture 640 x 400 in it', v.mono && v.width === 704 && v.height === 528 && v.frameHz === 71, `${v.width} x ${v.height}, ${v.frameHz} Hz`);
    // the H in an 8 x 16 cell: each of the font's rows twice, black on white
    let same = true;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 8; x++) {
      const ink = (FONT8[72 * 8 + (y >> 1)] >> (7 - x)) & 1;
      if (((m.pixel(x, y) & 0xffffff) === 0) !== !!ink) same = false;
    }
    check('Mono: the console\'s text in 8 x 16 cells, black on white', same, shot(m, 'mono'));
    check('Mono: the border black, the picture white where nothing is drawn', (m.pixel(-8, 100) & 0xffffff) === 0 && (m.pixel(100, 100) & 0xffffff) === 0xffffff, hex(m.pixel(-8, 100), 6));
    check('Cursor: on for a .TOS program, its cell inverted (all 16 rows)', m.peek(at('r_on')) === 0xff && m.peek(at('r_on') + 1) === 0xff, hex(m.peekWord(at('r_on')), 4));
    check('Cursor: Cursconf 0 takes it away', m.peek(at('r_off')) === 0, hex(m.peek(at('r_off')), 2));
  } else check('Cursor: off for a .PRG program (Cursconf 3 doesn\'t show it)', m.peek(at('r_on')) === 0 && !m.error, hex(m.peekWord(at('r_on')), 4));
}

// the cursor blinks: a .TTP's, every 20 VBLs
{
  const p = program(PRELUDE + asm`
start:	pea	msg
	gemdos	9,6
1:	bra.s	1b
msg:	.asciz	"A"
`, { group: 'tos' });
  const m = new AtariST({ model: 'st' });
  m.loadPrg(p.bytes, { name: 'BLINK.TTP' });
  const cell = () => m.peek(((m.peek(0x44f) << 16) | (m.peek(0x450) << 8) | m.peek(0x451)) + 1);
  const seen = [];
  for (let f = 0; f < 90; f++) { m.runFrame(); seen.push(cell()); }
  let flips = 0;
  for (let f = 1; f < seen.length; f++) if (seen[f] !== seen[f - 1]) flips++;
  check('Cursor: it blinks (every 20 VBLs) after the text', flips >= 3 && flips <= 5 && seen.includes(0xff) && seen.includes(0), `${flips} changes in 90 frames`);
}

if (!ROM) {
  console.log('(EmuTOS not in web/roms/emutos.img: its tests skipped; web/roms/README.md says where it comes from)');
} else {
  const disk = makeDisk({
    files: { 'AUTO\\TAKEOVER.PRG': prg(TAKEOVER), 'AUTO\\WRITE.PRG': prg(WRITE), 'README.TXT': enc('EmuTOS test disk\r\n') },
    bootSector: program(BOOT, { boot: true, group: 'tos' }).bytes.subarray(0, 64),
    date: new Date(2026, 11, 14, 12, 0, 0),
  });
  for (const model of ['st', 'ste']) {
    let during = null;
    const t0 = Date.now();
    const { m, frames } = bootTos(model, disk, 3000, {
      until: (mm) => mm.peekLong(0x3f4) === tag('TAKE') && mm.disk.dirty && desktop(mm),
      each: (mm) => {
        // the takeover running: its palette, its screen, its rasters
        if (!during && mm.peekLong(0x3f4) === tag('RUNS')) {
          mm.runFrame(); mm.runFrame();
          during = { b20: hue(border(mm, 20)), b75: hue(border(mm, 75)), b125: hue(border(mm, 125)), c1: hue(mm.pixel(160, 100)) };
        }
      },
    });
    const ms = Date.now() - t0;
    const M = model.toUpperCase();
    check(`EmuTOS on an ${M}: no crash`, !m.cpu.halted && !m.error && m.peekLong(0x380) !== 0x12345678, `${m.error} halted ${m.cpu.halted}`);
    check(`EmuTOS on an ${M}: its memory found (phystop), the OS header in RAM points at the ROM`, m.peekLong(0x42e) === (model === 'st' ? 0x80000 : 0x100000) && m.peekLong(0x4f2) === m.tos.romBase, `${hex(m.peekLong(0x42e))} ${hex(m.peekLong(0x4f2))}`);
    check(`EmuTOS on an ${M}: the boot sector ran (in supervisor mode, at boot)`, m.peekLong(0x3f0) === tag('BOOT'), hex(m.peekLong(0x3f0)));
    // (its screen all colour 1, red; colour 0 in the border blue, then red, then green from
    // Timer B's rasters at lines 50 and 100)
    check(`EmuTOS on an ${M}: the AUTO program took the machine over (its palette, screen and Timer B rasters)`, during && during.c1 === 'red' && during.b20 === 'blue' && during.b75 === 'red' && during.b125 === 'green',
      JSON.stringify(during));
    check(`EmuTOS on an ${M}: ... and gave it back: 100 VBLs, Timer B 4 a frame`, m.peekLong(0x3f4) === tag('TAKE') && m.peekLong(0x3f8) === 100 && m.peekLong(0x3fc) >= 390 && m.peekLong(0x3fc) <= 410, `${hex(m.peekLong(0x3f4))} ${m.peekLong(0x3f8)} ${m.peekLong(0x3fc)}`);
    const file = readDisk(m.disk.bytes(), 'T.ST').files().get('RESULT.TXT');
    const words = file ? text(file).trim().split(/\s+/) : [];
    check(`EmuTOS on an ${M}: the second AUTO program wrote RESULT.TXT on the disk`, !!file && words[0] === 'BOOTTAKE', JSON.stringify(file && text(file)));
    check(`EmuTOS on an ${M}: ... with TOS's vectors back (VBL, the ACIA) and its colour 0`, words.length >= 6 && parseInt(words[3], 16) === m.peekLong(0x70) && parseInt(words[3], 16) >= m.tos.romBase && parseInt(words[4], 16) >= m.tos.romBase && parseInt(words[5], 16) === (model === 'st' ? 0x777 : 0xfff),
      words.join(' '));
    check(`EmuTOS on an ${M}: then the GEM desktop (menu bar, desktop pattern)`, desktop(m), `${frames} frames; the picture in ${shot(m, 'tos-' + model)}`);
    console.log(`(EmuTOS on an ${M}: the desktop after ${frames} frames, ${m.time.toFixed(1)} s of the ST's time at ${m.video.frameHz} Hz, ${ms} ms here)`);
  }
  // the memory sizes, as EmuTOS's own size test finds them
  for (const [model, kb] of [['1040', 1024], ['st', 2048], ['ste', 4096], ['megaste', 2048]]) {
    const { m } = bootTos(model, null, 30, { memory: kb });
    check(`EmuTOS: ${kb}K on a ${model} found by its size test`, m.peekLong(0x42e) === kb * 1024 && m.peek(0x424) === m.mmuConfig, `${hex(m.peekLong(0x42e))} ${hex(m.peek(0x424), 2)}`);
  }
  // the monochrome monitor: EmuTOS in high resolution to its desktop
  for (const model of ['st', 'ste']) {
    const m = new AtariST({ model, tos: ROM, monitor: 'mono' });
    m.insertDisk(makeDisk({ label: 'MONO' }), { name: 'MONO.ST' });
    const white = (x, y) => (m.pixel(x, y) & 0xffffff) === 0xffffff;
    // (the menu bar's line all black under its titles, the desktop's grey dither under that)
    const desk = () => {
      let line = 0, titles = 0, dither = 0;
      for (let x = 0; x < 640; x++) {
        for (let y = 14; y < 22; y++) if (!white(x, y)) { line++; break; }
        for (let y = 2; y < 14; y++) if (!white(x, y)) titles++;
        if (white(x, 200) !== white(x, 201) && white(x, 200) !== white(x + 1, 200)) dither++;
      }
      return line === 640 && titles > 200 && dither > 500;
    };
    let f = 0;
    for (; f < 2000 && !desk(); f++) m.runFrame();
    check(`Mono: EmuTOS on an ${model.toUpperCase()} to its desktop in 640 x 400 (Getrez 2, 71 Hz)`, desk() && m.video.res === 2 && m.video.frameHz === 71 && m.peek(0x44c) === 2, `${f} frames; the picture in ${shot(m, 'tos-mono-' + model)}`);
  }
  // the Mega STE: its clock, cookie and 16 MHz register
  {
    const start = new Date(2026, 11, 14, 9, 41, 30);
    const m = new AtariST({ model: 'megaste', tos: ROM, startTime: start });
    for (let f = 0; f < 200; f++) m.runFrame();
    const d = (r) => m.peek(0xfffc21 + r * 2) & 15;
    const mins = d(2) + d(3) * 10, hours = d(4) + d(5) * 10, year = 1980 + d(11) + d(12) * 10;
    check('Mega STE: its clock (RP5C15) gives the time', hours === 9 && mins === 41 && year === 2026, `${hours}:${mins} ${year}`);
    let mch = 0;
    for (let c = m.peekLong(0x5a0); c && m.peekLong(c); c += 8) if (m.peekLong(c) === tag('_MCH')) mch = m.peekLong(c + 4);
    check('Mega STE: EmuTOS finds a Mega STE (_MCH $00010010)', mch === 0x10010, hex(mch));
  }
}

if (ROM) prune('tos'); // (without EmuTOS its programs weren't asked for: kept)
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
