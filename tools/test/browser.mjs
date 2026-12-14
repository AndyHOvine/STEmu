// Opens STEmu in a headless Firefox, loads a test program, and checks the page: no script
// errors, the machine runs, keys reach the ST's keyboard, it draws, save states and the files a
// program saves work, the settings change the machine, and Hewco BASIC's way of embedding it
// works. Firefox is driven through WebDriver BiDi (its --remote-debugging-port), with Node's
// own WebSocket (Node 22 or later). Skipped when no Firefox is found (set BROWSER to one).
// Run: node tools/test/browser.mjs. GPL v2 or later, see LICENSE.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { program, prune } from './prg.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BROWSERS = [process.env.BROWSER, '/usr/bin/firefox', '/usr/local/bin/firefox', '/snap/bin/firefox',
  'C:/Program Files/Mozilla Firefox/firefox.exe', '/Applications/Firefox.app/Contents/MacOS/firefox'].filter(Boolean);
const browser = BROWSERS.find((b) => fs.existsSync(b));
if (!browser || typeof WebSocket !== 'function') {
  console.log(browser ? 'Node has no WebSocket (Node 22 or later needed): browser test skipped' : 'No Firefox found: browser test skipped (set BROWSER)');
  process.exit(0);
}

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed++;
  else { failed++; console.log(`FAIL ${name}${detail ? ': ' + detail : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the test program: colour 1 in the screen's first word, a count of frames (Vsync), the last key
// from Crawcin, and a file SAVE.DAT written when Return is pressed
const PROGRAM = program(String.raw`
	.text
start:	move.w	#2,-(sp)		| Physbase
	trap	#14
	addq.l	#2,sp
	move.l	d0,a0
	move.w	#0xffff,(a0)
loop:	move.w	#37,-(sp)		| Vsync
	trap	#14
	addq.l	#2,sp
	addq.w	#1,count
	move.w	#0x0b,-(sp)		| Cconis
	trap	#1
	addq.l	#2,sp
	tst.w	d0
	beq.s	loop
	move.w	#7,-(sp)		| Crawcin
	trap	#1
	addq.l	#2,sp
	move.l	d0,key
	cmp.b	#13,d0
	bne.s	loop
	clr.w	-(sp)			| Fcreate, Fwrite, Fclose
	pea	fname
	move.w	#0x3c,-(sp)
	trap	#1
	addq.l	#8,sp
	move.w	d0,d7
	pea	key
	move.l	#4,-(sp)
	move.w	d7,-(sp)
	move.w	#0x40,-(sp)
	trap	#1
	lea	12(sp),sp
	move.w	d7,-(sp)
	move.w	#0x3e,-(sp)
	trap	#1
	addq.l	#4,sp
	bra.s	loop
	.data
fname:	.asciz	"SAVE.DAT"
	.bss
	.even
key:	.ds.l	1
count:	.ds.w	1
`, { group: 'browser' });
prune('browser');
const COUNT = PROGRAM.syms.count, KEY = PROGRAM.syms.key;
const peek = (name, kind, at) => `(() => { const m = window.${name}.machine; return m.${kind}(m.program.text + ${at}); })()`;

// the page Hewco BASIC makes (as for PCEmu), cut down: the program goes in through addFile in
// place of the config's media, and the full-screen request is replaced
const hewcoPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/css/stemu.css">
<style>html, body { margin: 0; height: 100%; } #emu { position: fixed; inset: 0; }</style></head>
<body><div id="emu" tabindex="-1"></div><script type="module">
const bytes = new Uint8Array(await (await fetch('/test.prg')).arrayBuffer());
const el = document.getElementById('emu');
window.fullscreenAsked = 0;
el.requestFullscreen = () => { window.fullscreenAsked++; return Promise.resolve(); };
const mod = await import('/js/stemu.js');
// as Hewco's debugger does: its traps go in when the program does, on emu.machine
const { AtariST } = await import('/js/emu/st.js');
const loadPrg = AtariST.prototype.loadPrg;
window.loadOnMachine = [];
AtariST.prototype.loadPrg = function (b, o) { const r = loadPrg.call(this, b, o); window.loadOnMachine.push(window.hewcoEmuEarly && window.hewcoEmuEarly.machine === this); return r; };
const emu = new mod.STEmu(el, { model: 'ste', urlParams: false, ui: { title: 'Hewco test', clickToStart: true }, hotkeys: { fullscreen: '' } });
window.hewcoEmuEarly = emu;
emu.loadConfiguredMedia = async () => { await emu.addFile('MAIN.PRG', bytes, 'prg'); };
await emu.init();
const push = emu.audio.push.bind(emu.audio);
window.pushed = 0;
emu.audio.push = (s) => { window.pushed += s.length; return push(s); };
window.hewcoEmu = emu;
</script></body></html>`;

// ---- a tiny static server for web/ plus the test program
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/test.prg') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(Buffer.from(PROGRAM.bytes)); return; }
  if (url === '/hewco.html') { res.writeHead(200, { 'Content-Type': 'text/html' }).end(hewcoPage); return; }
  const file = path.join(root, 'web', url === '/' ? 'index.html' : url);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(data);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PAGE = `http://127.0.0.1:${server.address().port}`;

// ---- Firefox, and a WebDriver BiDi session
const BIDI_PORT = 9300 + Math.floor(Math.random() * 600);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'stemu-test-'));
fs.writeFileSync(path.join(profile, 'user.js'), 'user_pref("media.autoplay.default", 0);\nuser_pref("browser.shell.checkDefaultBrowser", false);\n');
const proc = spawn(browser, ['--headless', '--no-remote', '--profile', profile, `--remote-debugging-port=${BIDI_PORT}`, '--window-size=1024,768', 'about:blank'], { stdio: 'ignore' });

