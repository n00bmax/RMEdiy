/* The graphics card as a canvas for the meter faces.
 *
 * A canvas is painted by the card already, but every fillRect is an order of its own, and a
 * wall of 192 meters has some ten thousand of them in each frame. Here the same orders are
 * collected, and the whole wall goes to the card as one. The faces do not know: they draw on
 * something that answers like a 2D context. Only what the faces use is there. Anything else
 * goes into a picture (drawPicture), which a real 2D context draws once. */

const GPU_ATLAS = { w: 2048, h: 4096 };   // where pictures and words are kept, on the card
const GPU_ROW = 16;                       // numbers for one shape
const GPU_RECT = 0, GPU_RECT_DOWN = 1, GPU_PICTURE = 2, GPU_WORD = 3, GPU_SHAPE = 4, GPU_RING = 5;
const GPU_VERTEX = `#version 300 es
layout(location=0) in vec4 a; layout(location=1) in vec4 b; layout(location=2) in vec2 from;
layout(location=3) in vec4 c0; layout(location=4) in vec4 c1; layout(location=5) in float kind;
uniform vec2 size;
out vec2 p; flat out vec4 fa, fb, f0, f1; flat out vec2 ff; flat out int fk;
void main() {
  vec2 lo = a.xy, hi = a.xy + a.zw;
  if (kind > 4.5) { float r = a.z + a.w; lo = a.xy - r; hi = a.xy + r; }
  else if (kind > 3.5) { lo = min(min(a.xy, a.zw), min(b.xy, b.zw)); hi = max(max(a.xy, a.zw), max(b.xy, b.zw)); }
  if (kind < 1.5 || kind > 3.5) { lo = floor(lo) - 1.0; hi = ceil(hi) + 1.0; }
  p = mix(lo, hi, vec2(gl_VertexID & 1, gl_VertexID >> 1));
  gl_Position = vec4(p.x / size.x * 2.0 - 1.0, 1.0 - p.y / size.y * 2.0, 0.0, 1.0);
  fa = a; fb = b; f0 = c0; f1 = c1; ff = from; fk = int(kind + 0.5);
}`;
/* How much of a pixel a shape covers is calculated, so edges are as smooth as on a 2D canvas. */
const GPU_FRAGMENT = `#version 300 es
precision highp float; precision highp int;
in vec2 p; flat in vec4 fa, fb, f0, f1; flat in vec2 ff; flat in int fk;
uniform sampler2D atlas; out vec4 result;
float side(vec2 q, vec2 r) {
  vec2 e = r - q; float n = length(e);
  return n < 0.001 ? 1.0 : clamp((e.x * (p.y - q.y) - e.y * (p.x - q.x)) / n + 0.5, 0.0, 1.0);
}
void main() {
  if (fk <= 1) {
    vec2 k = clamp(min(p + 0.5, fa.xy + fa.zw) - max(p - 0.5, fa.xy), 0.0, 1.0);
    vec2 t = clamp((p - fa.xy) / max(fa.zw, vec2(0.001)), 0.0, 1.0);
    result = mix(f0, f1, fk == 0 ? t.x : t.y) * k.x * k.y;
  } else if (fk <= 3) {
    vec4 s = texelFetch(atlas, ivec2(floor(ff + p - fa.xy)), 0);
    result = fk == 2 ? s * f0.a : f0 * s.a;
  } else if (fk == 4) {
    float across = side(fa.xy, fa.zw) + side(fb.xy, fb.zw) - 1.0, along = side(fa.zw, fb.xy) + side(fb.zw, fa.xy) - 1.0;
    result = f0 * max(across, 0.0) * max(along, 0.0);
  } else {
    vec2 d = p - fa.xy; float n = length(d), k = clamp(0.5 - abs(n - fa.z) + fa.w, 0.0, 1.0), span = fb.y - fb.x;
    if (span < 6.283) {
      float at = mod(atan(d.y, d.x) - fb.x, 6.2831853);
      k *= clamp((at < span ? min(at, span - at) : -min(at - span, 6.2831853 - at)) * n + 0.5, 0.0, 1.0);
    }
    result = f0 * k;
  }
}`;
class GPUPainter {
  constructor() {
    this.screen = document.createElement("canvas");
    const gl = this.gl = this.screen.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("no WebGL 2");
    const program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, GPU_VERTEX], [gl.FRAGMENT_SHADER, GPU_FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || "the shaders do not link");
    gl.useProgram(program);
    this.size = gl.getUniformLocation(program, "size");
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    for (const [at, count, type, offset] of [[0, 4, gl.FLOAT, 0], [1, 4, gl.FLOAT, 16], [2, 2, gl.FLOAT, 32], [3, 4, gl.UNSIGNED_BYTE, 40], [4, 4, gl.UNSIGNED_BYTE, 44], [5, 1, gl.FLOAT, 48]]) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, count, type, type === gl.UNSIGNED_BYTE, GPU_ROW * 4, offset);
      gl.vertexAttribDivisor(at, 1);
    }
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, GPU_ATLAS.w, GPU_ATLAS.h);
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.room(4096);
    this.words = new OffscreenCanvas(8, 8).getContext("2d");
    this.colours = new Map();
    this.forget();
  }
  room(rows) {
    const was = this.data;
    this.data = new Float32Array(rows * GPU_ROW);
    this.bits = new Uint32Array(this.data.buffer);
    if (was) this.data.set(was);
  }
  /* Everything kept on the card goes: another theme has other pictures. */
  forget() {
    this.kept = new Map();
    this.shelf = { x: 0, y: 0, h: 0 };
  }
  /* What is drawn until end() lands in this part of the canvas behind `to`. */
  begin(to, top, width, height) {
    const dpr = this.dpr = screenScale(), gl = this.gl;
    this.to = to;
    this.canvas = to.canvas;
    this.top = Math.round(top * dpr);
    this.w = Math.min(to.canvas.width, Math.ceil(width * dpr));
    this.h = Math.min(to.canvas.height - this.top, Math.ceil(height * dpr));
    if (this.screen.width < this.w || this.screen.height < this.h) {
      this.screen.width = Math.max(this.screen.width, this.w);
      this.screen.height = Math.max(this.screen.height, this.h);
    }
    gl.viewport(0, 0, this.screen.width, this.screen.height);
    gl.uniform2f(this.size, this.screen.width, this.screen.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.count = 0;
    this.stack = [];
    Object.assign(this, { fillStyle: "#000", strokeStyle: "#000", globalAlpha: 1, lineWidth: 1, font: "10px sans-serif", textAlign: "left", textBaseline: "alphabetic" });
    return this;
  }
  send() {
    const gl = this.gl;
    if (!this.count) return;
    gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, this.count * GPU_ROW), gl.STREAM_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
    this.count = 0;
  }
  end() {
    this.send();
    if (this.gl.isContextLost()) throw new Error("the graphics card was lost");
    if (this.w < 1 || this.h < 1) return;
    this.to.save();
    this.to.setTransform(1, 0, 0, 1, 0, 0);
    this.to.drawImage(this.screen, 0, 0, this.w, this.h, 0, this.top, this.w, this.h);
    this.to.restore();
  }
  put(kind, ax, ay, az, aw, c0, c1 = c0, bx = 0, by = 0, bz = 0, bw = 0, u = 0, v = 0) {
    if ((this.count + 1) * GPU_ROW > this.data.length) this.room((this.data.length / GPU_ROW) * 2);
    const i = this.count * GPU_ROW, d = this.data;
    d[i] = ax; d[i + 1] = ay; d[i + 2] = az; d[i + 3] = aw;
    d[i + 4] = bx; d[i + 5] = by; d[i + 6] = bz; d[i + 7] = bw;
    d[i + 8] = u; d[i + 9] = v;
    this.bits[i + 10] = c0; this.bits[i + 11] = c1;
    d[i + 12] = kind;
    this.count += 1;
  }
  /* A colour as the card takes it, multiplied by its own alpha. The browser reads the text. */
  parts(text) {
    let c = this.colours.get(text);
    if (c) return c;
    const pen = this.reader ??= new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
    pen.clearRect(0, 0, 1, 1);
    pen.fillStyle = "#000";
    pen.fillStyle = text;
    pen.fillRect(0, 0, 1, 1);
    c = [...pen.getImageData(0, 0, 1, 1).data];
    if (this.colours.size > 500) this.colours.clear();
    this.colours.set(text, c);
    return c;
  }
  pack([r, g, b, alpha]) {
    const a = (alpha / 255) * this.globalAlpha;
    return ((Math.round(a * 255) << 24) | (Math.round(b * a) << 16) | (Math.round(g * a) << 8) | Math.round(r * a)) >>> 0;
  }
  colour(text) { return this.pack(this.parts(text)); }

  /* ---- what the faces call ------------------------------------------------ */
  save() {
    const { fillStyle, strokeStyle, globalAlpha, lineWidth, font, textAlign, textBaseline } = this;
    this.stack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, font, textAlign, textBaseline });
  }
  restore() { Object.assign(this, this.stack.pop()); }
  measureText(text) {
    this.words.font = this.font;
    return this.words.measureText(text);
  }
  fillRect(x, y, w, h) {
    const k = this.dpr, style = this.fillStyle;
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    if (!(w > 0 && h > 0)) return;
    if (style.stops) this.fillBlend(style, x * k, y * k - this.top, w * k, h * k);
    else this.put(GPU_RECT, x * k, y * k - this.top, w * k, h * k, this.colour(style));
  }
  createLinearGradient(x0, y0, x1, y1) {
    const stops = [];
    return { x0, y0, x1, y1, stops, addColorStop: (at, colour) => { stops.push([at, colour]); } };
  }
  /* A blend runs along the bar, which is cut where one colour ends and the next begins. */
  fillBlend(g, x, y, w, h) {
    const k = this.dpr, down = g.x0 === g.x1, start = down ? g.y0 * k - this.top : g.x0 * k, long = (down ? g.y1 - g.y0 : g.x1 - g.x0) * k;
    const lo = down ? y : x, hi = lo + (down ? h : w);
    let stops = g.stops.map(([at, c]) => [start + at * long, this.parts(c)]);
    if (long < 0) stops.reverse();
    stops = [[-1e6, stops[0][1]], ...stops, [1e6, stops.at(-1)[1]]];
    for (let i = 1; i < stops.length; i += 1) {
      const [p0, c0] = stops[i - 1], [p1, c1] = stops[i];
      const from = Math.max(lo, Math.round(p0)), to = Math.min(hi, Math.round(p1));
      if (to <= from) continue;
      const mix = (p) => c0.map((v, n) => v + (c1[n] - v) * clamp((p - p0) / (p1 - p0), 0, 1));
      const a = this.pack(mix(from)), b = this.pack(mix(to));
      if (down) this.put(GPU_RECT_DOWN, x, from, w, to - from, a, b); else this.put(GPU_RECT, from, y, to - from, h, a, b);
    }
  }
  strokeRect(x, y, w, h) {
    const was = this.fillStyle, t = this.lineWidth, o = t / 2;
    this.fillStyle = this.strokeStyle;
    this.fillRect(x - o, y - o, w + t, t);
    this.fillRect(x - o, y + h - o, w + t, t);
    this.fillRect(x - o, y + o, t, h - t);
    this.fillRect(x + w - o, y + o, t, h - t);
    this.fillStyle = was;
  }
  beginPath() { this.lines = []; this.arcs = []; }
  moveTo(x, y) { this.lines.push([x * this.dpr, y * this.dpr - this.top]); this.lines.at(-1).first = true; }
  lineTo(x, y) { this.lines.push([x * this.dpr, y * this.dpr - this.top]); }
  closePath() { /* a filled shape is closed already */ }
  arc(x, y, r, from, to) { this.arcs.push([x * this.dpr, y * this.dpr - this.top, r * this.dpr, from, to]); }
  shape(q, colour) {
    let area = 0;
    q.forEach(([x, y], i) => { const [u, v] = q[(i + 1) % q.length]; area += x * v - u * y; });
    if (area < 0) q.reverse();
    const d = q[3] || q[2];
    this.put(GPU_SHAPE, q[0][0], q[0][1], q[1][0], q[1][1], colour, colour, q[2][0], q[2][1], d[0], d[1]);
  }
  fill() {
    const colour = this.colour(this.fillStyle);
    for (const [x, y, r] of this.arcs) this.put(GPU_RING, x, y, 0, r, colour, colour, 0, 7);
    if (this.lines.length > 4) throw new Error("a shape with more than four corners belongs in a picture");
    if (this.lines.length > 2) this.shape([...this.lines], colour);
  }
  stroke() {
    const colour = this.colour(this.strokeStyle), half = (this.lineWidth * this.dpr) / 2;
    for (const [x, y, r, from, to] of this.arcs) this.put(GPU_RING, x, y, r, half, colour, colour, from, to);
    this.lines.forEach((p, i) => {
      if (p.first || !i) return;
      const q = this.lines[i - 1], n = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1, ox = ((q[1] - p[1]) / n) * half, oy = ((p[0] - q[0]) / n) * half;
      this.shape([[q[0] + ox, q[1] + oy], [p[0] + ox, p[1] + oy], [p[0] - ox, p[1] - oy], [q[0] - ox, q[1] - oy]], colour);
    });
  }
  /* A name is kept as one word. A line with figures is cut at its spaces, or every reading
   * of three figures together would be a picture of its own. */
  fillText(text, x, y) {
    text = String(text);
    const words = /\d/.test(text) ? text.split(/( +)/) : [text], wide = words.map((word) => textWidth(this, word));
    let at = x;
    if (this.textAlign !== "left" && this.textAlign !== "start") at -= wide.reduce((a, b) => a + b, 0) / (this.textAlign === "center" ? 2 : 1);
    const colour = this.colour(this.fillStyle), k = this.dpr;
    words.forEach((word, i) => {
      if (word.trim()) {
        const w = this.word(word, wide[i]);
        this.put(GPU_WORD, Math.round(at * k) - w.ox, Math.round(y * k) - this.top - w.oy, w.w, w.h, colour, colour, 0, 0, 0, 0, w.u, w.v);
      }
      at += wide[i];
    });
  }
  word(text, wide) {
    const k = this.dpr, id = `${this.font}|${this.textBaseline}|${k}|${text}`;
    const known = this.kept.get(id);
    if (known) return known;
    const px = Number(/([\d.]+)px/.exec(this.font)?.[1] || 10) * k;
    const ox = Math.ceil(2 * k), h = Math.ceil(px * 2), oy = Math.round(px * ({ middle: 1, top: 0.4 }[this.textBaseline] ?? 1.4));
    const spot = this.keep(id, Math.ceil(wide * k) + 2 * ox, h, (pen) => {
      pen.setTransform(k, 0, 0, k, ox, oy);
      pen.font = this.font;
      pen.textBaseline = this.textBaseline;
      pen.fillStyle = "#fff";
      pen.fillText(text, 0, 0);
    });
    return Object.assign(spot, { ox, oy });
  }
  /* Room on the card, filled by `draw` in pixels of the screen. */
  keep(id, w, h, draw) {
    if (w > GPU_ATLAS.w || h > GPU_ATLAS.h) throw new Error("the picture is too large");
    const s = this.shelf;
    if (s.x + w > GPU_ATLAS.w) { s.x = 0; s.y += s.h; s.h = 0; }
    if (s.y + h > GPU_ATLAS.h) {   // full: what waits still needs the old ones
      this.send();
      this.forget();
      return this.keep(id, w, h, draw);
    }
    const page = new OffscreenCanvas(w, h);
    draw(page.getContext("2d"));
    this.gl.texSubImage2D(this.gl.TEXTURE_2D, 0, s.x, s.y, this.gl.RGBA, this.gl.UNSIGNED_BYTE, page);
    const spot = { u: s.x, v: s.y, w, h };
    s.x += w;
    s.h = Math.max(s.h, h);
    this.kept.set(id, spot);
    return spot;
  }
  /* See drawPicture. All in pixels of the screen. */
  picture(id, x, y, w, h, draw, part) {
    const spot = this.kept.get(id) || this.keep(id, w, h, draw), white = this.pack([255, 255, 255, 255]);
    this.put(GPU_PICTURE, x + part.x, y + part.y - this.top, part.w, part.h, white, white, 0, 0, 0, 0, spot.u + part.x, spot.v + part.y);
  }
}
/* The painter, or null where the page is drawn without a card or the card does not do it:
 * the faces are then drawn on the 2D canvas as it is. */
let gpuPainter;
function gpuPaint() {
  if (gpuPainter === undefined) {
    gpuPainter = null;
    try {
      if (typeof OffscreenCanvas !== "undefined" && drawnBy() && !drawnBySoftware()) {
        gpuPainter = new GPUPainter();
        gpuPainter.screen.addEventListener("webglcontextlost", () => { gpuPainter = null; setTimeout(() => { gpuPainter = undefined; }, 5000); });
      }
    } catch (error) { gpuGiveUp(error); }
  }
  return gpuPainter;
}
function gpuGiveUp(error) {
  gpuPainter = null;
  reportError("graphics card", error.message, "", 0, 0, error.stack);
}
coloured.push(() => gpuPainter?.forget());
