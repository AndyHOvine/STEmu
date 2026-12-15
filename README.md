# STEmu

An Atari ST, STE and Mega STE in plain JavaScript for the web browser, made for publishing ST
games on itch.io and for running them in Hewco BASIC's VS Code panel and tests. The published
game has no dependencies and needs no server code: it is a folder of static files. No TOS ROM
is needed: STEmu has its own small ROM (real 68000 code for the interrupts and exceptions), and
GEMDOS, the BIOS and the XBIOS are done in JavaScript. It can also boot a real TOS, as an ST
does: EmuTOS (free, and allowed in a package) or your own Atari TOS (section 4, TOS).

- A 68000 written for STEmu: every instruction and addressing mode, the exceptions (address
  and bus errors with their long frames, illegal and privileged instructions, line A and F,
  TRAP, TRAPV, CHK, division by zero, trace) and the interrupts, with the cycle counts of
  Motorola's microcode, the prefetch queue, and every bus access rounded to the ST's 4-cycle
  slots. It passes 99.63% of the SingleStepTests 68000 suite (100% of the memory and cycle
  checks but one test; section 6)
- The 520ST, 1040ST, Mega ST, STE and Mega STE, with 512K, 1, 2 or 4 MB; the memory map as the
  real machines have it (the first 8 bytes from the ROM, the first 2K and the hardware for
  supervisor mode only, bus errors where nothing answers, so programs can test for the STE's
  and the blitter's registers)
- A GEMDOS program (.PRG, .TOS, .TTP, .APP) loaded as TOS loads it, with its basepage, its
  relocations and command line, in user mode; GEMDOS's console, files (on a drive kept in the
  player's browser), memory and time; the BIOS and XBIOS (the screen, the palette, the
  keyboard, the clock, the YM, the MFP's timers, Supexec, Floprd and the rest); what a program
  prints drawn on the screen as TOS's VT52 console draws it; and, when it ends, a check of what
  it should have put back (the vectors, the MFP, the palette, the screen, the frequency)
- The GLUE's timing (50 Hz: 313 lines of 512 cycles; 60 Hz: 263 of 508), the VBL and HBL
  interrupts, the display enable for Timer B, to the cycle: the GLUE decides where each line's
  picture starts and ends, and how long the line is, from the resolution and the frequency at
  the cycles it looks at them, so the top, bottom, left and right borders open, and lines of 0,
  54, 158, 162, 186, 204 and 230 bytes (sync-scrolling, fullscreen) come, as programs make them;
  the Shifter's low and medium resolutions with each pixel's colour looked up as it is shown,
  so a colour changed part way along a line shows from there (rasters in the middle of a line,
  in the border too)
- The MFP 68901 (all four timers, event counting, the 16 interrupt channels, their priorities
  and end of interrupt), the keyboard's ACIA and IKBD (keys, mouse, joysticks, its commands, at
  the serial line's speed), the YM2149 (tones, noise, its 32-step envelopes)
- The STE's: its 4096 colours, pixel scrolling, line offset, the screen's low byte and the
  video counter written; DMA sound (8-bit, mono or stereo, 6 to 50 kHz, looping, the frame end
  to Timer A and GPIP 7); the Microwire and the LMC1992's volumes; the joypad ports. The blitter
  (on the Mega ST too, or on any model by choice), and the Mega STE's 16 MHz and cache
- Floppy disk images (.st and .msa) in drives A and B: the WD1772 floppy controller and its DMA
  at register level (every command, the disk's turning and the head's stepping in real time, or
  20 times as fast), so TOS and games' own disk loaders read them, write them and format them;
  without TOS, a disk's boot sector run, then its AUTO folder's programs, its files on GEMDOS's
  drive. `tools/mkdisk.mjs` makes .st images from files
- EmuTOS, or Atari's TOS, booted to the GEM desktop: the memory controller's size test, the
  Mega ST's and Mega STE's clock, bus errors where TOS probes for other machines' chips
- The monochrome monitor (the SM124): high resolution, 640 x 400 at 71 Hz
- Scaling to a 4:3 television's shape (or square pixels), with the border, scanlines,
  whole-number scaling, and the CRT filter the other emulators have (bulge, rounded corners,
  scan lines, bleed, glow, mask, tint)
- Keyboard (the ST's keys on a PC keyboard), gamepads and keys as the joystick, the mouse
  (captured or following the pointer), touch controls on phones (a d-pad and a fire button)
- Save states: four save and load slots per game, kept in the player's browser
- `.prg`, `.tos`, `.st`, `.msa` and ZIP files dropped onto the page

---

## 1. Set up

1. Install **Node.js 18 or newer** from https://nodejs.org/ (the LTS version is fine; the
   browser test wants 22). Check it in a terminal:
   ```
   node --version
   ```
2. Open a terminal in the project folder (the one with `run.bat` in it).
3. Linux and macOS only, once: make the scripts runnable.
   ```
   chmod +x run.sh build.sh
   ```

Nothing else needs installing. (To change the test programs or STEmu's own ROM you also need
the GNU assembler for the 68000, `m68k-linux-gnu-as` from binutils: see section 6.)

---

## 2. Running

Start STEmu in your browser:

| | Windows | Linux / macOS |
| --- | --- | --- |
| Start with no program | `run.bat` | `./run.sh` |
| Load a program | `run.bat C:\games\mygame.prg` | `./run.sh ~/games/mygame.prg` |
| Load a disk | `run.bat C:\games\mygame.st` | `./run.sh ~/games/mygame.msa` |
| Load a game's ZIP | `run.bat C:\games\mygame.zip run=GAME.PRG` | `./run.sh ~/games/mygame.zip run=GAME.PRG` |
| Load with settings | `run.bat mygame.prg model=ste hz=60` | `./run.sh mygame.prg model=ste hz=60` |

The file can be anywhere on your disk: a GEMDOS program (`.PRG`, `.TOS`, `.TTP`, `.APP`), a
floppy disk image (`.ST` or `.MSA`), or a ZIP of a game's files (all of them go onto GEMDOS's
drive, and what runs is the program `run` names, else a disk image, else the only program
there). The browser opens on its own; press **Ctrl+C** in the terminal to stop.

