// The picture for STEmu: the machine's frame drawn into the page's canvas (from PCEmu's, by
// HEWCO). GPL v2 or later, see LICENSE.
//
// The frame is the ST's picture with its border: 384 x 276 in low resolution, 768 x 276 in
// medium (each line of either is one of the monitor's lines), 704 x 528 in high resolution on
// the monochrome monitor. It is shown as a television or the SC1224 monitor would: 4:3 for the
// whole frame, or with square pixels (each pixel of low resolution as wide as it is high; high
// resolution's are square either way), scaled by a whole number when integerScale is on and it
// fits. Scanlines darken the gaps between the monitor's lines, as on a CRT. The CRT filter
// (crtfilter.js, the other emulators' own) draws the tube over the picture: the glass's bulge
// and rounded corners, the beam's bleed and glow, its scan lines, mask and tint. WebGL does the
// drawing, with a plain 2D canvas (without the scanlines or the filter) when WebGL is not there.

import { CrtFilter, FILTER_DEFAULTS, FS_BEAM, FS_SCREEN } from './crtfilter.js';

// filter: true or false, or an object of the CRT filter's settings (crtfilter.js)
export const DISPLAY_DEFAULTS = { aspect: '4:3', scanlines: 0, integerScale: false, smooth: false, filter: true };

