// Every option, at its default (see the README's table).
export default {
  model: 'st', // 'st' (520ST), '1040', 'megast', 'ste', 'megaste'
  memory: 0, // KB: 512, 1024, 2048, 4096; 0 for the model's own
  blitter: null, // true or false; null for the model's own (Mega ST, STE and Mega STE have one)
  hz: 50, // 50 (PAL) or 60 (NTSC)
  romPath: 'roms/',
  tos: '', // stage 2: a TOS ROM's file name in romPath; '' for STEmu's own
  media: { file: 'games/GAME.PRG', run: '', args: '', files: {} },
  joystick: { keys: { up: [], down: [], left: [], right: [], fire1: [] }, keysOnly: false },
  touchKeys: {},
  gamepad: { enabled: true },
  mouse: 'capture', // 'capture', 'absolute', 'off'
  display: { aspect: '4:3', scanlines: 0, integerScale: false, smooth: false },
  audio: { volume: 0.7, muted: false },
  ui: {
    title: 'Atari ST', toolbar: true, settings: true, minimal: false, clickToStart: true, touchControls: 'auto',
    allowFileDrop: true, saveStates: true,
  },
  hotkeys: { pause: 'Shift+F11', warp: '', fullscreen: 'Shift+F12', reset: '', saveState: 'Shift+F9', loadState: 'Shift+F10' },
  disk: true,
  persist: true,
  persistShared: true,
  urlParams: true,
};