class Bidi {
  async connect() {
    for (let i = 0; i < 100; i++) {
      try {
        this.ws = await new Promise((res, rej) => {
          const ws = new WebSocket(`ws://127.0.0.1:${BIDI_PORT}/session`);
          ws.onopen = () => res(ws);
          ws.onerror = () => rej(new Error('no answer'));
        });
        break;
      } catch { await sleep(200); }
    }
    if (!this.ws) throw new Error('Firefox did not answer');
    this.id = 0;
    this.waiting = new Map();
    this.errors = [];
    this.ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.waiting.has(msg.id)) { this.waiting.get(msg.id)(msg); this.waiting.delete(msg.id); }
      else if (msg.method === 'log.entryAdded' && msg.params.level === 'error') this.errors.push(msg.params.text);
    };
    await this.call('session.new', { capabilities: {} });
    await this.call('session.subscribe', { events: ['log.entryAdded'] });
    const tree = await this.call('browsingContext.getTree', {});
    this.context = tree.contexts[0].context;
  }

  call(method, params) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.waiting.set(id, (m) => (m.type === 'error' ? rej(new Error(`${method}: ${m.error} ${m.message}`)) : res(m.result))));
  }

  navigate(url) { return this.call('browsingContext.navigate', { context: this.context, url, wait: 'complete' }); }

  // an expression's value (anything JSON can carry), awaited if it is a promise
  async eval(expr) {
    const r = await this.call('script.evaluate', {
      expression: `Promise.resolve(${expr}).then((v) => JSON.stringify(v === undefined ? null : v))`,
      target: { context: this.context }, awaitPromise: true,
    });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return JSON.parse(r.result.value);
  }

  // keys as WebDriver names them: a character, or \uE007 (Enter) and the like; mods held
  key(value, mods = []) {
    const acts = [...mods.map((m) => ({ type: 'keyDown', value: m })), { type: 'keyDown', value }, { type: 'pause', duration: 50 }, { type: 'keyUp', value }, ...mods.reverse().map((m) => ({ type: 'keyUp', value: m }))];
    return this.call('input.performActions', { context: this.context, actions: [{ type: 'key', id: 'keyboard', actions: acts }] });
  }

  screenshot() { return this.call('browsingContext.captureScreenshot', { context: this.context }); }
}
const KEY_ENTER = '\uE007', KEY_SHIFT = '\uE008', KEY_F11 = '\uE03B';

