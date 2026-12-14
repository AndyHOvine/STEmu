# TOS ROMs

STEmu needs no ROM: it has its own small one (`tools/rom/strom.s`), and GEMDOS, the BIOS and
the XBIOS are done in JavaScript. Programs and disks run on that, at once, with no desktop.

To boot a real TOS instead, as an ST does (the boot sector, the AUTO folder, the desktop), put
its image in this folder. Nothing here but this file goes into git; a built package takes only
EmuTOS, and only when the game boots with it.

## EmuTOS

EmuTOS is a free TOS, written from scratch by the EmuTOS team and published under the GNU
General Public License (version 2 or later), so it can be shipped beside STEmu (which is GPL
too) and goes into a game's package when the game boots with it (`tos: 'emutos.img'` in
`web/config.js`, or `tos=emutos` given to the build, which adds a note of where its source is).

- Where it comes from: https://emutos.sourceforge.io/ (the releases, under "Download"), or
  https://github.com/emutos/emutos/releases. Each release is a ZIP of ROM images; its source
  is there too.
- Which one: for an ST or STE, a **192K** image (`etos192uk.img`, `etos192de.img`, … one per
  language, at $FC0000 as TOS 1.0x is) or the **256K** one (`etos256uk.img` and the others, at
  $E00000 as the STE's TOS 1.62 is, with more in it). The `uk`, `de`, `fr` and other European
  images start in 50 Hz (PAL); `us` in 60 Hz. The 512K and 1024K images (`etos512k.img`,
  `etos1024k.img`, every language in one, made for the TT and Falcon) work too, mapped whole
  at $E00000; on an ST they start in English and 60 Hz (STEmu has no TT or Falcon settings
  memory for them to take a country from).
- Name it `emutos.img` here. On Linux, Hatari's package has one already
  (`/usr/share/hatari/tos.img`, its `etos1024k.img`): `cp /usr/share/hatari/tos.img
  web/roms/emutos.img` is how STEmu's tests got theirs.

STEmu's tests (`tools/test/tos.mjs`, the browser test) use `emutos.img` here when it is there
and skip those tests when it isn't.

## Your own TOS

Atari's TOS is still Atari's: it is never put in a package, and this folder isn't in git. To
use yours (an image read from your own ST's ROMs, `.img`: 192K for TOS 1.00 to 1.04, at
$FC0000; 256K for TOS 1.06, 1.62 and 2.06, at $E00000):

- in the page: Settings, Machine, **TOS**, "Choose your own TOS…" (or drop the `.img` on the
  page). It is kept in that browser.
- for the page as `web/config.js` sets it up: put the file here and name it, `tos:
  'tos102uk.img'`. Players then see it as the page's own TOS in the settings (the build leaves
  it out and warns).
- in Node: `new AtariST({ tos: bytes })`.

Choose a model it was made for: TOS 1.0x on `st`, `1040` or `megast`; 1.06 and 1.62 on `ste`;
2.06 on `ste` or `megaste`.