Settings you can add after the file:

| Setting | Example | Meaning |
| --- | --- | --- |
| `model` | `model=ste` | `st` (a 520ST), `1040`, `megast`, `ste` or `megaste` |
| `memory` | `memory=2048` | KB: `512`, `1024`, `2048` or `4096` (without it: the model's) |
| `hz` | `hz=60` | `50` (PAL, the default) or `60` (NTSC) |
| `monitor` | `monitor=mono` | `colour` (the default) or `mono`: high resolution, 640 x 400 at 71 Hz |
| `tos` | `tos=emutos` | boot EmuTOS (from `web/roms/emutos.img`) instead of STEmu's own ROM; `none` for that |
| `blitter` | `blitter=1` | a blitter, `1` or `0` (without it: the model's) |
| `run` | `run=GAME.PRG` | the program to start, among a ZIP's files |
| `args` | `args="-x 2"` | the program's command line |
| `aspect` | `aspect=square` | `4:3` (as a television) or `square` pixels |
| `scanlines` | `scanlines=0.35` | how dark the gaps between lines are (0 to 1) |
| `integer` | `integer=1` | whole-number scaling on or off |
| `filter` | `filter=0` | the CRT filter on or off |
| `mouse` | `mouse=absolute` | `capture`, `absolute` or `off` (see section 4) |
| `title` | `title="My Game"` | name on the start screen |
| `minimal` | `minimal=1` | minimal toolbar (see below) |
| `touch` | `touch=1` | touch controls: `1`, `0` or `auto` |

You can also drag a file onto the emulator, or use the folder button in the toolbar. Any other
file dropped onto a running program goes onto the drive, and the program restarts.

**Save and load.** The floppy disk button in the toolbar opens four save slots. The game
pauses while they are open; each slot shows a picture of the screen and when it was saved.
**Shift+F9** saves and **Shift+F10** loads the last slot used. Saves are kept in the browser
(IndexedDB), separately for each game: a game is recognised by its program's or disk's
contents.

**Files the program saves.** A program that writes files through GEMDOS (saved games, high
scores, settings) finds them there again next time, and a disk a game writes to through the
XBIOS or BIOS is kept as it was left: they are kept in the player's browser (localStorage),
separately for each game. The settings panel lists them, downloads them, or erases them.

To run the tests: `npm test` (see section 6 and `tools/test/README.md`).

---

## 3. Building

Building makes a folder and a ZIP in `dist/`, ready to upload.

| What | Windows | Linux / macOS |
| --- | --- | --- |
| Package as set up in `web/config.js` | `build.bat` | `./build.sh` |
| Package one game file | `build.bat C:\games\mygame.prg title="My Game"` | `./build.sh ~/games/mygame.prg title="My Game"` |
| Choose the package name | `build.bat mygame.zip --name mygame` | `./build.sh mygame.zip --name mygame` |

The result is `dist/<name>/` and `dist/<name>-itch.zip`. When you give a game file, it is
copied into the package and set up to start automatically; the settings are the same as for
running. Without a file, the package uses `web/config.js` and whatever you put in
`web/games/`, with any settings you give applied on top. A file in `web/games/` is only loaded
if `web/config.js` names it in `media` (the build warns if it doesn't). The build prints the
program it starts and the machine it starts on. Of `web/roms/`, only EmuTOS goes into a
package, and only when the game boots with it (`tos=emutos`, or `tos: 'emutos.img'` in
`web/config.js`), with a note of where its source is; Atari's TOS never does.

To try a built package before uploading:

```
node tools/serve.mjs --root dist/mygame --open
```

---

## 4. Setting up a game

For a quick package, `build.bat mygame.prg title="My Game"` is enough. For full control, put
your game files in `web/games/` and edit `web/config.js`. Then `run.bat` shows it and
`build.bat` packages it.

The [`examples/`](examples/README.md) folder has each config below as a file ready to copy
over `web/config.js`, plus one with every option.

Paths in the config are relative to `index.html`, so they all start with `games/`.

### A GEMDOS program

```js
export default {
  ui: { title: 'Cave Run' },
  media: { file: 'games/CAVERUN.PRG' },
};
```

It runs on a 520ST at 50 Hz unless you say otherwise, started as TOS starts a program from the
desktop: in user mode, in low resolution, with TOS's palette, the mouse and joystick reporting
as TOS leaves them.

### A game on a disk

```js
export default {
  ui: { title: 'Blob' },
  media: { file: 'games/blob.st' },
};
```

An `.st` or `.msa` image, in drive A. If its boot sector is executable (its 256 words add up to
$1234) it runs first, then the first program in the disk's `AUTO` folder; the disk's files are
on GEMDOS's drive too. A game that loads its data through GEMDOS works, and so does one that
reads the disk through the floppy controller's own registers (a track loader). A game that
needs a real TOS's GEMDOS or GEM boots it with `tos: 'emutos.img'` (below).

### A game of several files

```js
export default {
  ui: { title: 'Star Trader' },
  media: { file: 'games/startrader.zip', run: 'TRADER.PRG', args: '-nosound' },
};
```

Every file in the ZIP goes onto the drive, in its folders (a ZIP holding a single folder has
that folder's contents at the top). `run` is the program (or disk) to start; without it, a
disk image if there is one, else the only program at the top (a `.PRG` before a `.TOS`,
`.APP` or `.TTP`). `args` is its command line. `media.files` adds single files:
`{ 'LEVELS.DAT': 'games/levels.dat' }`.

### The machine

```js
export default {
  media: { file: 'games/SCROLL.PRG' },
  model: 'ste',
  memory: 1024,
  hz: 60,
};
```

| Model | Memory | | `_MCH` | OS header |
| --- | --- | --- | --- | --- |
| `'st'` | 512K | a 520ST: the default | $00000000 | 1.04 |
| `'1040'` | 1 MB | a 1040ST | $00000000 | 1.04 |
| `'megast'` | 1 MB | a Mega ST, with the blitter | $00000000 | 1.04 |
| `'ste'` | 1 MB | an STE: blitter, DMA sound, 4096 colours, scrolling, joypads | $00010000 | 1.62 |
| `'megaste'` | 1 MB | a Mega STE: an STE with 16 MHz and the cache at $FF8E21 | $00010010 | 2.06 |

`memory` is 512, 1024, 2048 or 4096; `blitter: true` or `false` gives or takes away the
blitter on any model; `hz: 60` starts the machine in 60 Hz, as an American ST. The cookie jar
(at `_p_cookies`, $5A0) has `_CPU`, `_VDO`, `_MCH`, `_SND`, `_FDC` and `STEm`; the OS header's
version is the one of the TOS the model came with, as programs check it.

`monitor: 'mono'` gives the machine the monochrome monitor (Atari's SM124): TOS starts in high
resolution, 640 x 400 in black and white at 71 Hz, as on an ST with that monitor plugged in.

### TOS

There are three ways to run a game:

1. **No TOS** (the default): STEmu's own small ROM, with GEMDOS, the BIOS and the XBIOS done in
   JavaScript. A program starts at once, as if from the desktop, and a disk boots at once. No
   GEM: a program that opens windows or menus needs a TOS.
2. **EmuTOS**, a free TOS (GPL) by the EmuTOS team: `tos: 'emutos.img'` with the image in
   `web/roms/` (`web/roms/README.md` says where it comes from and which one to choose). The
   machine boots as an ST does: the floppy drive is read, the disk's boot sector and its AUTO
   folder run, then the GEM desktop; GEM programs run, and GEMDOS is EmuTOS's own (Pexec,
   several programs). A program given to the page goes into the AUTO folder of a disk made for
   it, so it starts when EmuTOS has booted. EmuTOS goes into the package with the game.
3. **Your own TOS**: an image of Atari's TOS from your own ST (192K TOS 1.00 to 1.04, 256K TOS
   1.06, 1.62, 2.06). Atari's TOS is still Atari's, so it never goes into a package: players
   can choose theirs in the settings (Machine, TOS, "Choose your own TOS…", or drop the `.img`
   on the page; it is kept in their browser), and `tos: 'tos102uk.img'` with the file in
   `web/roms/` boots it on your own computer.

```js
export default {
  media: { file: 'games/GEMGAME.PRG' },
  tos: 'emutos.img',
  model: 'ste',
};
```

With a TOS, the disk in drive A is the game's disk (or the one made for its program; or a
blank one), and players can put others in drives A and B from the settings (Drives: Insert or
Swap, Eject, Download). What TOS or the game writes to a disk is kept in the player's browser
and comes back next time; Download gives the disk image with it. A disk turns at the real
speed: EmuTOS (its 1024K image) takes about 7.4 seconds of the ST's time from switching on to
its desktop with a disk in drive A. **Fast disk** in the settings, or `fastDisk: true`, turns
the disk 20 times as fast (6.1 seconds: most of the rest is EmuTOS's own waiting). Without a
disk in drive A, TOS waits for it as an ST does (EmuTOS about 22 seconds, fast disk or not).

### The mouse

`mouse: 'capture'` (the default): a click on the picture captures the mouse (the browser's
pointer lock), and its movements go to the ST; **Esc** lets it go. `'absolute'`: the ST's
mouse follows the pointer over the picture, with no capture. `'off'`: no mouse. Programs get it
through the IKBD, as packets to TOS's mouse vector, as on the real machine.

### The joystick

Gamepads work by themselves as the joystick in port 1: the d-pad or left stick, and the face
buttons to fire; a second gamepad is the joystick in port 0 (the mouse's port). Keys can move
it too:

```js
export default {
  media: { file: 'games/RACER.PRG' },
  joystick: {
    keys: { up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'], fire1: ['Space'] },
    keysOnly: true,
  },
};
```

Key names are browser key codes: `KeyA`–`KeyZ`, `Digit0`–`Digit9`, `ArrowUp`, `Space`,
`ShiftLeft`, `ControlRight` and so on. A key given to the joystick still types on the ST's
keyboard too, unless `keysOnly` is set. Players can change them in the settings panel.

### A locked-down page for players

```js
export default {
  ui: { title: 'Space Blaster', minimal: true },
  media: { file: 'games/BLASTER.PRG' },
};
```

The minimal view keeps pause, save states, CRT effects, the mouse, sound and full screen. It
hides reset, warp, load and settings, and turns their hotkeys and drag-and-drop off.

### Phones and tablets

On touch screens STEmu shows a d-pad and a fire button for the joystick. They can press keys
too: `touchKeys: { up: 'KeyW', fire1: 'Space', ... }`. Set `ui.touchControls: true` to show
them on computers too, or `false` never to.

---

## 5. Publishing on itch.io

1. **Build the package.**
   ```
   build.bat C:\games\mygame.prg title="My Game"
   ```
   or, if you set the game up in `web/config.js`:
   ```
   build.bat --name mygame
   ```
   You get `dist\mygame-itch.zip`.
2. **Check it** (optional but worth it):
   ```
   node tools/serve.mjs --root dist/mygame --open
   ```
3. **Create the project** on https://itch.io/game/new:
   - **Kind of project**: **HTML**.
   - **Uploads**: upload the ZIP and tick **This file will be played in the browser**.
4. **Embed options** (further down the same page):
   - **Viewport dimensions**: **960 × 760** shows a 4:3 picture 960 × 720 plus the toolbar
     (any size works; the picture scales to fit).
   - Tick **Fullscreen button**.
   - Tick **Mobile friendly** if you want phone players; touch controls appear on their own.
   - Leave **SharedArrayBuffer support** off; STEmu doesn't need it.
5. **Save** and use **View page** to try it. Players click *Click to start*; this is needed
   for sound and keyboard focus.

To update the game later, build again and replace the ZIP on the same itch.io page. Players'
save states and saved files are kept by the program's (or disk's) contents: a changed one
starts with none.

**What players' browsers remember.** The display shape, scanlines, the CRT filter, scaling, volume and mute
are remembered and, since itch.io serves every HTML game from the same address, follow the
player to your other STEmu games too. Their joystick keys, mouse choice and machine are
remembered per game. A player's choice overrides your config, but only for the settings they
actually changed. Set `persistShared: false` to keep a game's choices to itself, or
`persist: false` to remember nothing. `ui.saveStates: false` turns the save slots off and
`disk: false` stops keeping the files a program saves.

---

## Reference

### All config options

| Option | Values | Default |
| --- | --- | --- |
| `model` | `'st'`, `'1040'`, `'megast'`, `'ste'`, `'megaste'` | `'st'` |
| `memory` | KB: `512`, `1024`, `2048`, `4096`; `0` the model's | `0` |
| `blitter` | `true`, `false`; `null` the model's | `null` |
| `hz` | `50` or `60` | `50` |
| `monitor` | `'colour'` (the SC1224: low and medium resolution) or `'mono'` (the SM124: high resolution, 71 Hz) | `'colour'` |
| `tos` | `''` STEmu's own ROM (no TOS), `'emutos.img'` EmuTOS, or another TOS image's file name, in `romPath` (section 4, TOS) | `''` |
| `romPath` | where the TOS images are | `'roms/'` |
| `drives` | floppy drives: `1` or `2` | `2` |
| `fastDisk` | the disks turn (and the heads step) 20 times as fast | `false` |
| `media.file` | URL of a `.prg` (`.tos`, `.ttp`, `.app`), an `.st` or `.msa`, or a `.zip` of a game's files | |
| `media.run` | the program or disk to start among a ZIP's files | a disk, else the only program |
| `media.args` | the program's command line | `''` |
| `media.files` | more files for the drive, `{ 'NAME.DAT': 'games/name.dat' }` | `{}` |
| `joystick.keys` | `{ up, down, left, right, fire1 }`: one key code or a list each | none |
| `joystick.keysOnly` | keys given to the joystick don't also type | `false` |
| `touchKeys` | keys the touch controls also press: `{ up, down, left, right, fire1 }` | none |
| `gamepad.enabled` | use gamepads (as the joysticks) | `true` |
| `mouse` | `'capture'`, `'absolute'`, `'off'` | `'capture'` |
| `display.aspect` | `'4:3'` (a television) or `'square'` pixels | `'4:3'` |
| `display.scanlines` | 0 to 1: how dark the gaps between lines are | `0` |
| `display.integerScale` | whole-number scaling | `false` |
| `display.smooth` | smooth (not sharp) pixels | `false` |
| `display.filter` | the CRT filter: `true`, `false`, or its settings (below) | `true` |
| `audio.volume` | 0 to 1 | `0.7` |
| `audio.muted` | `true`, `false` | `false` |
| `ui.title` | name on the start screen and toolbar | `'Atari ST'` |
| `ui.minimal` | minimal toolbar: pause, save states, CRT effects, mouse, sound, full screen only | `false` |
| `ui.saveStates` | the save and load slots and their hotkeys | `true` |
| `ui.toolbar`, `ui.settings` | show the toolbar / the settings panel | `true` |
| `ui.clickToStart` | show the start screen (needed for sound) | `true` |
| `ui.touchControls` | `'auto'`, `true`, `false` | `'auto'` |
| `ui.allowFileDrop` | let players load their own files | `true` |
| `hotkeys` | `{ pause: 'Shift+F11', warp: '', fullscreen: 'Shift+F12', reset: '', saveState: 'Shift+F9', loadState: 'Shift+F10' }`. A key code, optionally after `Shift+`; `''` turns a hotkey off | |
| `disk` | keep the files (and disk) a program writes in the player's browser | `true` |
| `persist` | remember each player's choices in their browser | `true` |
| `persistShared` | share those choices with every page that uses STEmu on the same site | `true` |
| `urlParams` | allow `?file=` style overrides in the page address | `true` |

**CRT filter settings** (`display.filter`) and defaults, as the other emulators have them
(C64Emu, PetEmu, AcornEmu...): `scale` 1, `everyNLines` 4, `linesDarkened` 3, `darkness` 10,
`direction` `'rows'` (or `'columns'`), `bulge` 8, `corners` 17, `cornerDot` 2, `bleed` 12,
`glow` 5, `mask` 3, `maskShape` `'dots'` (or `'stripes'`, `'stripes-gaps'`, `'slots'`),
`maskWidth` 3, `tintColor` `'#ffb000'`, `tint` 6, `roll` -1, `rollingBar` 0. Percentages are
0–100. With `display.scanlines` too, the scanlines are drawn first and the filter over them.

**Page address overrides** (handy while testing):
`index.html?file=games/x.zip&run=X.PRG&args=2&model=ste&memory=2048&hz=60&monitor=mono&tos=emutos&blitter=1&aspect=square&scanlines=0.35&integer=1&filter=0&mouse=absolute&title=X&minimal=1&touch=1`
(`tos=none` for no TOS, or a file name in `romPath`)

### Controls

| ST | |
| --- | --- |
| the keyboard | the ST's keyboard: its keys where a PC keyboard has them |
| F11 or End | Undo |
| F12 or Page Up | Help |
| Num Lock or Page Down, Scroll Lock or Pause | the keypad's ( and ) |
| Home, Insert, Delete | Clr Home, Insert, Delete |
| a gamepad | the joystick (port 1; a second one is port 0) |
| the mouse | the ST's mouse (click the picture to capture it; Esc lets it go) |
| Shift+F11 | pause |
| Shift+F12 | full screen |
| Shift+F9 / Shift+F10 | save / load the last save slot used |

The hotkeys are on Shift so that F9 to F12 reach ST programs.

### Using STEmu from your own page

```js
import { STEmu } from './js/stemu.js';
const st = await STEmu.create(document.getElementById('stemu'), options);
// or, to replace loadConfiguredMedia first (as Hewco BASIC does):
//   const st = new STEmu(el, options); st.loadConfiguredMedia = async () => { ... }; await st.init();
await st.addFile('GAME.PRG', bytes);  // for the next boot ('prg', 'disk', 'file', or worked out; a ZIP too)
st.boot();                            // the machine switched on again with it in
st.reset();                           // the same, with a message
st.unload();                          // no program
st.setMachine({ model: 'ste', memory: 2048, blitter: true, hz: 60, monitor: 'mono' });   // any of them, and restart
await st.setTos('emutos');            // 'none', 'emutos', 'config' (the config's tos), 'own'; and restart
await st.setTos('own', { name: 'TOS102UK.IMG', bytes });   // a TOS of the player's, kept in the browser
st.insertDisk(1, 'DATA.ST', bytes);   // a disk in drive A (0) or B (1) of the running machine
st.ejectDisk(1);
st.downloadDisk(0);                   // the disk as a file, with what was written to it
st.setFastDisk(true);
st.pause(true); st.paused;            // stop and start; is it stopped?
st.setDisplay({ aspect: 'square', scanlines: 0.35, integerScale: true, smooth: false });
st.setDisplay({ filter: { enabled: true, bulge: 0, tint: 0 } });   // the CRT filter's settings
st.setMouseMode('absolute');
await st.saveState(1);                // slot 1 to 4
await st.loadState(1);
st.savedFileNames();                  // the files the program saved (kept in the browser)
st.machine;                           // the emulated ST (below)
st.audio;                             // the sound: push(Float32Array), ready, ctx, sampleRate
st.renderer;                          // the picture: draw(video)
st.on('boot', (machine) => { ... }); // each new machine (boot, reset, a save state loaded)
```

`loadConfiguredMedia()` is an async method called once by `init()` to load the config's
media; a host may replace it before `init()` to put its own program in with `addFile`. The
full-screen button and hotkey call the container's `requestFullscreen()`, which a host may
replace (VS Code's webview does). A new model or setting doesn't make a new machine object: the
one there is is set up again (`machine.configure`), as a second one would run slower.

### The machine without a page (Node)

`web/js/emu/st.js` needs no browser, so tools and tests can run an ST:

```js
import { AtariST, JOY, PAD } from './web/js/emu/st.js';
const m = new AtariST({ model: 'st' });   // also memory (KB), blitter, hz (50 or 60), sampleRate (48000), startTime (a Date: the clock)
// tos: a TOS image (Uint8Array: EmuTOS or Atari's) to boot; drives (1 or 2); fastDisk (true by
// default in Node, false in the browser); monitor ('colour' or 'mono')
m.files.set('LEVEL.DAT', bytes);       // GEMDOS's drive (a Map: upper-case name, \ between folders, to Uint8Array)
const prg = m.loadPrg(bytes, { args: '-x', name: 'GAME.PRG' });   // a GEMDOS program, started (loadExe is the same)
prg;                      // { basepage, text, data, bss, end, top, name }: where it went ($8000 is the basepage)
m.insertDisk(bytes, { name: 'GAME.ST' });   // an .st or .msa in drive A: (its files onto the drive too, unless files: false)
                          // also drive: 1 for B, writeProtect: true; returns the Disk
m.bootDisk();             // without TOS: its boot sector, then its AUTO folder (true if there was something to run)
m.ejectDisk(0);           // the drive emptied (TOS sees the change)
m.disk; m.diskIn(1);      // the Disk in drive A, in drive A or B: name, data, dirty (written to), writeProtect
m.disk.bytes();           // its image as a file again (.st, or .msa if it came as one), with what was written
m.onDiskWrite = (disk, drive) => {};   // a sector written, or a track formatted
m.fdc; m.rtc;             // the WD1772 with its DMA, the Mega's clock (the RP5C15)
m.runFrame();             // until the next frame starts: the picture complete
m.runCycles(10000);       // n of the CPU's clock cycles (8021247 a second)
m.exited; m.exitCode;     // the program has ended (Pterm0, Pterm, Ptermres, or an RTS from it); m.exitTime when
m.exitCheck;              // then: { ok, differences: ['vector $070: $00FC0060 now $00008124', 'colour 0: $777 now $000', ...] }
m.error;                  // why the machine stopped by itself (the bombs: 'address error at $008104 (address $8105)'), or null
m.console;                // what it printed through GEMDOS and the BIOS; m.onConsole = (text) => {}
m.key('KeyA', true);      // a key down (true) or up, by the browser's name (KeyboardEvent.code); m.keyScan(0x1e, true) by scan code
m.setJoystick(JOY.LEFT | JOY.FIRE1);    // 1 up, 2 down, 4 left, 8 right, 16 fire; port 1 (the second argument: 0 for port 0)
m.setPad(0, PAD.A | PAD.UP);            // an STE Jaguar pad (0 or 1)
m.setMouse(160, 100, 1);  // the mouse at a place in low resolution's 320 x 200, buttons (1 left, 2 right)
m.moveMouse(5, -3, 0);    // moved by counts
m.peek(0x44e);            // memory as the CPU sees it in supervisor mode (the ROM and the registers too); peekWord, peekLong
m.poke(0xff8240, 7);      // poke, pokeWord, pokeLong (a register by word as the CPU writes it)
m.cpu;                    // d[0..7], a[0..7], pc, sr, s (supervisor), cycles, halted, stopped; getUsp(), getSsp(), step()
m.video.fb;               // the picture: Uint32Array, video.width x video.height, 0xAABBGGRR (the canvas's byte order)
m.video.frameCompleted;   // 1 once the frame is complete
m.video.lastFrame;        // the last frame: { hz, displayLines (200, or more with the borders open), topOpen, bottomOpen, leftOpen, rightOpen, wide }
m.pixel(x, y);            // a pixel of the 320 x 200 (640 x 200, 640 x 400) picture, the border left out
m.screenshot();           // { width, height, rgba: Uint8Array }
m.sound.take();           // the sound since the last take: Float32Array, stereo, interleaved (m.apu is the same)
m.sound.regs;             // the YM's 16 registers; m.mfp, m.ikbd, m.blitter, m.video: the chips
m.saveState(); m.loadState(state);    // plain objects with typed arrays (structuredClone copies them)
```

`m.time` is the machine's time in seconds. The picture includes the border: 384 x 276 in low
resolution, 768 x 276 in medium (32 low-resolution pixels of border each side; at 50 Hz,
lines 34 to 309 of the frame: 29 lines of top border, 200 of picture, 47 of bottom border, so a
program that opens the top and bottom borders is seen whole), 704 x 528 in high resolution
(the 640 x 400 picture 32 pixels in and 64 lines down). Once a program opens the left or right
border, frames are 464 x 276 (928 in medium) until 50 frames go by without: 56 pixels of
border on the left of a normal line, the opened left border's 52 more, the right's 88 more.
`m.video.left` is where a normal line's picture starts in the frame (32, or 56 when wide; twice
that in medium); `m.pixel` allows for it. `m.video.lastFrame` also has `leftOpen` and
`rightOpen` (the lines with that border open) and `wide`.

**Disks.** `tools/mkdisk.mjs` makes .st images, as TOS formats them (`web/js/emu/mkdisk.js`
is the same function, with no dependencies, which the page uses):

```js
import { makeDisk } from './tools/mkdisk.mjs';
const st = makeDisk({
  files: { 'AUTO\\GAME.PRG': prg, 'DATA\\LEVEL1.DAT': bytes },  // \ or / between folders, 8.3 names
  bootSector: code,   // optional: up to 480 bytes of code (put at $1E and made executable), or a whole 512-byte sector
  sides: 2, sectors: 9, tracks: 80,   // 720K, the default; sides: 1 for 360K; sectors: 10, 11, or 18 (1.44 MB)
  label: 'GAME', serial: null, date: new Date(),
});                   // a Uint8Array
```

or `node tools/mkdisk.mjs out.st [folder or files...] [--boot boot.bin] [--sides 1] [--sectors
10] [--tracks 82] [--label NAME]`. `runFrame()` ends where the next frame begins
(line 0, just before its VBL).

**When a program ends**, the CPU goes back to STEmu's ROM to wait, in supervisor mode, and
`m.exitCheck` says whether it put back what it should have: the exception and interrupt
vectors from $008 to $3FC, the MFP's registers (the edges, the enables and masks, the vector
register, the timers' controls), the palette, the resolution, the screen's address, 50 or 60
Hz, the IKBD's mouse and joystick modes, on an STE the line offset, scroll and DMA sound, and
the YM's port A. A finished program's memory stays as it was: read its data with `m.peek` at
`prg.text`, `prg.data` or `prg.bss` plus an offset.

**The ROM and the vectors.** With no TOS, STEmu's ROM is at $FC0000 on an ST and $E00000 on
an STE (its source is `tools/rom/strom.s`, made into `web/js/emu/strom.js` by `npm run rom`).
The vectors point into it as TOS's would: the VBL (with TOS's `_frclock`, `_vbclock`,
`vblsem`, the VBL queue, `colorptr` and `screenpt`), the HBL, Timer C at 200 Hz (`_hz_200`,
`etv_timer`), the ACIA (keys into the buffer, packets to the routines `Kbdvbase` gives), the
traps and the exceptions, which stop the machine with TOS's bombs as `m.error`. TRAP #1, #13
and #14 go to JavaScript through an opcode that is illegal anywhere but in the ROM ($71xx).

**Debugger traps**, as in the family's other CPUs: `m.cpu.trapFlags` (a `Uint8Array` over the
16 MB of addresses; the host creates it) and `m.cpu.onTrap(pc)`. Before an instruction runs at
`pc` with `trapFlags[pc] != 0`, `onTrap(pc)` is called; a true return skips the instruction
(nothing runs, no time passes; set `m.cpu.pc` to go on elsewhere). Traps are not asked while
the CPU is stopped (STOP) or halted; an instruction an interrupt comes before is asked about
again when it does run. A debugger that stops part
way through a frame sets `m.video.frameCompleted = 1`: `runFrame` returns after the current
line (set it to 2 to return after the current instruction), and if every trap keeps skipping,
`runFrame` gives up after 1000 steps without time passing rather than hang. `m.cpu.pc` is the
address of the next instruction.

### Hewco BASIC

Hewco BASIC's VS Code extension, its web and itch.io builds and its tests can use STEmu as
they use PCEmu, ZXEmu and GBEmu. What they rely on, which stays as it is:

- The page: `js/stemu.js` exports `STEmu`; `css/stemu.css`. `new STEmu(el, { model, memory,
  hz, urlParams: false, ui: { title, clickToStart: true }, hotkeys: { fullscreen: '' } })`,
  then `emu.loadConfiguredMedia` replaced with one that calls `await emu.addFile(name, bytes,
  'prg')` (or `'disk'`), then `await emu.init()`. `emu.machine`, `emu.pause(on)`,
  `emu.paused`, `emu.audio` (`push(Float32Array)` of stereo interleaved samples, `ready`,
  `ctx`, `sampleRate`; the host may wrap `push`), `emu.renderer.draw`, and
  `el.requestFullscreen` for full screen.
- The machine: `AtariST` as above. Each boot sets up the machine afresh, makes it
  `emu.machine`, puts the game's files on the drive, then calls `machine.loadPrg(bytes, { args,
  name })` once (or `insertDisk` and `bootDisk` for a disk): a debugger can wrap
  `AtariST.prototype.loadPrg` to put its traps in once the program is there, and finds the
  machine as `emu.machine`.
- The names: `new AtariST({ model, memory, hz })`, `loadPrg` (and `loadExe`), `runFrame`,
  `peek`/`peekWord`/`peekLong`/`poke`, `exited`, `exitCode`, `exitCheck`, `error`, `files`,
  `key`, `setJoystick`, `setMouse`, `moveMouse`, `screenshot`, `video.fb`/`width`/`height`,
  `onConsole`, `saveState`/`loadState`, `cpu.trapFlags`/`onTrap`.
- Memory: the program's basepage is `machine.program.basepage` ($8000), its text at $8100;
  after it ends the CPU waits in STEmu's ROM, and the program's memory is as it left it.

---

## 6. Testing

`npm test` runs `tools/test/api.mjs` (the machine with small 68000 programs written for the
tests: the PRG loader and relocations, GEMDOS's files and memory, the BIOS and XBIOS, the
console's VT52 codes on the screen, a boot sector and AUTO folder from an .st and an .msa, the
VBL and Timer C, Timer B's rasters, the borders opened, the IKBD through TOS and through the
ACIA, the YM2149, the STE's scrolling, line offset, colours, DMA sound with its frame-end
interrupts and the Microwire, the blitter's copy, fill, halftone and skew, bombs, the exit
check, the debugger's traps, save states, the models), `tools/test/tos.mjs` (the floppy
controller driven through its registers by a program, at the real speed and 20 times as fast,
a write-protected disk and no disk; the memory controller's size test; EmuTOS booted on an ST
and an STE to its desktop, with a disk's boot sector, an AUTO program that takes the machine
over and gives it back, and another writing a file onto the disk; EmuTOS's memory sizes, the
Mega STE's clock; the monochrome monitor with and without EmuTOS; the console's cursor; the
EmuTOS tests are skipped when `web/roms/emutos.img` isn't there), `tools/test/cpu-tests.mjs` (the
SingleStepTests 68000 suite, once fetched with `npm run fetch-tests`: about 190 MB, not part of
the project) and `tools/test/browser.mjs` (the page in a headless Firefox, when one is found).
`npm run test:quick` runs 200 tests of each CPU file. See `tools/test/README.md`.

The test programs are 68000 assembler inside `api.mjs`, made into .PRG files and boot sectors
by `tools/test/prg.mjs` with the GNU assembler and linker (`m68k-linux-gnu-as`, `-ld`), and
kept in `tools/test/programs/` so the tests run without them.

| Tests | Pass |
| --- | --- |
| `api.mjs` | 117 of 117 |
| `tos.mjs` (with EmuTOS 1.4's 1024K image) | 56 of 56 |
| `browser.mjs` (Firefox 162) | 35 of 35 |
| SingleStepTests 68000 (124 files) | 996 321 of 1 000 060 (99.63%) |

Of the suite's three checks, the registers pass in 996 322 tests, the memory in 1 000 059 and
the cycle counts in 1 000 059. What fails: ASR by as many places as the size or more, of a
negative number (`ASR.b` 79.64%, `ASR.w` 86.82%, `ASR.l` 87.22%), where the suite clears X and
C and STEmu sets them to the sign as WinUAE, Musashi and Hatari do (only those two flags
differ); two `ASL.b` tests whose expected result changes all of D2; and one `DIVU` division by
zero whose expected exception frame looks wrong. The other 121 files pass every test.

On this computer an ST runs about 17 times faster than a real one in Node (a busy program, 500
frames in 0.57 s; an STE 0.61 s).

---

## 7. What is approximate or missing

- **Without a TOS, no GEM.** STEmu's own ROM's TRAP #2 (the AES and VDI) returns at once, so
  GEM programs (windows, menus, the desktop's dialogs) need EmuTOS or a real TOS. Line A's
  initialisation ($A000) gives its variables; its drawing functions do nothing. The mouse has
  no pointer on the screen (TOS draws one only for GEM).
- **Without a TOS, GEMDOS**: one program at a time: Pexec fails; Ptermres ends a program as
  Pterm does (nothing stays resident). Drive letters are accepted and ignored (one drive).
  Cconrs has simple line editing. Keys don't repeat when held. The console's cursor blinks
  every 20 VBLs (unchecked against TOS).
- **The floppy controller**: an .st or .msa image has only standard tracks (9 to 11 sectors of
  512 bytes, as the image holds them): a copy-protected disk's own track formats (.stx, long
  tracks, sectors of other sizes, weak bits) aren't there. Write track keeps only the sectors
  it finds, and read track gives a standard track's bytes. The DMA moves a sector at a time
  (its address counted on at the sector's end, not each 16 bytes). Unchecked against a real ST:
  the step rates (6, 12, 2 and 3 ms, as the WD1772's data sheet gives), the head's 15 ms to
  settle, the spin-up of 6 turns, the motor off after 9 turns idle, record not found after 5
  turns, the index pulse's 4 ms, and how long the write-protect switch flickers when a disk is
  changed. The hard disk's port (ACSI) answers nothing.
- **Booting TOS**: tested with EmuTOS 1.4 (its 1024K image, which on an ST starts in English
  at 60 Hz) on every model; Atari's own TOS images weren't tried (none was at hand). The Mega
  STE's SCC (the serial ports at $FF8C81) and its SCU ($FF8E01) answer only so that TOS finds
  a Mega STE; they do nothing. The cartridge port is empty.
- **The GLUE and Shifter to the cycle, as far as they are known.** Each line's writes to the
  resolution, the frequency and the palette are kept with the cycle each write's bus access
  began on, and the GLUE's decisions are made from them: the picture starts at cycle 4 if high
  resolution is set there (the left border), else at 52 if 60 Hz, else at 56 if 50 Hz; it ends
  at 164 in high resolution, else at 372 at 60 Hz, else at 376 at 50 Hz, else at 464 (the right
  border); the line is 224 cycles in high resolution at cycle 224, else 508 at 60 Hz at 508,
  else 512; the top and bottom borders follow the frequency at cycle 504 (500 on an STE) of
  lines 33 and 262. These positions are Hatari's (its video.c), and the bytes they make (+26,
  +44, +2, -2, -106) are those demo coders give, all unchecked against a real ST. Not there:
  the GLUE's finer states (a line of 0 bytes made with high resolution at cycle 28, the STE's
  own positions and its left border, medium resolution's overscan offsets), the Shifter's
  plane registers carried across lines (a line's words go to the planes in turn from its
  start), and a mix of resolutions within a line (a line is drawn in the resolution set 16
  cycles after its picture starts). The Shifter shows a word 40 cycles after it is read
  (Hatari's first pixel at cycle 96), and a colour from the cycle it is written. High
  resolution (on the monochrome monitor) is 501 lines of 224 cycles, the picture from line 34
  to 433, from cycle 4 to 164 of a line: from Hatari, unchecked. A frame is the monochrome
  monitor's when the Shifter is in high resolution as it starts: high resolution on the colour
  monitor (which can't show it) is drawn anyway, and low or medium on the monochrome one too.
- **Timings from Hatari, unchecked against a real ST** (`web/js/emu/video.js` says which):
  Timer B's event 28 cycles after the picture ends on a line, the VBL 64 cycles into line 0,
  the first and last lines of the picture (63 and 263 at 50 Hz, 34 and 234 at 60 Hz). Also
  unchecked: the autovector interrupts
  waiting for the E clock (up to 10 cycles), the ACIAs' 6-cycle wait, the blitter's source
  address when NFSR skips the last read, the blitter's time (4 cycles a read and a write), and
  the Mega STE at 16 MHz (counted as twice as fast with the cache, 1.25 times without).
- **Sound**: the LMC1992's bass and treble are kept but not heard. The YM's three channels are
  mixed together, the same in both ears, as the ST's mono output is.
- **Not there**: the RS-232 port (only the MFP's registers), the printer, MIDI (its ACIA
  answers with nothing plugged in), the hard disk, the TT and Falcon. The real-time clock is
  the Mega ST's and Mega STE's only (an RP5C15; its alarm is kept but never rings); the others
  have the IKBD's clock.
- **The font** is PCEmu's 8 x 8 (code page 437): characters above 127 are the PC's, not the
  ST's.

---

## Licences

- STEmu is under the GNU General Public License, version 2 or (at your option) any later
  version. See `LICENSE`.
- The 68000, the chips, the ROM, GEMDOS, the BIOS and XBIOS and the console were written for
  STEmu. The YM2149 comes from ZXEmu's AY; the page, toolbar, sound side and save states from
  PCEmu (and GBEmu, ZXEmu and AmsEmu before it), by HEWCO. The CRT filter (`web/js/host/crtfilter.js`)
  is the one the other emulators share, a port of Viccy H20's, by HEWCO.
- No Atari code is included or needed. EmuTOS (GPL v2 or later, by the EmuTOS team,
  https://emutos.sourceforge.io/) isn't in the project; a package includes it only when its
  game boots with it, with a note of where its source is (`web/roms/README.md`). The YM2149's 32 volume levels are the measured ones
  that ayumi (by Peter Sovietov, MIT) uses; the timings marked as Hatari's are the values
  Hatari uses (none of its code is included).
- The text font is mostly font8x8 by Daniel Hepper, which its author released into the public
  domain; `web/js/emu/font.js` gives its source and credits.
- The SingleStepTests 68000 suite is not included; `tools/test/README.md` says where it comes
  from and under which licence (MIT).