const p = new Bidi();
try {
  await p.connect();

  // ---- the page as published, its address saying which program
  await p.navigate(`${PAGE}/?file=test.prg&scanlines=0.35`);
  let started = false;
  for (let i = 0; i < 50 && !started; i++) { await sleep(200); started = await p.eval('!!(window.stemu && window.stemu.machine && window.stemu.program)').catch(() => false); }
  check('the page makes a machine with the program in', started);
  await p.eval('(window.stemu.start(), true)');
  let frames = 0;
  for (let i = 0; i < 20 && frames < 30; i++) { await sleep(200); frames = await p.eval(peek('stemu', 'peekWord', COUNT)); }
  check('the program runs (frames counted by Vsync)', frames >= 30, String(frames));
  await p.eval('(document.querySelector("canvas").focus(), true)');
  await p.key('a');
  await sleep(300);
  const k = await p.eval(peek('stemu', 'peekLong', KEY));
  check('a key reaches the ST (Crawcin: A = $001E0061)', k === 0x1e0061, k.toString(16));
  await p.key(KEY_ENTER);
  await sleep(400);
  check('the program wrote a file on the drive', await p.eval('window.stemu.machine.files.has("SAVE.DAT")'));
  check('the page keeps it in the browser', await p.eval('(window.stemu.saveDisk(), window.stemu.savedFileNames().join())') === 'SAVE.DAT');
  const kept = await p.eval('(window.stemu.boot(), window.stemu.machine.files.has("SAVE.DAT"))');
  check('a new boot has the saved file again', kept);
  await sleep(500);
  const px = await p.eval('window.stemu.machine.pixel(0, 0)');
  check('the picture: low resolution with its border, pixel 0 in colour 1 (red)', (px >>> 0) === 0xff0000ff && await p.eval('window.stemu.machine.video.width') === 384, (px >>> 0).toString(16));
  const shot = await p.screenshot();
  const png = Buffer.from(shot.data, 'base64');
  fs.writeFileSync(path.join(os.tmpdir(), 'stemu-browser.png'), png);
  check('a screenshot was taken', png.length > 2000);
  // Shift+F11 pauses
  await p.key(KEY_F11, [KEY_SHIFT]);
  const f1 = await p.eval(peek('stemu', 'peekWord', COUNT));
  await sleep(300);
  const f2 = await p.eval(peek('stemu', 'peekWord', COUNT));
  check('Shift+F11 pauses', (await p.eval('window.stemu.paused')) && f1 === f2, `${f1} ${f2}`);
  await p.eval('(window.stemu.pause(false), true)');
  const saved = await p.eval('window.stemu.saveState(1).then(() => window.stemu.listStates()).then((l) => !!l[0])');
  check('save state slot 1', saved);
  const loaded = await p.eval('window.stemu.loadState(1)');
  check('load state slot 1', loaded === true);
  check('the settings panel opens', await p.eval('([...document.querySelectorAll(".st-toolbar button")].find((b) => b.title === "Settings").click(), !document.querySelector(".st-panel").hidden)'));
  // another model: the same machine object set up again (a new one would run slower)
  check('an STE from the settings: the same machine, switched on again', await p.eval('(window.before = window.stemu.machine, window.stemu.setMachine({ model: "ste" }), window.stemu.machine === window.before && window.stemu.machine.ste && window.stemu.machine.cpu.cycles < 1e6)'));
  let again = 0;
  for (let i = 0; i < 20 && again < 30; i++) { await sleep(200); again = await p.eval(peek('stemu', 'peekWord', COUNT)); }
  check('the program runs again on the STE', again >= 30, String(again));
  check('60 Hz from the settings', await p.eval('(window.stemu.setMachine({ hz: 60 }), window.stemu.machine.video.hz)') === 60);
  await p.eval('window.stemu.setMachine({ monitor: "mono" })');
  await sleep(600);
  check('the monochrome monitor from the settings: 71 Hz, the 704 x 528 frame on the canvas', await p.eval('[window.stemu.machine.monitor, window.stemu.machine.video.frameHz, window.stemu.renderer.frameW, window.stemu.renderer.frameH].join()') === 'mono,71,704,528',
    await p.eval('[window.stemu.machine.monitor, window.stemu.machine.video.frameHz, window.stemu.renderer.frameW, window.stemu.renderer.frameH].join()'));
  await p.eval('window.stemu.setMachine({ monitor: "colour" })');
  check('no script errors on the page', !p.errors.length, JSON.stringify(p.errors).slice(0, 500));

  // ---- EmuTOS chosen in the settings (when web/roms/emutos.img is there): the program goes
  // into the AUTO folder of a disk made for it, runs under TOS, writes its file to that disk,
  // which the page keeps and gives back on the next boot
  if (fs.existsSync(path.join(root, 'web/roms/emutos.img'))) {
    p.errors.length = 0;
    const run = (n) => `(() => { const m = window.stemu.machine; for (let i = 0; i < ${n}; i++) m.runFrame(); return true; })()`;
    await p.eval('window.stemu.setMachine({ model: "st", hz: 50 })');
    await p.eval('window.stemu.setTos("emutos")');
    await p.eval('(window.stemu.setFastDisk(true), window.stemu.pause(true), true)');
    check('EmuTOS from the settings: it boots, a disk made for the program in A', await p.eval('[window.stemu.machine.tos.tosRom, window.stemu.machine.disk && window.stemu.machine.disk.name].join()') === 'true,TEST.ST');
    await p.eval(run(500));
    // (the program's first word of the screen is colour 1: red under TOS's palette)
    check('EmuTOS: the program runs from the AUTO folder', (await p.eval('window.stemu.machine.pixel(0, 0)') & 0xffffff) === 0x0000ff, ((await p.eval('window.stemu.machine.pixel(0, 0)')) >>> 0).toString(16));
    await p.eval('(window.stemu.machine.key("Enter", true), true)');
    await p.eval(run(10));
    await p.eval('(window.stemu.machine.key("Enter", false), true)');
    await p.eval(run(150));
    check('EmuTOS: the program writes its file onto the disk', await p.eval('window.stemu.machine.disk.dirty && [...window.stemu.machine.disk.files().keys()].includes("SAVE.DAT")'));
    check('EmuTOS: the page keeps the disk in the browser', await p.eval('(window.stemu.saveDisk(), window.stemu.savedFileNames().includes("TEST.ST"))'));
    check('EmuTOS: a new boot has the disk as it was left', await p.eval('(window.stemu.boot(), [...window.stemu.machine.disk.files().keys()].includes("SAVE.DAT"))'));
    await p.eval('window.stemu.insertDisk(1, "other.st", window.stemu.machine.disk.bytes())');
    check('EmuTOS: a disk put in drive B', await p.eval('window.stemu.machine.diskIn(1).name') === 'OTHER.ST');
    check('the settings panel shows the TOS and the drives', await p.eval('(window.stemu.ui.refreshPanel(), document.querySelector(".st-drives").textContent.includes("TEST.ST") && [...document.querySelectorAll(".st-panel select")].some((s) => s.value === "emutos"))'));
    await p.eval('window.stemu.setTos("none")');
    await p.eval('(window.stemu.pause(false), true)');
    let back = 0;
    for (let i = 0; i < 20 && back < 30; i++) { await sleep(200); back = await p.eval(peek('stemu', 'peekWord', COUNT)); }
    check('no TOS again: the program runs at once', back >= 30, String(back));
    check('EmuTOS: no script errors', !p.errors.length, JSON.stringify(p.errors).slice(0, 500));
  }

  // ---- Hewco's way: the class made by hand, media from addFile, VS Code's full screen
  p.errors.length = 0;
  await p.navigate(`${PAGE}/hewco.html`);
  started = false;
  for (let i = 0; i < 50 && !started; i++) { await sleep(200); started = await p.eval('!!(window.hewcoEmu && window.hewcoEmu.machine && window.hewcoEmu.program)').catch(() => false); }
  check('Hewco: new STEmu(el, options), addFile, init', started);
  await p.eval('(window.hewcoEmu.start(), true)');
  await sleep(1200);
  check('Hewco: the program runs', await p.eval(peek('hewcoEmu', 'peekWord', COUNT)) > 20);
  check('Hewco: emu.audio has push, ready, ctx, sampleRate',
    await p.eval('(() => { const a = window.hewcoEmu.audio; return typeof a.push === "function" && "ready" in a && "ctx" in a && a.sampleRate > 0; })()'));
  const pushed = await p.eval('window.pushed');
  check('Hewco: the sound goes through audio.push', pushed > 0, `${pushed} (the audio ready: ${await p.eval('window.hewcoEmu.audio.ready')})`);
  await p.eval('(window.hewcoEmu.pause(true), true)');
  check('Hewco: pause(true) and paused', await p.eval('window.hewcoEmu.paused') === true);
  await p.eval('(window.hewcoEmu.pause(false), true)');
  await p.eval('([...document.querySelectorAll(".st-toolbar button")].find((b) => b.title.startsWith("Full screen")).click(), true)');
  check('Hewco: the full-screen button asks el.requestFullscreen', await p.eval('window.fullscreenAsked') === 1);
  check('Hewco: loadPrg runs on emu.machine (the debugger hook)', JSON.stringify(await p.eval('window.loadOnMachine')) === '[true]', JSON.stringify(await p.eval('window.loadOnMachine')));
  check('Hewco: the STE asked for', await p.eval('window.hewcoEmu.machine.model') === 'ste');
  check('Hewco: no script errors', !p.errors.length, JSON.stringify(p.errors).slice(0, 500));
} catch (e) {
  check('the browser test ran', false, String(e.stack || e));
} finally {
  try { await p.call('session.end', {}); } catch { }
  proc.kill();
  server.close();
  setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { } }, 500);
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
