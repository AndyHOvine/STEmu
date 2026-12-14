| hello: prints through GEMDOS, checks its basepage and a relocated pointer, writes to its
| BSS, and ends with Pterm(3). GPL v2 or later, see LICENSE.
	.text
start:	move.l	4(sp),a5		| the basepage
	move.l	a5,bp_seen
	pea	msg
	move.w	#9,-(sp)		| Cconws
	trap	#1
	addq.l	#6,sp
	move.l	ptr,a0			| a pointer the relocations fixed
	move.l	(a0),d0
	move.l	d0,word_seen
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
