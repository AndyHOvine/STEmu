// STEmu: an Atari ST, STE or Mega STE running GEMDOS programs and disks in the web page (from
// PCEmu's page, by HEWCO). GPL v2 or later, see LICENSE.

import { AtariST, MODELS } from './emu/st.js';
import { expand, pickProgram, stName } from './emu/media.js';
import { makeDisk } from './emu/mkdisk.js';
import { Renderer, DISPLAY_DEFAULTS } from './host/renderer.js';
import { FILTER_DEFAULTS } from './host/crtfilter.js';
import { Audio } from './host/audio.js';
import { Input, DEFAULT_JOY_KEYS } from './host/input.js';
import { createUi } from './host/ui.js';
import { SaveStates } from './host/savestates.js';

export const DEFAULTS = {
  romPath: 'roms/', // where a TOS ROM is looked for (see README and roms/README.md)
  tos: '', // '' for STEmu's own small ROM (no TOS); 'emutos.img' (EmuTOS), or another TOS image's file name, in romPath
  drives: 2, // floppy drives: 1 or 2
  fastDisk: false, // the disks turn 20 times as fast
  model: 'st', // 'st' (520ST), '1040', 'megast', 'ste' or 'megaste'
  memory: 0, // KB: 512, 1024, 2048 or 4096; 0 for the model's own
  blitter: null, // true or false; null for the model's own
  hz: 50, // 50 (PAL) or 60 (NTSC)
  monitor: 'colour', // 'colour' (SC1224: low and medium resolution) or 'mono' (SM124: high resolution, 71 Hz)
  media: {},
  joystick: { keys: DEFAULT_JOY_KEYS, keysOnly: false },
  touchKeys: {}, // keys the touch controls also press: { up, down, left, right, fire1 }
  gamepad: { enabled: true },
  mouse: 'capture',
  display: { ...DISPLAY_DEFAULTS },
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

const PREF_KEYS = ['aspect', 'scanlines', 'integerScale', 'smooth', 'filter', 'volume', 'muted', 'joyKeys', 'model', 'memory', 'blitter', 'hz', 'monitor', 'mouse', 'tos', 'fastDisk'];
const SHARED_PREF_KEYS = ['aspect', 'scanlines', 'integerScale', 'smooth', 'filter', 'volume', 'muted'];
const SHARED_PREFS_KEY = 'stemu:shared';
const DISK_PREFIX = 'stemu:disk:';
const OWN_TOS_KEY = 'stemu:own-tos';
const TOS_SIZES = [192, 256, 512, 1024].map((k) => k * 1024);

// a TOS ROM image: 192K, 256K, 512K or 1 MB, starting with a branch over its OS header
export function isTosImage(name, bytes) {
  return /\.(img|rom)$/i.test(name) && TOS_SIZES.includes(bytes.length) && bytes[0] === 0x60;
}

function merge(base, over) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && !ArrayBuffer.isView(v) && base && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = merge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

function fingerprint(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0') + bytes.length.toString(16);
}

function fileName(url) {
  return decodeURIComponent(String(url).split(/[?#]/)[0].split('/').pop());
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

// a ZIP of files (stored, not compressed): for downloading the saved files
function zipFiles(files) {
  const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc32 = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const parts = [], central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const n = new TextEncoder().encode(name.replace(/\\/g, '/'));
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, n.length, true);
    parts.push(new Uint8Array(local.buffer), n, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, n.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), n);
    offset += 30 + n.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)]);
}

const NOTHING = 'No program: drop an ST program (.PRG, .TOS), a disk (.ST, .MSA), a ZIP of a game or a TOS image (.IMG) here';

