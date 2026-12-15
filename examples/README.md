# Example configs

Each file here is a `web/config.js` for a kind of game: copy one over `web/config.js`, put your
game's files in `web/games/`, and change the names.

| File | What it shows |
| --- | --- |
| `game.js` | one GEMDOS program, started at once |
| `disk-game.js` | a game on a floppy disk image, booted from its boot sector or AUTO folder |
| `zip-game.js` | a ZIP of a game's files, the program to start and its command line |
| `ste-game.js` | an STE with 1 MB, 60 Hz, scanlines |
| `joystick-keys.js` | keys that move the joystick |
| `no-crt.js` | sharp pixels, no CRT effects, square pixels and whole-number scaling |
| `itch-minimal.js` | the minimal toolbar for players, the mouse following the pointer |
| `all-options.js` | every option, at its default |

Paths are relative to `index.html`, so they start with `games/`. The README's "All config
options" table says what each option does.
