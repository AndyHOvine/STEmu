| STEmu's own small ROM: what a program finds of TOS when STEmu runs it without TOS.
| GPL v2 or later, see LICENSE. Assembled by tools/make-rom.mjs into web/js/emu/strom.js.
|
| It is put at $FC0000 (as TOS 1.0x is) on an ST and at $E00000 (as TOS 1.6x and 2.0x are) on
| an STE, so a program that saves the vectors, sets its own and puts them back finds real
| 68000 code at every one. The work of GEMDOS, the BIOS and the XBIOS, the keyboard
| processor's packets and the line-A calls is done in JavaScript: the opcodes $7100-$71FF
| (invalid on the 68000) call into STEmu (st.js native()) when they are run here in the ROM.
|
| Everything here is position-independent; st.js fills the header's addresses in and points
| the vectors at the labels (their offsets are in strom.js).

	.macro NATIVE n
	.word 0x7100 + \n
	.endm

	.equ	etv_timer, 0x400
	.equ	_timr_ms, 0x442
	.equ	vblsem, 0x452
	.equ	nvbls, 0x454
	.equ	_vblqueue, 0x456
	.equ	colorptr, 0x45a
	.equ	screenpt, 0x45e
	.equ	_vbclock, 0x462
	.equ	_frclock, 0x466
	.equ	_hz_200, 0x4ba
	.equ	_dskbufp, 0x4c6
	.equ	TC_DIV, 0xa20		| Timer C's count to 4 (50 Hz from 200)

	.text
| ---------------------------------------------------------------- the OS header (st.js fills it)
os_header:
	bra.w	reset_entry		| os_entry
	.word	0x0104			| os_version
	.long	0			| reseth
	.long	0			| os_beg
	.long	0			| os_end
	.long	0			| os_rsv1
	.long	0			| os_magic
	.long	0x04221987		| os_date
	.word	1			| os_conf (PAL)
	.word	0x0e96			| os_dosdate
	.long	0			| p_root
	.long	0			| pkbshift
	.long	0			| p_run
	.long	0			| p_rsv2

| ---------------------------------------------------------------- waiting
reset_entry:
idle:	stop	#0x2300
	bra.s	idle

| ---------------------------------------------------------------- the traps
trap1:	NATIVE	0x01
	rte
trap13:	NATIVE	0x0d
	rte
trap14:	NATIVE	0x0e
	rte
trap2:	rte				| (no GEM)
supret:	rte				| Supexec's function returns here

| a program's return address: an RTS from it ends it as Pterm0
prog_rts:
	clr.w	-(sp)
	trap	#1
	bra.s	idle

| Cconin, Crawcin, Cnecin, Bconin: until a key is there (st.js jumps to rte_only then)
keywait:
	NATIVE	0x21
	bra.s	keywait
rte_only:
	rte

| Vsync: until the next VBL
vsync:	move.l	_frclock.w,d0
1:	cmp.l	_frclock.w,d0
	beq.s	1b
	rte

| ---------------------------------------------------------------- interrupts
| the VBL, as TOS's: the frame counters, the palette and screen asked for, the VBL queue
vbl:	addq.l	#1,_frclock.w
	subq.w	#1,vblsem.w
	bmi.s	9f
	movem.l	d0-d7/a0-a6,-(sp)
	addq.l	#1,_vbclock.w
	move.l	colorptr.w,d0
	beq.s	1f
	movea.l	d0,a0
	lea	0xffff8240.w,a1
	moveq	#15,d1
2:	move.w	(a0)+,(a1)+
	dbra	d1,2b
	clr.l	colorptr.w
1:	move.l	screenpt.w,d0
	beq.s	3f
	move.b	d0,0xffff820d.w
	lsr.l	#8,d0
	move.b	d0,0xffff8203.w
	lsr.w	#8,d0
	move.b	d0,0xffff8201.w
	clr.l	screenpt.w
3:	NATIVE	0x24		| the console's cursor blinks
	move.w	nvbls.w,d7
	beq.s	5f
	subq.w	#1,d7
	movea.l	_vblqueue.w,a0
4:	move.l	(a0)+,d0
	beq.s	6f
	movem.l	d7/a0,-(sp)
	movea.l	d0,a1
	jsr	(a1)
	movem.l	(sp)+,d7/a0
6:	dbra	d7,4b
5:	movem.l	(sp)+,d0-d7/a0-a6
9:	addq.w	#1,vblsem.w
	rte

| the HBL, as TOS's: the interrupted code's mask raised to 3 if it was 0
hbl:	move.w	d0,-(sp)
	move.w	2(sp),d0
	and.w	#0x0700,d0
	bne.s	1f
	or.w	#0x0300,2(sp)
1:	move.w	(sp)+,d0
	rte

| Timer C at 200 Hz: _hz_200, and at 50 Hz Dosound's next step and etv_timer
timerc:	addq.l	#1,_hz_200.w
	subq.w	#1,TC_DIV.w
	bpl.s	1f
	move.w	#3,TC_DIV.w
	movem.l	d0-d7/a0-a6,-(sp)
	NATIVE	0x23
	move.w	_timr_ms.w,-(sp)
	movea.l	etv_timer.w,a0
	jsr	(a0)
	addq.l	#2,sp
	movem.l	(sp)+,d0-d7/a0-a6
1:	move.b	#0xdf,0xfffffa11.w
	rte

| the keyboard's ACIA: st.js reads the bytes and builds the packets; each finished one goes to
| its routine in the Kbdvbase table with a0 (and the stack) pointing at it
acia:	movem.l	d0-d3/a0-a3,-(sp)
1:	NATIVE	0x20
	tst.l	d0
	beq.s	2f
	move.l	a0,-(sp)
	jsr	(a2)
	addq.l	#4,sp
	bra.s	1b
2:	movem.l	(sp)+,d0-d3/a0-a3
	move.b	#0xbf,0xfffffa11.w
	rte

| an interrupt nobody wants, and routines that do nothing
rte_stub:
	rte
rts_stub:
	rts

| ---------------------------------------------------------------- line A
linea:	NATIVE	0x30
	rte

| ---------------------------------------------------------------- disks
| a disk's boot sector, run as TOS runs it (in its buffer, in supervisor mode)
boot:	movea.l	_dskbufp.w,a0
	jsr	(a0)
	NATIVE	0x25
	bra.w	idle

| ---------------------------------------------------------------- the exceptions TOS shows as bombs
bombs:
	NATIVE	0x82
	NATIVE	0x83
	NATIVE	0x84
	NATIVE	0x85
	NATIVE	0x86
	NATIVE	0x87
	NATIVE	0x88
	NATIVE	0x89
	NATIVE	0x8a
	NATIVE	0x8b
bomb_other:
	NATIVE	0x80
rom_end:
