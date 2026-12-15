// The page's toolbar, panels and touch controls for STEmu (from PCEmu's, by HEWCO).
// GPL v2 or later, see LICENSE.

import { JOY_BUTTONS, JOY_LABELS, JOY_BITS, keyLabel } from './input.js';
import { SLOT_COUNT } from './savestates.js';
import { FILTER_RANGES, MASK_SHAPES } from './crtfilter.js';

const ICONS = {
  reset: '<path d="M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/>',
  warp: '<path d="M3 6l8 6-8 6zm9 0l8 6-8 6z"/>',
  crt: '<path d="M3 4h18v13H3zm2 2v9h14V6zM8 19h8v2H8zM6 8h12v1H6zm0 3h12v1H6z"/>',
  mouse: '<path d="M12 2a6 6 0 0 0-6 6v8a6 6 0 0 0 12 0V8a6 6 0 0 0-6-6zm-1 2.1V9H8V8a4 4 0 0 1 3-3.9zm2 0A4 4 0 0 1 16 8v1h-3zM8 11h8v5a4 4 0 0 1-8 0z"/>',
  sound: '<path d="M4 9h4l5-4v14l-5-4H4zm12.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/>',
  mute: '<path d="M4 9h4l5-4v14l-5-4H4zm12.6.4L18 8l2 2 2-2 1.4 1.4-2 2 2 2L22 15l-2-2-2 2-1.4-1.6 2-2z"/>',
  settings: '<path d="M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.4-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3h-4l-.4 2.6a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.4L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.4 2.5-1a7.4 7.4 0 0 0 1.7 1L11 21h4l.4-2.6a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.4zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"/>',
  load: '<path d="M3 5h7l2 2h9v12H3zm9 4l-4 4h3v4h2v-4h3z"/>',
  fullscreen: '<path d="M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z"/>',
  pause: '<path d="M6 4h4v16H6zm8 0h4v16h-4z"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  states: '<path fill-rule="evenodd" d="M3 3h14l4 4v14H3zm3 2v5h10V5zm6 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/>',
};

function icon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
}

function el(tag, attrs = {}, html = '') {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  if (html) e.innerHTML = html;
  return e;
}

const MODEL_LABELS = [['st', '520ST'], ['1040', '1040ST'], ['megast', 'Mega ST'], ['ste', 'STE'], ['megaste', 'Mega STE']];
const MEMORY_LABELS = [[0, 'Usual for the model'], [512, '512K'], [1024, '1 MB'], [2048, '2 MB'], [4096, '4 MB']];
const HZ_LABELS = [[50, '50 Hz (PAL, Europe)'], [60, '60 Hz (NTSC, America)']];
const MONITOR_LABELS = [['colour', 'Colour (low and medium resolution)'], ['mono', 'Monochrome (high resolution, 71 Hz)']];
const BLITTER_LABELS = [['', 'As the model has'], ['on', 'On'], ['off', 'Off']];
const SCANLINES = [[0, 'Off'], [0.35, 'Light'], [0.6, 'Strong']];
const MASK_LABELS = { stripes: 'Stripes', 'stripes-gaps': 'Stripes with gaps', slots: 'Slots', dots: 'Dots' };
const TOS_LABELS = [['none', 'None: STEmu\'s own (programs start at once)'], ['emutos', 'EmuTOS (boots to its desktop)']];
const MOUSE_LABELS = [['capture', 'Captured (click the picture; Esc lets go)'], ['absolute', 'Follows the pointer'], ['off', 'Off']];

export function createUi(app, container) {
  const o = app.opts.ui;
  container.classList.add('st');
  container.innerHTML = '';

  const screen = el('div', { class: 'st-screen' });
  const canvas = el('canvas', { class: 'st-canvas', tabindex: '0', 'aria-label': 'ST screen' });
  screen.append(canvas);

  const status = el('div', { class: 'st-status' });
  const warpTag = el('span', { class: 'st-tag' }, 'WARP');
  status.append(warpTag);
  screen.append(status);

  const toast = el('div', { class: 'st-toast', role: 'status' });
  screen.append(toast);

  const start = el('div', { class: 'st-start' },
    `<div class="st-start-box"><div class="st-start-title"></div>
     <button class="st-start-btn" type="button">${icon('play')}<span>Click to start</span></button>
     <div class="st-start-hint"></div></div>`);
  start.querySelector('.st-start-title').textContent = o.title || 'Atari ST';
  start.hidden = true;
  screen.append(start);

  const drop = el('div', { class: 'st-drop' }, '<div>Drop an ST program (PRG, TOS), a disk (ST, MSA), a ZIP of a game\'s files or a TOS image (IMG)</div>');
  drop.hidden = true;
  screen.append(drop);

  container.append(screen);

  const fileInput = el('input', { type: 'file', accept: '.prg,.tos,.ttp,.app,.st,.msa,.zip,.img,.rom', hidden: '' });
  // the settings' own pickers: a TOS image, a disk for drive A or B
  const tosInput = el('input', { type: 'file', accept: '.img,.rom', hidden: '' });
  const diskInput = el('input', { type: 'file', accept: '.st,.msa', hidden: '' });
  let diskDrive = 0;
  const btn = (name, title, onclick) => el('button', { class: 'st-btn', type: 'button', title, 'aria-label': title, onclick }, icon(name));
  const toolbar = el('div', { class: 'st-toolbar' });
  const h = app.opts.hotkeys;
  const hk = (name) => (h[name] ? ` (${h[name]})` : '');
  const bReset = btn('reset', 'Reset' + hk('reset'), () => app.reset());
  const bPause = btn('pause', 'Pause' + hk('pause'), () => app.pause(!app.paused));
  const bWarp = btn('warp', 'Warp speed' + hk('warp'), () => app.setWarp(!app.warp));
  // One button for all the CRT effects: on, the CRT filter; off, the filter and the scanlines.
  const bCrt = btn('crt', 'CRT effects', () => {
    const r = app.renderer;
    if (r.filter.enabled || r.scanlines > 0) app.setDisplay({ filter: { enabled: false }, scanlines: 0 });
    else app.setDisplay({ filter: { enabled: true } });
  });
  const bMouse = btn('mouse', 'Capture the mouse', () => { app.start(); if (document.pointerLockElement) document.exitPointerLock(); else if (canvas.requestPointerLock) canvas.requestPointerLock(); });
  const bMute = btn('sound', 'Sound', () => { app.start(); app.setMuted(!app.audio.muted); });
  const bLoad = btn('load', 'Load a program or disk', () => fileInput.click());
  const bStates = btn('states', 'Save and load', () => toggleStates());
  const bSettings = btn('settings', 'Settings', () => toggleSettings());
  const bFull = btn('fullscreen', 'Full screen' + hk('fullscreen'), () => toggleFullscreen());
  const left = el('div', { class: 'st-toolbar-group' });
  const right = el('div', { class: 'st-toolbar-group' });
  const full = !o.minimal;
  const canLoad = full && o.allowFileDrop;
  if (full) left.append(bReset);
  left.append(bPause);
  if (full) left.append(bWarp);
  if (o.saveStates) right.append(bStates);
  right.append(bCrt);
  if (app.input.mouseMode === 'capture') right.append(bMouse);
  right.append(bMute);
  if (canLoad) right.append(bLoad);
  if (full && o.settings) right.append(bSettings);
  right.append(bFull);
  toolbar.append(left, el('div', { class: 'st-title' }), right, fileInput, tosInput, diskInput);
  toolbar.querySelector('.st-title').textContent = o.title || '';
  if (o.toolbar) container.append(toolbar);
  else container.classList.add('st-notoolbar');

  const panel = el('div', { class: 'st-panel', hidden: '' });
  container.append(panel);
  const statesPanel = el('div', { class: 'st-panel st-states', hidden: '' });
  container.append(statesPanel);
  let pausedBefore = false;

  function action(label, fn) {
    return el('button', { class: 'st-action', type: 'button', onclick: fn }, label);
  }

  // ---------------------------------------------------------------- save states
  function slotTime(t) {
    const d = new Date(t);
    const today = new Date().toDateString() === d.toDateString();
    return today ? 'Today ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  async function buildStates() {
    statesPanel.innerHTML = '';
    const head = el('div', { class: 'st-panel-head' }, '<h2>Save and load</h2>');
    head.append(el('button', { class: 'st-btn st-close', type: 'button', 'aria-label': 'Close', onclick: () => toggleStates(false) }, '✕'));
    const list = el('div', { class: 'st-slots' });
    const help = el('p', { class: 'st-help' });
    help.textContent = `${h.saveState ? h.saveState + ' saves and ' : ''}${h.loadState ? h.loadState + ' loads ' : ''}` +
      `${h.saveState || h.loadState ? 'the last slot used. ' : ''}Saves are kept in this browser, separately for each game.`;
    statesPanel.append(head, list, help);
    let slots;
    try {
      slots = await app.listStates();
    } catch (e) {
      list.textContent = String(e.message || e);
      return;
    }
    for (let i = 1; i <= SLOT_COUNT; i++) {
      const s = slots[i - 1];
      const card = el('div', { class: 'st-slot' + (s ? '' : ' empty') + (i === app.quickSlot ? ' quick' : '') });
      const pic = el('div', { class: 'st-slot-pic' });
      if (s && s.thumb) pic.append(el('img', { src: s.thumb, alt: '' }));
      const info = el('div', { class: 'st-slot-info' }, '<strong></strong><span></span>');
      info.firstChild.textContent = `Slot ${i}`;
      info.lastChild.textContent = s ? slotTime(s.time) : 'Empty';
      const acts = el('div', { class: 'st-slot-acts' });
      acts.append(action('Save', () => app.saveState(i)));
      if (s) {
        acts.append(action('Load', async () => { if (await app.loadState(i)) toggleStates(false); }));
        const del = action('✕', () => { if (confirm(`Delete the save in slot ${i}?`)) app.deleteState(i); });
        del.title = 'Delete';
        acts.append(del);
      }
      card.append(pic, info, acts);
      list.append(card);
    }
  }

  function toggleStates(show) {
    const vis = show ?? statesPanel.hidden;
    if (vis === !statesPanel.hidden) return;
    if (vis) {
      toggleSettings(false);
      pausedBefore = app.paused;
      app.pause(true);
      buildStates();
    } else if (!pausedBefore) {
      app.pause(false);
    }
    statesPanel.hidden = !vis;
    bStates.classList.toggle('on', vis);
    app.input.enabled = !vis;
    if (vis) app.input.releaseAll();
  }

  // ---------------------------------------------------------------- settings
  function select(label, options, value, onchange) {
    const row = el('label', { class: 'st-row' }, '<span></span>');
    row.firstChild.textContent = label;
    const s = el('select');
    for (const [v, t] of options) {
      const opt = el('option', { value: v });
      opt.textContent = t;
      if (String(v) === String(value)) opt.selected = true;
      s.append(opt);
    }
    s.addEventListener('change', () => onchange(s.value));
    row.append(s);
    return row;
  }

  function check(label, value, onchange) {
    const row = el('label', { class: 'st-row st-check' }, '<span></span>');
    row.firstChild.textContent = label;
    const c = el('input', { type: 'checkbox' });
    c.checked = !!value;
    c.addEventListener('change', () => onchange(c.checked));
    row.append(c);
    return row;
  }

  function filterSlider(label, key) {
    const [min, max] = FILTER_RANGES[key];
    const row = el('label', { class: 'st-row st-slider' }, '<span></span>');
    row.firstChild.textContent = label;
    const s = el('input', { type: 'range', min, max, step: 1 });
    s.value = app.renderer.filter[key];
    const out = el('output');
    out.textContent = s.value;
    s.addEventListener('input', () => {
      out.textContent = s.value;
      app.setDisplay({ filter: { [key]: Number(s.value) } });
    });
    row.append(s, out);
    return row;
  }

  function colour(label, value, onchange) {
    const row = el('label', { class: 'st-row' }, '<span></span>');
    row.firstChild.textContent = label;
    const c = el('input', { type: 'color', value });
    c.addEventListener('input', () => onchange(c.value));
    row.append(c);
    return row;
  }

  function keyRow(name) {
    const row = el('div', { class: 'st-row' }, '<span></span>');
    row.firstChild.textContent = JOY_LABELS[name];
    const codes = [].concat(app.input.joyConfig[name] || []);
    const pair = el('div', { class: 'st-keypair' });
    for (const slot of [0, 1]) {
      const b = el('button', { class: 'st-action st-keybind', type: 'button', title: `${slot ? 'Secondary' : 'Primary'} key: click, then press a key (Backspace clears)` });
      b.textContent = codes[slot] ? keyLabel(codes[slot]) : 'none';
      b.addEventListener('click', () => {
        b.textContent = 'Press a key';
        const capture = (e) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          window.removeEventListener('keydown', capture, true);
          if (e.code === 'Escape') { buildPanel(); return; }
          if (e.code === 'Backspace') { app.setJoyKey(name, null, slot); buildPanel(); return; }
          app.setJoyKey(name, e.code, slot);
          buildPanel();
        };
        window.addEventListener('keydown', capture, true);
      });
      pair.append(b);
    }
    row.append(pair);
    return row;
  }

  function section(title, ...rows) {
    const sec = el('section', { class: 'st-section' }, '<h3></h3>');
    sec.firstChild.textContent = title;
    sec.append(...rows);
    return sec;
  }

  function buildPanel() {
    panel.innerHTML = '';
    const head = el('div', { class: 'st-panel-head' }, '<h2>Settings</h2>');
    head.append(el('button', { class: 'st-btn st-close', type: 'button', 'aria-label': 'Close', onclick: () => toggleSettings(false) }, '✕'));
    panel.append(head);
    const r = app.renderer;
    const m = app.machine;
    const info = el('p', { class: 'st-help' });
    info.textContent = (app.program ? `${app.program} on ${m.spec.name.startsWith('Mega') ? 'a' : 'an'} ${m.spec.name} with ${m.memoryKb >= 1024 ? m.memoryKb / 1024 + ' MB' : m.memoryKb + 'K'}${m.hasBlitter ? ' and a blitter' : ''}, ${m.monitor === 'mono' ? 'monochrome monitor' : m.hzChoice + ' Hz'}` +
      (m.exited && !app.tosImage ? (m.error ? `: stopped (${m.error})` : `: ended (exit code ${m.exitCode})`) : '') : 'No program') +
      (app.tosImage ? `; ${app.tosName} booted` : '');
    const tosLabels = TOS_LABELS.slice();
    if (app.opts.tos && app.opts.tos !== 'emutos.img') tosLabels.push(['config', `${app.opts.tos} (this page's)`]);
    const own = app.ownTos();
    if (own) tosLabels.push(['own', `Your own: ${own.name}`]);
    panel.append(
      section('Machine',
        info,
        select('Model', MODEL_LABELS, app.modelChoice, (v) => app.setMachine({ model: v })),
        select('Memory', MEMORY_LABELS, app.memory || 0, (v) => app.setMachine({ memory: Number(v) })),
        select('Blitter', BLITTER_LABELS, app.blitterChoice === null ? '' : app.blitterChoice ? 'on' : 'off', (v) => app.setMachine({ blitter: v === '' ? null : v === 'on' })),
        select('Frequency', HZ_LABELS, app.hz, (v) => app.setMachine({ hz: Number(v) })),
        select('Monitor', MONITOR_LABELS, app.monitor, (v) => app.setMachine({ monitor: v })),
        select('TOS', tosLabels, app.tosChoice, (v) => app.setTos(v)),
        el('div', { class: 'st-actions st-tos' }),
        el('p', { class: 'st-help' }, 'With a TOS the machine boots as a real one does: from the disk in drive A (a program is put in the AUTO folder of a disk made for it), to the desktop. Your own TOS image (.img, 192K or 256K) is kept in this browser; dropping one on the page picks it too.'),
        el('div', { class: 'st-actions st-machine' }),
      ),
      section('Drives', el('div', { class: 'st-drives' })),
      section('Display',
        select('Shape', [['4:3', '4:3, as a television or monitor'], ['square', 'Square pixels']], r.aspect, (v) => app.setDisplay({ aspect: v })),
        select('Scanlines', SCANLINES, SCANLINES.reduce((best, s) => (Math.abs(s[0] - r.scanlines) < Math.abs(best - r.scanlines) ? s[0] : best), 0), (v) => app.setDisplay({ scanlines: Number(v) })),
        check('Whole-number scaling', r.integerScale, (v) => app.setDisplay({ integerScale: v })),
        check('Smooth (not sharp) pixels', r.smooth, (v) => app.setDisplay({ smooth: v })),
      ),
      section('CRT filter',
        check('Draw the CRT filter', r.filter.enabled, (v) => app.setDisplay({ filter: { enabled: v } })),
        filterSlider('Pattern scale', 'scale'),
        filterSlider('Scan lines: every n lines', 'everyNLines'),
        filterSlider('Lines darkened', 'linesDarkened'),
        filterSlider('Darkness (%)', 'darkness'),
        select('Direction', [['rows', 'Rows'], ['columns', 'Columns']], r.filter.direction, (v) => app.setDisplay({ filter: { direction: v } })),
        filterSlider('Bulge (%)', 'bulge'),
        filterSlider('Rounded corners (%)', 'corners'),
        filterSlider('Corner dot', 'cornerDot'),
        filterSlider('Bleed (%)', 'bleed'),
        filterSlider('Glow (%)', 'glow'),
        filterSlider('Mask (%)', 'mask'),
        select('Mask shape', MASK_SHAPES.map((m) => [m, MASK_LABELS[m]]),
          r.filter.maskShape, (v) => app.setDisplay({ filter: { maskShape: v } })),
        filterSlider('Stripe width', 'maskWidth'),
        colour('Tint colour', r.filter.tintColor, (v) => app.setDisplay({ filter: { tintColor: v } })),
        filterSlider('Tint (%)', 'tint'),
        filterSlider('Roll per frame', 'roll'),
        filterSlider('Rolling bar (%)', 'rollingBar'),
      ),
      section('Mouse',
        select('Mouse', MOUSE_LABELS, app.input.mouseMode, (v) => app.setMouseMode(v)),
      ),
      section('Joystick',
        ...JOY_BUTTONS.map(keyRow),
        el('div', { class: 'st-actions st-keyreset' }),
        el('p', { class: 'st-help' }, 'Keys for the joystick in port 1 (they still type too). Gamepads work by themselves: the d-pad or left stick, and the face buttons to fire; a second gamepad is the joystick in port 0, the mouse\'s.'),
      ),
      section('Keyboard', el('p', { class: 'st-help' }, 'The ST\'s keys are where a PC keyboard has them. Undo is F11 (or End), Help is F12 (or Page Up); the keypad\'s ( and ) are Num Lock (or Page Down) and Scroll Lock; Clr Home is Home.')),
      section('Saved files', el('div', { class: 'st-actions st-disk' })),
    );
    panel.querySelector('.st-machine').append(action('Restart', () => app.reset()), action('Unload program', () => app.unload()));
    panel.querySelector('.st-tos').append(action('Choose your own TOS…', () => tosInput.click()));
    const drives = panel.querySelector('.st-drives');
    for (const n of m.fdc.drives.map((d, i) => (d.present ? i : -1)).filter((i) => i >= 0)) {
      const d = m.diskIn(n);
      const row = el('div', { class: 'st-row' }, '<span></span>');
      row.firstChild.textContent = `${'AB'[n]}: ${d ? d.name + (d.dirty ? ' (written to)' : '') : 'empty'}`;
      const acts = el('div', { class: 'st-actions' });
      acts.append(action(d ? 'Swap…' : 'Insert…', () => { diskDrive = n; diskInput.click(); }));
      if (d) acts.append(action('Eject', () => app.ejectDisk(n)), action('Download', () => app.downloadDisk(n)));
      row.append(acts);
      drives.append(row);
    }
    drives.append(check('Fast disk (it turns 20 times as fast)', app.fastDisk, (v) => app.setFastDisk(v)));
    panel.querySelector('.st-keyreset').append(action('Default keys', () => { app.resetJoyKeys(); buildPanel(); }));
    const disk = panel.querySelector('.st-disk');
    const saved = app.savedFileNames();
    disk.append(el('p', { class: 'st-help' }, saved.length ? `Files the program saved, kept in this browser: ${saved.join(', ')}` : 'The program has saved no files in this browser.'));
    if (saved.length) {
      disk.append(action('Download them', () => app.downloadSavedFiles()));
      disk.append(action('Erase them', () => { if (confirm('Erase the files this game saved, and restart?')) app.eraseSavedFiles(); }));
    }
  }

  function toggleSettings(show) {
    const vis = show ?? panel.hidden;
    if (vis) { toggleStates(false); buildPanel(); }
    panel.hidden = !vis;
    bSettings.classList.toggle('on', vis);
    app.input.enabled = !vis;
    if (vis) app.input.releaseAll();
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (container.requestFullscreen) Promise.resolve(container.requestFullscreen()).catch(() => {});
    else if (container.webkitRequestFullscreen) container.webkitRequestFullscreen();
  }

  // ---------------------------------------------------------------- touch controls
  // A d-pad on the left, a fire button on the right: the joystick, and the keys the config
  // gives them (none unless it says so)
  const touchWanted = o.touchControls === true ||
    (o.touchControls === 'auto' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  if (touchWanted) {
    const touch = el('div', { class: 'st-touch' });
    const dpad = el('div', { class: 'st-dpad' }, '<div class="st-dpad-h"></div><div class="st-dpad-v"></div>');
    const ab = el('div', { class: 'st-ab' });
    const b1 = el('div', { class: 'st-round st-a' }, 'Fire');
    ab.append(b1);
    touch.append(dpad, el('div', { class: 'st-startselect' }), ab);
    container.append(touch);
    const targets = [[b1, JOY_BITS.fire1]];
    const fingers = new Map();
    const bitsAt = (x, y) => {
      const r = dpad.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
      if (d <= r.width * 0.6) {
        if (d < r.width * 0.12) return 0;
        const oct = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) & 7;
        const B = JOY_BITS;
        return [B.right, B.right | B.down, B.down, B.down | B.left, B.left, B.left | B.up, B.up, B.up | B.right][oct];
      }
      let bits = 0;
      for (const [node, bit] of targets) {
        const b = node.getBoundingClientRect();
        const pad = 10;
        if (x >= b.left - pad && x <= b.right + pad && y >= b.top - pad && y <= b.bottom + pad) bits |= bit;
      }
      return bits;
    };
    let lastBits = 0;
    const refresh = () => {
      let bits = 0;
      for (const f of fingers.values()) bits |= f;
      for (const [node, bit] of targets) node.classList.toggle('on', !!(bits & bit));
      app.input.setTouch(bits);
      app.touchKeys(bits, lastBits);
      lastBits = bits;
    };
    const elsewhere = (t) => [toolbar, panel, statesPanel].some((n) => n.contains(t));
    container.addEventListener('pointerdown', (e) => {
      if (elsewhere(e.target) || e.pointerType === 'mouse' && o.touchControls !== true) return;
      const bits = bitsAt(e.clientX, e.clientY);
      if (!bits && !touch.contains(e.target)) return;
      e.preventDefault();
      app.start();
      fingers.set(e.pointerId, bits);
      refresh();
    }, true);
    window.addEventListener('pointermove', (e) => {
      if (!fingers.has(e.pointerId)) return;
      fingers.set(e.pointerId, bitsAt(e.clientX, e.clientY));
      refresh();
    });
    const lift = (e) => { if (fingers.delete(e.pointerId)) refresh(); };
    window.addEventListener('pointerup', lift);
    window.addEventListener('pointercancel', lift);
  }

  let toastTimer = 0;
  const ui = {
    canvas,
    message(text, ms = 2000) {
      toast.textContent = text;
      toast.classList.add('show');
      clearTimeout(toastTimer);
      if (ms) toastTimer = setTimeout(() => toast.classList.remove('show'), ms);
    },
    showStart() {
      start.hidden = false;
      start.querySelector('.st-start-hint').textContent = app.input.mouseMode === 'capture'
        ? 'The keyboard is the ST\'s. Click the picture to use the mouse; Esc lets it go.' : 'The keyboard is the ST\'s.';
    },
    hideStart() { start.hidden = true; toast.classList.remove('show'); canvas.focus({ preventScroll: true }); },
    toggleFullscreen,
    resize() {
      const r = screen.getBoundingClientRect();
      app.renderer.alignTop = touchWanted && r.height > r.width;
      app.renderer.resize(r.width, r.height, window.devicePixelRatio || 1);
      app.redraw();
    },
    update() {
      bWarp.classList.toggle('on', app.warp);
      bCrt.classList.toggle('on', app.renderer.scanlines > 0 || app.renderer.filter.enabled);
      bMouse.classList.toggle('on', document.pointerLockElement === canvas);
      bMute.innerHTML = icon(app.audio.muted ? 'mute' : 'sound');
      bPause.innerHTML = icon(app.paused ? 'play' : 'pause');
      bPause.title = (app.paused ? 'Resume' : 'Pause') + hk('pause');
    },
    refreshPanel() { if (!panel.hidden) buildPanel(); },
    refreshStates() { if (!statesPanel.hidden) buildStates(); },
    tick(warping) { warpTag.classList.toggle('on', !!warping); },
    attachInput() {
      const begin = () => app.start();
      start.addEventListener('click', begin);
      window.addEventListener('keydown', (e) => {
        if (!app.started && !start.hidden) begin();
        if (e.code === 'Escape' && !statesPanel.hidden) toggleStates(false);
      });
      screen.addEventListener('pointerdown', () => { app.start(); canvas.focus({ preventScroll: true }); });
      document.addEventListener('pointerlockchange', () => ui.update());
      tosInput.addEventListener('change', async () => {
        const f = tosInput.files[0];
        tosInput.value = '';
        if (f) app.setTos('own', { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }).then(() => buildPanel()).catch((e) => ui.message(String(e.message || e), 5000));
      });
      diskInput.addEventListener('change', async () => {
        const f = diskInput.files[0];
        diskInput.value = '';
        if (f) app.insertDisk(diskDrive, f.name, new Uint8Array(await f.arrayBuffer()));
      });
      fileInput.addEventListener('change', () => {
        if (fileInput.files[0]) app.loadFile(fileInput.files[0]).catch((e) => ui.message(String(e.message || e), 5000));
        fileInput.value = '';
      });
      if (canLoad) {
        let depth = 0;
        container.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; drop.hidden = false; });
        container.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; drop.hidden = true; } });
        container.addEventListener('dragover', (e) => e.preventDefault());
        container.addEventListener('drop', (e) => {
          e.preventDefault();
          depth = 0;
          drop.hidden = true;
          const f = e.dataTransfer.files[0];
          if (f) app.loadFile(f).catch((err) => ui.message(String(err.message || err), 5000));
        });
      }
      if (window.ResizeObserver) new ResizeObserver(() => ui.resize()).observe(screen);
      window.addEventListener('resize', () => ui.resize());
      document.addEventListener('fullscreenchange', () => ui.resize());
    },
  };
  return ui;
}