const VS = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FS = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_frame;
uniform vec2 u_size;
uniform float u_lines;
uniform float u_scan;
void main() {
  vec3 c = texture2D(u_frame, v_uv).rgb;
  if (u_scan > 0.0) {
    // dark between the monitor's lines: each line bright in its middle
    float f = fract(v_uv.y * u_lines);
    float k = 1.0 - u_scan * pow(abs(f - 0.5) * 2.0, 2.0);
    c *= k;
  }
  gl_FragColor = vec4(c, 1.0);
}`;

// For drawing into a texture the filter reads: its first row the frame's top line, as the
// frame's own texture has it.
const VS_FLAT = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

// A program and its uniforms by name (an array's first item as 'u_x[0]').
function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'a_pos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    u[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    Object.assign(this, DISPLAY_DEFAULTS);
    this.filter = { ...FILTER_DEFAULTS };
    this.crtFilter = new CrtFilter();
    this.dpr = 1;
    this.viewport = { x: 0, y: 0, w: 1, h: 1 };
    this.frameW = 0; this.frameH = 0;
    this.dirty = true;
    this.alignTop = false;
    this.gl = null;
    try { this.initGl(); } catch (e) { console.warn('WebGL unavailable, using a 2D canvas', e); this.gl = null; }
    if (!this.gl) this.ctx2d = canvas.getContext('2d');
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.gl = null; });
    canvas.addEventListener('webglcontextrestored', () => { this.initGl(); this.frameW = 0; this.dirty = true; });
  }

  initGl() {
    const gl = this.canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: false });
    if (!gl) return;
    this.gl = gl;
    const plain = program(gl, VS, FS);
    this.prog = plain.p;
    this.u = plain.u;
    // the CRT filter: the scanlines into a texture first (when chosen), the beam, the glass
    this.progScan = program(gl, VS_FLAT, FS);
    this.progBeam = program(gl, VS_FLAT, FS_BEAM);
    this.progScreen = program(gl, VS_FLAT, FS_SCREEN);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.texW = this.texH = 0;
    const target = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return { tex: t, fbo: gl.createFramebuffer(), w: 0, h: 0 };
    };
    this.rtScan = target();
    this.rtBeam = target();
    this.setFilter();
  }

  setFilter() {
    if (this.gl) this.texFilter(this.tex, this.smooth);
  }

  texFilter(tex, smooth) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const f = smooth ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
  }

  // a texture to draw into, w x h
  sizeTarget(rt, w, h) {
    if (rt.w === w && rt.h === h) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, rt.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt.tex, 0);
    rt.w = w; rt.h = h;
  }

  configure(opts) {
    if (opts.aspect !== undefined) this.aspect = opts.aspect === 'square' ? 'square' : '4:3';
    if (opts.scanlines !== undefined) this.scanlines = Math.max(0, Math.min(1, Number(opts.scanlines) || 0));
    if (opts.integerScale !== undefined) this.integerScale = !!opts.integerScale;
    if (opts.smooth !== undefined) { this.smooth = !!opts.smooth; this.setFilter(); }
    if (opts.filter !== undefined) Object.assign(this.filter, typeof opts.filter === 'object' ? opts.filter : { enabled: !!opts.filter });
    this.dirty = true;
  }

  // the picture's size on the screen: the biggest that fits, 4:3 or square pixels
  // cpc: the frame's columns a low resolution pixel (2 in medium)
  layout(fw, fh, mono = false, cpc = fw === 768 ? 2 : 1) {
    const cw = this.canvas.width, ch = this.canvas.height;
    // (by low resolution's pixels: medium's frame is twice as wide for the same picture; the
    // monochrome monitor's pixels are square)
    const bw = mono ? fw : fw / cpc;
    // the monitor's shape: 4:3 for the usual 384 pixels, wider when the side borders are open
    // (a frame of 464), or square pixels (medium resolution's are half as wide)
    const ratio = this.aspect === 'square' ? bw / fh : mono ? 4 / 3 : (4 / 3) * (bw / 384);
    let w = Math.min(cw, ch * ratio), h = w / ratio;
    if (this.integerScale) {
      const k = Math.floor(Math.min(cw / bw, ch / (bw / ratio)));
      if (k >= 1) { w = bw * k; h = w / ratio; if (this.aspect === 'square') h = fh * k; }
    }
    w = Math.round(w); h = Math.round(h);
    const y = this.alignTop ? ch - h : Math.floor((ch - h) / 2);
    this.viewport = { x: Math.floor((cw - w) / 2), y, w, h };
    this.frameW = fw; this.frameH = fh;
  }

  resize(cssW, cssH, dpr) {
    const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
    this.dirty = true;
  }

  // where a point of the page (client x, y) is on the picture: 0-1 each way, or null outside
  toPicture(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const sx = this.canvas.width / r.width, sy = this.canvas.height / r.height;
    const x = (clientX - r.left) * sx, y = (clientY - r.top) * sy;
    const vp = this.viewport;
    const top = this.canvas.height - vp.y - vp.h;
    const u = (x - vp.x) / vp.w, v = (y - top) / vp.h;
    return { x: u, y: v, inside: u >= 0 && u <= 1 && v >= 0 && v <= 1 };
  }

  // video: the machine's video (fb, width, height)
  draw(video) {
    const fw = video.width, fh = video.height;
    if (this.dirty || fw !== this.frameW || fh !== this.frameH) { this.layout(fw, fh, !!video.mono, video.cpc || 1); this.dirty = false; }
    if (this.gl) this.drawGl(video.fb, fw, fh); else this.draw2d(video.fb, fw, fh);
  }

  drawGl(fb, fw, fh) {
    const gl = this.gl;
    const bytes = new Uint8Array(fb.buffer, fb.byteOffset, fw * fh * 4);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (fw !== this.texW || fh !== this.texH) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, fw, fh, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      this.texW = fw; this.texH = fh;
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, fw, fh, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    if (this.filter.enabled) { this.drawFilter(fw, fh); return; }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const vp = this.viewport;
    gl.viewport(vp.x, vp.y, vp.w, vp.h);
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.u.u_frame, 0);
    gl.uniform2f(this.u.u_size, fw, fh);
    // the monitor's lines: the frame's rows
    const lines = fh;
    gl.uniform1f(this.u.u_lines, lines);
    // scanlines only show when each line is at least 3 screen pixels high
    gl.uniform1f(this.u.u_scan, vp.h / lines >= 2.5 ? this.scanlines : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // The CRT filter, as the other emulators draw it: the scanlines first when chosen (each of
  // the monitor's lines made several rows of a texture, dark between), then the beam's bleed
  // and glow (when on), then the glass, scan lines, mask and tint onto the screen.
  drawFilter(fw, fh) {
    const gl = this.gl;
    const vp = this.viewport;
    let pic = { tex: this.tex, w: fw, h: fh };

    const rows = Math.max(2, Math.floor(vp.h / fh));
    if (this.scanlines > 0 && vp.h / fh >= 2.5) {
      const s = this.progScan;
      this.sizeTarget(this.rtScan, fw, fh * rows);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.rtScan.fbo);
      gl.viewport(0, 0, fw, fh * rows);
      gl.useProgram(s.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.uniform1i(s.u.u_frame, 0);
      gl.uniform1f(s.u.u_lines, fh);
      gl.uniform1f(s.u.u_scan, this.scanlines);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      pic = this.rtScan;
    }

    const p = this.crtFilter.params(this.filter, vp.w, vp.h, pic.w, pic.h, pic.w / fw, pic.h / fh, this.dpr || 1, true);
    if (p.beamPass) {
      const b = this.progBeam;
      this.sizeTarget(this.rtBeam, pic.w, pic.h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.rtBeam.fbo);
      gl.viewport(0, 0, pic.w, pic.h);
      gl.useProgram(b.p);
      gl.activeTexture(gl.TEXTURE0);
      this.texFilter(pic.tex, false);
      gl.uniform1i(b.u.u_frame, 0);
      gl.uniform4fv(b.u['u_beam[0]'], p.beam);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      pic = this.rtBeam;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.viewport(vp.x, vp.y, vp.w, vp.h);
    const s = this.progScreen;
    gl.useProgram(s.p);
    gl.activeTexture(gl.TEXTURE0);
    this.texFilter(pic.tex, true);
    gl.uniform1i(s.u.u_src, 0);
    gl.uniform2f(s.u.u_srcSize, pic.w, pic.h);
    // sharp pixels: sharp-bilinear at the picture's scale; smooth ones: plain bilinear
    if (this.smooth) gl.uniform2f(s.u.u_scale, 1, 1);
    else gl.uniform2f(s.u.u_scale, vp.w / pic.w, vp.h / pic.h);
    gl.uniform2f(s.u.u_rectGl, vp.x, vp.y + vp.h - 1);
    gl.uniform4fv(s.u['u_screen[0]'], p.screen);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // the frame's own texture as the plain drawing wants it
    this.setFilter();
  }

  draw2d(fb, fw, fh) {
    const ctx = this.ctx2d;
    if (!ctx) return;
    if (!this.image || this.image.width !== fw || this.image.height !== fh) {
      this.image = new ImageData(fw, fh);
      this.offscreen = document.createElement('canvas');
      this.offscreen.width = fw;
      this.offscreen.height = fh;
    }
    new Uint32Array(this.image.data.buffer).set(fb.subarray(0, fw * fh));
    this.offscreen.getContext('2d').putImageData(this.image, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.imageSmoothingEnabled = this.smooth;
    const vp = this.viewport;
    ctx.drawImage(this.offscreen, vp.x, this.canvas.height - vp.y - vp.h, vp.w, vp.h);
  }
}
