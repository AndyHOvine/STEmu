# TOS ROMs

STEmu needs no ROM: it has its own small one (`tools/rom/strom.s`), and GEMDOS, the BIOS and
the XBIOS are done in JavaScript. Programs and disks run on that.

Booting a real TOS is for later (stage 2: it needs the floppy controller, the WD1772, and its
DMA, which STEmu hasn't yet). When it comes, put your own TOS image here and name it in
`web/config.js` (`tos: 'tos104.img'`): 192K for TOS 1.00-1.04 (at $FC0000), 256K for TOS
1.06, 1.62 and 2.06 (at $E00000). EmuTOS, which is free, will be fetched here by a script.

Nothing in this folder but this file goes into git or into a built package: TOS is Atari's.
