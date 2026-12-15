# STEmu's tests

`npm test` (or `node tools/test/run-all.mjs`) runs four files:

| File | What it checks |
| --- | --- |
| `api.mjs` | the machine in Node as Hewco BASIC uses it, with small 68000 programs written for these tests: the PRG loader (the basepage, relocations, the command line, user mode), GEMDOS's files (Fcreate, Fwrite, Fopen with a drive and folder, Fseek, Fread, Fsfirst/Fsnext, Fdelete, a missing file) and memory (Mshrink, Malloc, Mfree), the BIOS and XBIOS (Physbase, Logbase, Getrez, Setcolor, Setpalette with Vsync, Random, Gettime, Tgettime/Tgetdate, Getmpb, Kbdvbase, Supexec, Super both ways, Floprd, Getbpb, Setexc), a disk's boot sector and AUTO folder from an .st and an .msa, the VBL and the 200 Hz timer, 50 and 60 Hz frame times, Timer B's rasters in the picture, the top and bottom borders opened at 60 Hz, what is printed drawn on the screen with the VT52 codes, the IKBD's keys (Crawcin, Cconin), joystick and mouse through TOS's vectors, the ACIA polled directly ($16, the reset's $F1), the YM2149 (Giaccess, the registers, a tone heard), the GLUE and Shifter to the cycle (registers written at chosen cycles of a line: the picture's start and end at 52, 56, 164, 372, 376 and 464, lines of 0, 54, 158, 162, 186, 204 and 230 bytes, the counter after them, a line of 508 cycles, a colour changed part way along a line, a frame 464 wide with the side borders open and narrow again 50 frames later), the STE's pixel scroll, line offset, 4096 colours, writable video counter, DMA sound (frame ends to Timer A and GPIP 7, the counter, the sound heard) and Microwire, the blitter (copy, fill with end masks, halftone, skew with FXSR) on an STE and a Mega ST and its absence on an ST, bombs (address error, bus errors, illegal instruction, division by zero), the exit check, the debugger's traps, save states, each model's cookies and OS header, 4 MB, the Mega STE's 16 MHz, medium resolution |
| `tos.mjs` | the WD1772 and its DMA driven through their registers by a program (restore, seek with verify, read sector with the DMA's address after it, write sector, a sector that isn't there, write track formatting a track, read track with its CRCs, read address, force interrupt), at the real speed (a turn of the disk, a whole program's time) and fast, a write-protected disk, no disk; the memory controller's size test for 512K to 4 MB; with EmuTOS (`web/roms/emutos.img`, else skipped): booting on an ST and an STE to the GEM desktop with a disk whose boot sector runs, an AUTO program that takes the VBL, Timer B, the palette and the screen and gives them back, and another that writes a file onto the disk; EmuTOS's memory sizes, the Mega STE's clock and cookie; the monochrome monitor (a program's Getrez, 71 VBLs a second, its text in 8 x 16 cells; EmuTOS's desktop in 640 x 400); the console's cursor (on for .TOS, off for .PRG, Cursconf, blinking) |
| `cpu-tests.mjs` | the SingleStepTests 68000 suite (skipped if not fetched) |
| `browser.mjs` | the page in a headless Firefox, driven through WebDriver BiDi: the program runs, keys reach it, the picture, a file it saves kept in the browser, Shift+F11, save states, the settings (another model, 60 Hz, the monochrome monitor), EmuTOS chosen in the settings (the program from a disk's AUTO folder, the file it writes kept on the disk, drive B, back to no TOS), and Hewco's way of embedding it (skipped if no Firefox is found; set `BROWSER` to one; needs Node 22 for its WebSocket) |

`npm run test:quick` runs only the first 200 tests of each CPU file.

The test programs are 68000 assembler in `api.mjs` and `tos.mjs` themselves. `prg.mjs` makes them into .PRG
files (with their relocation tables) or boot sectors with the GNU assembler and linker for the
68000 (`m68k-linux-gnu-as`, `-ld` and `-nm`, from binutils; set `M68K_PREFIX` if yours are
named otherwise) and keeps each in `programs/`, named by its source's hash, so the tests run
where binutils isn't installed. A program changed in them needs binutils to be made again;
a whole run removes the ones no test uses any more.

## The CPU suite

It is not in the project (`tools/test/downloads/` is in `.gitignore`): about 190 MB. To get it:

```
npm run fetch-tests              (or: node tools/test/fetch-cpu-tests.mjs)
```

| Folder | What | From | Licence |
| --- | --- | --- | --- |
| `downloads/680x0/68000/v1/` | 124 files, 1 000 060 tests | https://github.com/SingleStepTests/680x0 (Thomas Harte) | MIT |

Each test sets the registers, the prefetch queue and memory, runs one instruction (and the
exception it may take), and compares three things, counted separately: the registers with the
prefetch queue, the memory the test lists, and the number of cycles. The CPU runs here without
the ST's rounding of bus accesses to 4-cycle slots, as the suite's 68000 has none.

```
node tools/test/cpu-tests.mjs                 every test (about 16 s)
node tools/test/cpu-tests.mjs ADD MOVE.w      only files whose names start so
node tools/test/cpu-tests.mjs --quick         the first 200 tests of each file
node tools/test/cpu-tests.mjs --show 3        print up to 3 failures a file
node tools/test/cpu-tests.mjs --all           every file in the table, not only those with failures
node tools/test/cpu-tests.mjs --dump ADD.w 12 that test, ours and the expected, as JSON
```

## Results (14 December 2026)

| | Pass |
| --- | --- |
| everything right | 996 321 of 1 000 060 (99.63%) |
| the registers | 996 322 (99.63%) |
| memory | 1 000 059 (99.9999%) |
| cycles | 1 000 059 (99.9999%) |

121 of the 124 files pass every test. What fails:

- ASR by as many places as the operand's size or more, of a negative number (`ASR.b` 79.64%,
  `ASR.w` 86.82%, `ASR.l` 87.22%: 3736 tests). The suite clears X and C; STEmu sets them to the
  sign, the last bit shifted out, as WinUAE, Musashi (MAME) and Hatari do and as the 68000's
  shifting a place at a time would. Only those two flags differ.
- `ASL.b` #1582 and #1760: the expected result changes all 32 bits of D2, which a byte shift
  can't.
- `DIVU` #5744: a division by zero with the stack pointer as the base register, where the
  suite's exception frame and timing look wrong.

These are the only failures `npm test` lets through; any other makes it fail.