const flag = (v) => !['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());

function urlOptions() {
  const p = new URLSearchParams(location.search);
  const o = {};
  const media = {};
  if (p.has('file') || p.has('rom')) media.file = p.get('file') || p.get('rom');
  if (p.has('run')) media.run = p.get('run');
  if (p.has('args')) media.args = p.get('args');
  if (Object.keys(media).length) o.media = media;
  if (p.has('model')) o.model = p.get('model');
  if (p.has('memory')) o.memory = Number(p.get('memory')) || 0;
  if (p.has('hz')) o.hz = Number(p.get('hz')) === 60 ? 60 : 50;
  if (p.has('monitor')) o.monitor = p.get('monitor') === 'mono' ? 'mono' : 'colour';
  if (p.has('blitter')) o.blitter = flag(p.get('blitter'));
  if (p.has('mouse')) o.mouse = p.get('mouse');
  if (p.has('tos')) o.tos = ['', 'none', '0'].includes(p.get('tos')) ? '' : p.get('tos') === 'emutos' ? 'emutos.img' : p.get('tos');
  const display = {};
  if (p.has('aspect')) display.aspect = p.get('aspect');
  if (p.has('scanlines')) display.scanlines = Number(p.get('scanlines')) || 0;
  if (p.has('integer')) display.integerScale = flag(p.get('integer'));
  if (p.has('filter')) display.filter = flag(p.get('filter'));
  if (Object.keys(display).length) o.display = display;
  const ui = {};
  if (p.has('title')) ui.title = p.get('title');
  if (p.has('minimal')) ui.minimal = flag(p.get('minimal'));
  if (p.has('touch')) ui.touchControls = p.get('touch') === 'auto' ? 'auto' : flag(p.get('touch'));
  if (Object.keys(ui).length) o.ui = ui;
  return o;
}

export class STEmu {
  static async create(container, options = {}) {
    const p = new STEmu(container, options);
    await p.init();
    return p;
  }

  constructor(container, options = {}) {
    let opts = merge(DEFAULTS, options);
    if (opts.urlParams) {
      const fromUrl = urlOptions();
      opts = merge(opts, fromUrl);
      if (fromUrl.media) opts.media = { ...opts.media, ...fromUrl.media };
    }
    this.opts = opts;
    this.container = container;
    this.prefsKey = 'stemu:' + location.pathname;
    this.prefs = this.loadPrefs();
    this.paused = false;
    this.warp = false;
    this.started = false;
    this.media = { files: [], program: null, args: opts.media.args || '' };
    this.gameId = null;
    this.machine = null;
    this.states = new SaveStates();
    this.quickSlot = 1;
    this.listeners = {};
    this.modelChoice = MODELS[this.pref('model', opts.model)] ? this.pref('model', opts.model) : 'st';
    this.memory = Number(this.pref('memory', opts.memory)) || 0;
    this.blitterChoice = this.pref('blitter', opts.blitter) ?? null;
    this.hz = Number(this.pref('hz', opts.hz)) === 60 ? 60 : 50;
    this.monitor = this.pref('monitor', opts.monitor) === 'mono' ? 'mono' : 'colour';
    this.tosImage = null;
    // the TOS: 'none' (STEmu's own ROM), 'emutos', 'config' (the config's own file) or 'own'
    // (one the player picked, kept in this browser)
    const configTos = !opts.tos ? 'none' : opts.tos === 'emutos.img' ? 'emutos' : 'config';
    this.tosChoice = this.pref('tos', configTos);
    this.tosName = '';
    this.fastDisk = !!this.pref('fastDisk', opts.fastDisk);
    this.audio = new Audio();
    this.diskDirty = new Set();
    this.dirtyDisks = new Set();
  }

  isShared(key) { return this.opts.persistShared && SHARED_PREF_KEYS.includes(key); }

  loadPrefs() {
    if (!this.opts.persist) return {};
    const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
    const page = read(this.prefsKey), shared = read(SHARED_PREFS_KEY);
    const prefs = {};
    for (const [k, v] of Object.entries(page)) if (!this.isShared(k)) prefs[k] = v;
    for (const [k, v] of Object.entries(shared)) if (this.isShared(k)) prefs[k] = v;
    return prefs;
  }

  savePref(key, value) {
    this.prefs[key] = value;
    if (!this.opts.persist) return;
    const store = this.isShared(key) ? SHARED_PREFS_KEY : this.prefsKey;
    try {
      const saved = JSON.parse(localStorage.getItem(store)) || {};
      if (value === undefined) delete saved[key]; else saved[key] = value;
      localStorage.setItem(store, JSON.stringify(saved));
    } catch { }
  }

  pref(key, fallback) {
    return PREF_KEYS.includes(key) && this.prefs[key] !== undefined ? this.prefs[key] : fallback;
  }

  async init() {
    const o = this.opts;
    this.input = new Input({
      joyKeys: this.pref('joyKeys', o.joystick.keys),
      joyKeysOnly: o.joystick.keysOnly,
      gamepad: o.gamepad.enabled,
      mouse: this.pref('mouse', o.mouse),
    });
    this.ui = createUi(this, this.container);
    this.ui.message('Loading…');
    this.renderer = new Renderer(this.ui.canvas);
    this.renderer.configure({
      aspect: this.pref('aspect', o.display.aspect),
      scanlines: this.pref('scanlines', o.display.scanlines),
      integerScale: this.pref('integerScale', o.display.integerScale),
      smooth: this.pref('smooth', o.display.smooth),
      // the page's CRT filter (true, false or settings), with what the player changed on top
      filter: {
        ...FILTER_DEFAULTS,
        ...(typeof o.display.filter === 'object' ? o.display.filter : { enabled: !!o.display.filter }),
        ...(this.pref('filter', null) || {}),
      },
    });
    this.audio.setVolume(this.pref('volume', o.audio.volume));
    this.audio.setMuted(this.pref('muted', o.audio.muted));
    this.audio.onReady = (rate) => { if (this.machine) this.machine.sound.setSampleRate(rate); };
    this.setupHotkeys();

    await this.loadTos();
    try {
      await this.loadConfiguredMedia();
    } catch (e) {
      console.error(e);
      this.ui.message(String(e.message || e), 6000);
    }
    this.boot();

    this.input.attach(window);
    this.input.attachMouse(this.ui.canvas, this.renderer);
    this.ui.attachInput();
    this.ui.resize();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { this.audio.suspend(); this.saveDisk(); } else { if (!this.paused) this.audio.resume(); this.lastTime = 0; }
    });
    window.addEventListener('pagehide', () => this.saveDisk());
    this.diskTimer = setInterval(() => this.saveDisk(), 3000);

    if (!o.ui.clickToStart) this.start();
    else this.ui.showStart();
    if (!this.media.program) this.ui.message(NOTHING, 0);
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  setupHotkeys() {
    const h = this.opts.hotkeys, hk = this.input.hotkeys;
    const minimal = this.opts.ui.minimal;
    if (h.pause) hk[h.pause] = () => this.pause(!this.paused);
    if (h.warp && !minimal) hk[h.warp] = () => this.setWarp(!this.warp);
    if (h.fullscreen) hk[h.fullscreen] = () => this.ui.toggleFullscreen();
    if (h.reset && !minimal) hk[h.reset] = () => this.reset();
    if (this.opts.ui.saveStates) {
      if (h.saveState) hk[h.saveState] = () => this.saveState(this.quickSlot);
      if (h.loadState) hk[h.loadState] = () => this.loadState(this.quickSlot);
    }
  }

  async start() {
    if (this.started) return;
    this.started = true;
    this.ui.hideStart();
    try { await this.audio.start(); } catch (e) { console.warn(e); }
  }

  // ---------------------------------------------------------------- the TOS
  // the chosen TOS's image into tosImage (null: none, STEmu's own ROM)
  async loadTos() {
    const o = this.opts, c = this.tosChoice;
    this.tosImage = null;
    this.tosName = '';
    try {
      if (c === 'emutos') { this.tosImage = await fetchBytes(o.romPath + 'emutos.img'); this.tosName = 'EmuTOS'; }
      else if (c === 'config' && o.tos) { this.tosImage = await fetchBytes(o.romPath + o.tos); this.tosName = o.tos; }
      else if (c === 'own') {
        const own = this.ownTos();
        if (own) { this.tosImage = own.bytes; this.tosName = own.name; }
      }
    } catch (e) {
      console.error(e);
      this.ui.message(c === 'emutos' ? `No EmuTOS here (${o.romPath}emutos.img): ${o.romPath}README.md says where it comes from` : `No TOS: ${e.message || e}`, 6000);
    }
  }

  // the TOS the player picked, kept in this browser: { name, bytes }, or null
  ownTos() {
    try {
      const j = JSON.parse(localStorage.getItem(OWN_TOS_KEY));
      return j ? { name: j.name, bytes: fromBase64(j.data) } : null;
    } catch { return null; }
  }

  // which TOS to boot: 'none', 'emutos', 'config', or 'own' (with { name, bytes } a new one
  // picked); the machine switched on again with it
  async setTos(choice, own = null) {
    if (own) {
      if (!TOS_SIZES.includes(own.bytes.length)) { this.ui.message(`${own.name} is not a TOS image (192K, 256K, 512K or 1 MB)`, 4000); return; }
      try { localStorage.setItem(OWN_TOS_KEY, JSON.stringify({ name: own.name, data: toBase64(own.bytes) })); } catch (e) { console.warn('Could not keep the TOS in the browser', e); }
      choice = 'own';
    }
    this.tosChoice = choice;
    const configTos = !this.opts.tos ? 'none' : this.opts.tos === 'emutos.img' ? 'emutos' : 'config';
    this.savePref('tos', choice === configTos ? undefined : choice);
    await this.loadTos();
    this.boot();
    this.ui.message(this.tosImage ? `Booting ${this.tosName}` : 'No TOS: STEmu\'s own ROM', 2000);
  }

  setFastDisk(on) {
    this.fastDisk = !!on;
    this.savePref('fastDisk', this.fastDisk === !!this.opts.fastDisk ? undefined : this.fastDisk);
    if (this.machine) { this.machine.fastDisk = this.fastDisk; this.machine.fdc.setFast(this.fastDisk); }
  }

  // ---------------------------------------------------------------- the drives
  // a disk image put in drive A (0) or B (1) of the running machine, as a player would: TOS
  // sees the change
  insertDisk(drive, name, bytes) {
    const m = this.machine;
    if (!m) return;
    this.saveDisk();
    const d = m.insertDisk(bytes, { name: stName(name), drive, files: !m.tos.tosRom });
    this.ui.message(`${d.name} in drive ${'AB'[drive]}`, 2000);
    this.ui.refreshPanel();
  }

  ejectDisk(drive) {
    if (!this.machine) return;
    this.saveDisk();
    this.machine.ejectDisk(drive);
    this.ui.refreshPanel();
  }

  // the disk in a drive as a file (.st or .msa, as it came), with what was written to it
  downloadDisk(drive) {
    const d = this.machine && this.machine.diskIn(drive);
    if (!d) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([d.bytes()]));
    a.download = d.name.toLowerCase();
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // called once at the start to load the config's media; a host may replace it (Hewco's
  // panel puts its own program in with addFile)
  async loadConfiguredMedia() {
    const m = this.opts.media || {};
    const url = m.file || m.rom;
    if (url) await this.addFile(fileName(url), await fetchBytes(url));
    for (const [name, u] of Object.entries(m.files || {})) await this.addFile(name, await fetchBytes(u), 'file');
  }

  // a file for the next boot: a program ('prg'), a disk image ('disk'), a ZIP of a game's files
  // (all onto GEMDOS's drive, the program or disk chosen among them), or ('file') a data file
  // for the drive. Returns the kinds added.
  async addFile(name, bytes, type) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!type && isTosImage(name, bytes)) { await this.setTos('own', { name: name.split(/[\\/]/).pop(), bytes }); return ['tos']; }
    let items;
    if (type === 'prg' || type === 'disk' || type === 'file') items = [{ name: stName(name.split(/[\\/]/).pop()), type, data: bytes }];
    else items = await expand(name, bytes);
    const program = pickProgram(items, this.opts.media.run);
    if (program) {
      this.media.files = items;
      this.media.program = program;
      this.gameId = fingerprint(items.find((f) => f.name === program).data);
      return ['program'];
    }
    for (const it of items) {
      this.media.files = this.media.files.filter((f) => f.name !== it.name);
      this.media.files.push(it);
    }
    return items.length ? ['file'] : [];
  }

  // a file the player chose or dropped: a program, a disk or a ZIP starts at once; another
  // file goes onto the drive and the program restarts
  async loadFile(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.saveDisk();
    const added = await this.addFile(file.name, bytes);
    if (!added.length) { this.ui.message(`Nothing to use in ${file.name}`, 4000); return; }
    if (added.includes('tos')) { this.start(); return; }
    this.boot();
    this.ui.message(added.includes('program') ? `Loaded ${this.media.program}` : `${file.name} is on the drive`, 2500);
    this.start();
  }

  get program() { return this.media.program; }

  // a machine made afresh with the program in, as just switched on
  boot() {
    this.saveDisk();
    const m = this.freshMachine(this.machineOptions());
    // the new machine is emu.machine before the program goes in, so a host that wraps
    // AtariST.prototype.loadPrg (a debugger putting in its traps) finds it there
    this.machine = m;
    m.files.clear();
    m.ejectDisk();
    for (const f of this.media.files) m.files.set(f.name, f.data.slice());
    this.loadDisk(m);
    this.watchWrites(m);
    m.onExit = (code) => {
      this.saveDisk();
      this.ui.message(m.error ? `Stopped: ${m.error}` : `The program ended (exit code ${code})`, 4000);
      this.ui.refreshPanel();
    };
    if (this.tosImage) {
      // TOS boots by itself from drive A: the game's disk; a program in the AUTO folder of a
      // disk made for it (with the game's other files); or a blank disk
      try { m.insertDisk(this.tosDisk(m), { name: this.tosDiskName() }); } catch (e) {
        console.error(e);
        this.ui.message(String(e.message || e), 6000);
      }
    } else if (this.media.program) {
      try {
        const it = this.media.files.find((f) => f.name === this.media.program);
        const bytes = m.files.get(this.media.program);
        if (it && it.type === 'disk') {
          m.insertDisk(bytes, { name: this.media.program });
          if (!m.bootDisk()) this.ui.message(`${this.media.program} has no boot sector or AUTO program to start; its files are on the drive`, 5000);
        } else m.loadPrg(bytes, { args: this.media.args, name: this.media.program.split('\\').pop() });
      } catch (e) {
        console.error(e);
        this.ui.message(String(e.message || e), 6000);
      }
    }
    this.input.setMachine(m);
    this.audio.clear();
    this.lastTime = 0;
    this.acc = 0;
    this.ui.update();
    this.ui.refreshPanel();
    this.redraw();
    this.emit('boot', m);
    return true;
  }

  // the disk TOS boots from: see boot()
  tosDiskName() {
    const p = this.media.program;
    if (!p) return 'BLANK.ST';
    const it = this.media.files.find((f) => f.name === p);
    return it && it.type === 'disk' ? p : p.split('\\').pop().replace(/\.[^.]*$/, '') + '.ST';
  }

  tosDisk(m) {
    const p = this.media.program, name = this.tosDiskName();
    // (a disk written to before, kept in this browser, comes back as it was left)
    if (m.files.has(name) && (!p || name !== p)) return m.files.get(name);
    if (!p) return makeDisk({ label: 'BLANK', date: new Date(2026, 0, 1) });
    const it = this.media.files.find((f) => f.name === p);
    if (it && it.type === 'disk') return m.files.get(p);
    const files = {};
    for (const f of this.media.files) if (f.name !== p && f.type !== 'disk') files[f.name] = m.files.get(f.name) || f.data;
    // (TOS runs the AUTO folder's .PRG files: a .TOS or .TTP goes there as one)
    files['AUTO\\' + p.split('\\').pop().replace(/\.[^.]*$/, '') + '.PRG'] = m.files.get(p);
    return makeDisk({ files, label: p.split('\\').pop().replace(/\.[^.]*$/, '').slice(0, 11) });
  }

  machineOptions() {
    return { model: this.modelChoice, memory: this.memory, blitter: this.blitterChoice, hz: this.hz, monitor: this.monitor, tos: this.tosImage, drives: this.opts.drives, fastDisk: this.fastDisk };
  }

  // the files the program writes, and the disks written to, kept for saveDisk
  watchWrites(m) {
    m.onFileWrite = (name) => this.diskDirty.add(name);
    m.onDiskWrite = (disk) => { if (disk) this.dirtyDisks.add(disk); };
  }

  // the ST as just switched on: the one there is, set up again (a new machine object would
  // run slower, its code compiled by the browser for the first one's objects)
  freshMachine(opts) {
    const m = this.machine;
    if (m && m.sound.sampleRate === this.audio.sampleRate && typeof m.configure === 'function') {
      m.onExit = m.onConsole = m.onFileWrite = m.onDiskWrite = null;
      m.driveCount = opts.drives;
      m.fastDisk = opts.fastDisk;
      m.configure({ ...opts, startTime: new Date() });
      return m;
    }
    return new AtariST({ ...opts, sampleRate: this.audio.sampleRate });
  }

  reset() {
    this.boot();
    this.ui.message('Reset', 1200);
  }

  unload() {
    this.saveDisk();
    this.media = { files: [], program: null, args: '' };
    this.gameId = null;
    this.boot();
    this.ui.message(NOTHING, 0);
  }

  // the model, its memory, the blitter or the frequency changed: the machine switched on again
  setMachine({ model, memory, blitter, hz, monitor } = {}) {
    if (model !== undefined && MODELS[model]) { this.modelChoice = model; this.savePref('model', model === this.opts.model ? undefined : model); }
    if (memory !== undefined) { this.memory = Number(memory) || 0; this.savePref('memory', this.memory === (this.opts.memory || 0) ? undefined : this.memory); }
    if (blitter !== undefined) { this.blitterChoice = blitter === null ? null : !!blitter; this.savePref('blitter', this.blitterChoice === (this.opts.blitter ?? null) ? undefined : this.blitterChoice); }
    if (hz !== undefined) { this.hz = Number(hz) === 60 ? 60 : 50; this.savePref('hz', this.hz === this.opts.hz ? undefined : this.hz); }
    if (monitor !== undefined) { this.monitor = monitor === 'mono' ? 'mono' : 'colour'; this.savePref('monitor', this.monitor === (this.opts.monitor === 'mono' ? 'mono' : 'colour') ? undefined : this.monitor); }
    this.boot();
    const m = this.machine;
    this.ui.message(`${m.spec.name}, ${m.memoryKb >= 1024 ? m.memoryKb / 1024 + ' MB' : m.memoryKb + 'K'}${m.hasBlitter ? ', blitter' : ''}, ${m.monitor === 'mono' ? 'monochrome monitor' : m.hzChoice + ' Hz'}`, 1800);
  }

  // ---------------------------------------------------------------- the drive in the browser
  get diskKey() { return this.opts.disk && this.gameId ? DISK_PREFIX + this.gameId : null; }

  readDisk() {
    try { return JSON.parse(localStorage.getItem(this.diskKey)) || {}; } catch { return {}; }
  }

  loadDisk(m) {
    if (!this.diskKey) return;
    for (const [name, b64] of Object.entries(this.readDisk())) {
      if (b64 === null) m.files.delete(name); else m.files.set(name, fromBase64(b64));
    }
  }

  // the files the program wrote, into the browser (a deleted file is remembered as gone)
  saveDisk() {
    const m = this.machine;
    // (a disk's image, written to sector by sector, is copied once here)
    if (m) for (const d of this.dirtyDisks) { m.files.set(d.name, d.bytes()); this.diskDirty.add(d.name); }
    this.dirtyDisks.clear();
    if (!m || !this.diskKey || !this.diskDirty.size) return;
    const saved = this.readDisk();
    for (const name of this.diskDirty) {
      const f = m.files.get(name);
      saved[name] = f ? toBase64(f) : null;
    }
    try {
      localStorage.setItem(this.diskKey, JSON.stringify(saved));
      this.diskDirty.clear();
    } catch (e) { console.warn('Could not keep the saved files', e); }
  }

  savedFileNames() {
    if (!this.diskKey) return [];
    this.saveDisk();
    return Object.entries(this.readDisk()).filter(([, v]) => v !== null).map(([k]) => k);
  }

  downloadSavedFiles() {
    const names = this.savedFileNames();
    if (!names.length) return;
    const saved = this.readDisk();
    const one = names.length === 1;
    const blob = one ? new Blob([fromBase64(saved[names[0]])]) : zipFiles(names.map((n) => [n, fromBase64(saved[n])]));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = one ? names[0].split('\\').pop() : (this.media.program || 'game').split('\\').pop().replace(/\..*$/, '').toLowerCase() + '-saves.zip';
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  eraseSavedFiles() {
    if (this.diskKey) try { localStorage.removeItem(this.diskKey); } catch { }
    this.diskDirty.clear();
    this.boot();
  }

  // ---------------------------------------------------------------- settings
  setWarp(on) {
    this.warp = !!on;
    this.ui.message(on ? 'Warp ON' : 'Warp OFF', 1200);
    this.ui.update();
  }

  setDisplay(opts) {
    this.renderer.configure(opts);
    for (const k of ['aspect', 'scanlines', 'integerScale', 'smooth']) if (opts[k] !== undefined) this.savePref(k, this.renderer[k]);
    // Only the filter's settings the player changed are kept, so another game's own look (from
    // its config) stays its own.
    if (opts.filter !== undefined) {
      this.savePref('filter', { ...(this.prefs.filter || {}), ...(typeof opts.filter === 'object' ? opts.filter : { enabled: !!opts.filter }) });
    }
    this.ui.update();
    this.redraw();
  }

  setMouseMode(mode) {
    this.input.mouseMode = ['capture', 'absolute', 'off'].includes(mode) ? mode : 'capture';
    this.savePref('mouse', this.input.mouseMode);
    if (document.pointerLockElement) document.exitPointerLock();
  }

  setVolume(v) { this.audio.setVolume(v); this.savePref('volume', this.audio.volume); }
  setMuted(m) { this.audio.setMuted(m); this.savePref('muted', !!m); this.ui.update(); }

  setJoyKey(button, code, slot = 0) {
    const map = {};
    for (const [b, codes] of Object.entries(this.input.joyConfig)) map[b] = [].concat(codes || []).filter((c) => c && c !== code);
    const pair = [].concat(this.input.joyConfig[button] || []).slice(0, 2);
    pair[slot] = code;
    map[button] = pair.filter(Boolean);
    this.input.setJoyKeys(map);
    this.savePref('joyKeys', map);
  }

  resetJoyKeys() {
    this.input.setJoyKeys(this.opts.joystick.keys);
    this.savePref('joyKeys', undefined);
  }

  // the touch controls' keys going down and up as their joystick bits change
  touchKeys(bits, last) {
    const keys = this.opts.touchKeys || {};
    const names = { 1: 'up', 2: 'down', 4: 'left', 8: 'right', 16: 'fire1', 32: 'fire2' };
    for (const [bit, name] of Object.entries(names)) {
      const b = Number(bit), code = keys[name];
      if (!code || !this.machine) continue;
      if ((bits & b) && !(last & b)) this.machine.key(code, true);
      if (!(bits & b) && (last & b)) this.machine.key(code, false);
    }
  }

  pause(p = true) {
    this.paused = !!p;
    if (this.paused) this.audio.suspend(); else { this.audio.resume(); this.lastTime = 0; }
    this.ui.update();
  }

  on(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
  emit(ev, ...args) { for (const fn of this.listeners[ev] || []) fn(...args); }

  // ---------------------------------------------------------------- save states
  stateId() { return this.gameId || 'none'; }

  listStates() { return this.states.list(this.stateId()); }

  async saveState(slot) {
    if (!this.media.program) { this.ui.message('No program to save', 1500); return; }
    try {
      const state = this.machine.saveState();
      await this.states.save(this.stateId(), slot, { time: Date.now(), thumb: this.thumbnail() }, state);
      this.quickSlot = slot;
      this.ui.message(`Saved to slot ${slot}`, 1500);
    } catch (e) {
      console.error(e);
      this.ui.message(`Could not save: ${e.message || e}`, 4000);
    }
    this.ui.refreshStates();
  }

  async loadState(slot) {
    try {
      const state = await this.states.load(this.stateId(), slot);
      if (!state) { this.ui.message(`Slot ${slot} is empty`, 1500); return false; }
      this.restoreState(state);
      this.quickSlot = slot;
      this.ui.message(`Loaded slot ${slot}`, 1500);
      return true;
    } catch (e) {
      console.error(e);
      this.ui.message(`Could not load: ${e.message || e}`, 4000);
      return false;
    } finally {
      this.ui.refreshStates();
    }
  }

  async deleteState(slot) {
    try { await this.states.remove(this.stateId(), slot); } catch (e) { console.error(e); }
    this.ui.refreshStates();
  }

  restoreState(state) {
    this.saveDisk();
    const m = this.freshMachine({ ...this.machineOptions(), model: state.model, memory: state.memoryKb, blitter: state.hasBlitter, hz: state.hzChoice, monitor: state.monitor || 'colour' });
    // (a state that won't go in: the program started again, not left half-loaded)
    try { m.loadState(state); } catch (e) { this.boot(); throw e; }
    this.machine = m;
    this.watchWrites(m);
    this.input.setMachine(m);
    this.audio.clear();
    this.lastTime = 0;
    this.acc = 0;
    this.redraw();
    this.ui.update();
    this.ui.refreshPanel();
    this.emit('boot', m);
  }

  thumbnail() {
    const v = this.machine.video;
    const src = document.createElement('canvas');
    src.width = v.width; src.height = v.height;
    const img = src.getContext('2d').createImageData(v.width, v.height);
    new Uint32Array(img.data.buffer).set(v.fb.subarray(0, v.width * v.height));
    src.getContext('2d').putImageData(img, 0, 0);
    const out = document.createElement('canvas');
    out.width = 320; out.height = 240;
    out.getContext('2d').drawImage(src, 0, 0, 320, 240);
    return out.toDataURL('image/png');
  }

  // ---------------------------------------------------------------- running
  redraw() {
    if (this.renderer && this.machine) this.renderer.draw(this.machine.video);
  }

  loop(now) {
    requestAnimationFrame(this.loop);
    const m = this.machine;
    if (!m || this.paused || document.hidden) return;
    this.input.pollGamepads();
    if (!this.lastTime) this.lastTime = now;
    const dt = Math.min(now - this.lastTime, 100);
    this.lastTime = now;
    const t = m.video.frameTiming;
    const frameMs = t.lines * t.lineCycles / m.clock * 1000;
    let ran = 0;
    const snd = m.sound;
    if (this.warp) {
      snd.enabled = false;
      const t0 = performance.now();
      do { m.runFrame(); ran++; } while (performance.now() - t0 < 14);
      this.acc = 0;
      this.audio.clear();
      snd.take();
    } else {
      snd.enabled = this.started && this.audio.ready;
      this.acc += dt;
      while (this.acc >= frameMs && ran < 4) {
        snd.setRateTrim(this.audio.trim(this.audio.sampleRate * 0.06));
        m.runFrame();
        this.acc -= frameMs;
        ran++;
      }
      if (ran === 4) this.acc = 0;
      const samples = snd.take();
      if (snd.enabled) this.audio.push(samples);
    }
    if (ran) {
      this.renderer.draw(m.video);
      this.ui.tick(this.warp);
    }
  }
}

export { MODELS };
export default STEmu;
