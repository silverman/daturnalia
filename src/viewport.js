import { add, sub, dot, cross, mul, unit, clamp, rotate, rotationAxis, conjugate, axis } from "./math.js";

const vertexShader = `#version 300 es
in vec3 position;
uniform vec3 right, up, back, offset;
uniform vec2 scale;
uniform float pointSize, bias;
out vec3 view;
void main() {
  view = vec3(dot(right, position), dot(up, position), dot(back, position)) + offset;
  gl_Position = vec4(view.xy * scale, -view.z / 8.0 + bias, 1.0);
  gl_PointSize = pointSize;
}`;

const fragmentShader = `#version 300 es
precision highp float;
in vec3 view;
uniform vec4 color;
uniform int mode;
out vec4 pixel;
void main() {
  if (mode == 2 && distance(gl_PointCoord, vec2(0.5)) > 0.5) discard;
  float light = 1.0;
  if (mode == 1) {
    vec3 normal = normalize(cross(dFdx(view), dFdy(view)));
    light = 0.50 + 0.53 * max(0.0, dot(normal, normalize(vec3(-0.28, 0.62, 0.71))));
  }
  pixel = vec4(color.rgb * light, color.a);
}`;

function createProgram(gl) {
  const program = gl.createProgram();
  for (const [kind, code] of [[gl.VERTEX_SHADER, vertexShader], [gl.FRAGMENT_SHADER, fragmentShader]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  return program;
}

const views = {
  tri: [1.25, -1.75, 1.35], iso: [1, -1, 1], top: [0, 0, 1], bottom: [0, 0, -1],
  front: [0, -1, 0], back: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0],
};
const shortcutViews = ["front", "back", "left", "right", "top", "bottom", "iso"];
const axisColors = ["red", "green", "blue"];

export class Viewport {
  constructor(canvas, gizmo, { pick, hover, command, changedView }) {
    this.canvas = canvas;
    this.gizmo = gizmo;
    this.onView = onView;
    this.changedView = changedView;
    this.gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
    if (!this.gl) throw new Error("A browser with WebGL 2 is needed for the 3D viewport.");
    const gl = this.gl;
    this.program = createProgram(gl);
    this.uniform = Object.fromEntries(["right", "up", "back", "offset", "scale", "pointSize", "bias", "color", "mode"]
      .map((key) => [key, gl.getUniformLocation(this.program, key)]));
    this.position = gl.getAttribLocation(this.program, "position");
    this.staticBuffers = {};
    for (const name of ["mesh", "faces", "edges", "region", "lines"]) this.staticBuffers[name] = gl.createBuffer();
    this.grid = true;
    this.wire = false;
    this.target = [0, 0, 0];
    this.span = 1.24;
    this.overlays = {};
    this.readTheme();
    this.view("tri");
    new ResizeObserver(() => this.invalidate()).observe(canvas);
    for (const event of ["argento:themechange", "argento:palettechange"]) {
      document.addEventListener(event, () => { this.readTheme(); this.invalidate(); });
    }

    let dragging = null;
    let middleClick = -Infinity;
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    canvas.addEventListener("pointerdown", (event) => {
      if (![0, 1, 2].includes(event.button)) return;
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(event.pointerId);
      dragging = { id: event.pointerId, x: event.clientX, y: event.clientY, travel: 0,
        button: event.button, pan: event.button === 1 || (event.button === 2 && event.ctrlKey) };
      event.preventDefault();
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!dragging || dragging.id !== event.pointerId) {
        hover(event);
        return;
      }
      const x = event.clientX - dragging.x, y = event.clientY - dragging.y;
      Object.assign(dragging, { x: event.clientX, y: event.clientY, travel: dragging.travel + Math.hypot(x, y) });
      if (dragging.pan) this.pan(x, y);
      else if (dragging.button === 2) this.orbit(x * 0.008, y * 0.008);
    });
    canvas.addEventListener("pointerup", (event) => {
      if (dragging?.id !== event.pointerId) return;
      if (dragging.travel <= 5) {
        if (dragging.button === 0) pick(event);
        if (dragging.button === 1) {
          if (event.timeStamp - middleClick < 320) this.fit();
          middleClick = event.timeStamp;
        }
      }
      dragging = null;
    });
    canvas.addEventListener("pointercancel", () => { dragging = null; });
    canvas.addEventListener("pointerleave", () => hover(null));
    canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 120 : 1);
      this.zoom(Math.exp(clamp(delta, -250, 250) * 0.0018), event);
    }, { passive: false });
    document.addEventListener("keydown", (event) => {
      if (event.metaKey || event.altKey || event.defaultPrevented ||
          event.target.closest("input, select, button, textarea, summary, [contenteditable]")) return;
      const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const savedView = shortcutViews[Number(event.code.replace(/^Digit/, "")) - 1];
      if (savedView && event.shiftKey && !event.ctrlKey) {
        this.view(savedView);
      } else if (directions[event.key]) {
        const [x, y] = directions[event.key];
        if (event.ctrlKey && event.shiftKey) this.pan(x * 28, y * 28);
        else {
          const step = (event.ctrlKey ? 5 : event.shiftKey ? 90 : 15) * Math.PI / 180;
          this.orbit(x * step, y * step);
        }
      } else if (event.key.toLowerCase() === "z" && !event.ctrlKey) this.zoom(event.shiftKey ? 0.8 : 1.25);
      else if (event.key.toLowerCase() === "f" && !event.ctrlKey) this.fit();
      else if (!command(event)) return;
      event.preventDefault();
    });
  }

  readTheme() {
    const css = getComputedStyle(document.documentElement);
    const converter = document.createElement("canvas").getContext("2d");
    const token = (key) => {
      converter.fillStyle = css.getPropertyValue("--argento-" + key).trim();
      const color = converter.fillStyle;
      return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
    };
    const mix = (a, b, amount) => add(mul(a, 1 - amount), mul(b, amount));
    const background = token("surface-sunk");
    const dark = background[0] + background[1] + background[2] < 1.4;
    this.colors = {
      background, grid: token("text-subtle"), mesh: dark ? [0.69, 0.78, 0.72] : [0.42, 0.54, 0.49],
      edge: dark ? [0.094, 0.13, 0.11] : [0.15, 0.23, 0.18], selection: token("yellow"),
      accent: token("aqua"), axes: axisColors.map(token),
      planes: ["aqua", "orange", "blue", "purple", "green", "yellow"].map((hue) => mix(token(hue), token("text"), 0.13)),
    };
  }

  setMesh(mesh, pose) {
    this.mesh = mesh;
    this.pose = pose;
    const gl = this.gl;
    this.upload("mesh", gl.ARRAY_BUFFER, mesh.positions.map((value) => value / mesh.size));
    this.upload("faces", gl.ELEMENT_ARRAY_BUFFER, mesh.faces);
    this.upload("edges", gl.ELEMENT_ARRAY_BUFFER, mesh.edges);
    this.fit();
  }

  upload(name, kind, data) {
    const gl = this.gl;
    gl.bindBuffer(kind, this.staticBuffers[name]);
    gl.bufferData(kind, data, name === "lines" ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
  }

  setPose(pose) {
    this.target = add(this.target, sub(pose.t, this.pose.t));
    this.pose = pose;
    this.invalidate();
  }

  setOverlays(overlays) {
    if (overlays.region !== this.overlays.region && overlays.region) {
      this.upload("region", this.gl.ELEMENT_ARRAY_BUFFER, overlays.region);
    }
    this.overlays = overlays;
    this.invalidate();
  }

  view(name) {
    this.back = unit(views[name]);
    const up = name === "top" ? [0, 1, 0] : name === "bottom" ? [0, -1, 0] : [0, 0, 1];
    this.right = unit(cross(up, this.back));
    this.up = cross(this.back, this.right);
    this.onView(name);
    this.invalidate();
  }

  fit() {
    if (!this.mesh) return;
    this.target = this.pose.t;
    this.span = 1.18;
    this.invalidate();
  }

  orbit(x, y) {
    const yaw = rotationAxis(this.up, -x);
    const pitch = rotationAxis(rotate(this.right, yaw), -y);
    this.back = unit(rotate(rotate(this.back, yaw), pitch));
    this.right = unit(rotate(this.right, yaw));
    this.up = unit(cross(this.back, this.right));
    this.changedView();
    this.invalidate();
  }

  unitsPerPixel() {
    return this.span * (this.mesh?.size ?? 1) / Math.max(1, Math.min(this.canvas.clientWidth, this.canvas.clientHeight));
  }

  pan(x, y) {
    const size = this.unitsPerPixel();
    this.target = add(this.target, add(mul(this.right, -x * size), mul(this.up, y * size)));
    this.invalidate();
  }

  zoom(factor, event) {
    const before = this.unitsPerPixel();
    this.span = clamp(this.span * factor, 0.0001, 100);
    if (event) {
      const box = this.canvas.getBoundingClientRect();
      const x = event.clientX - box.left - box.width / 2;
      const y = box.height / 2 - (event.clientY - box.top);
      this.target = add(this.target, mul(add(mul(this.right, x), mul(this.up, y)), before - this.unitsPerPixel()));
    }
    this.invalidate();
  }

  ray(event) {
    const rect = this.canvas.getBoundingClientRect();
    const size = this.unitsPerPixel();
    const x = (event.clientX - rect.left - rect.width / 2) * size;
    const y = (rect.height / 2 - (event.clientY - rect.top)) * size;
    const fromCenter = add(sub(this.target, this.pose.t), add(mul(this.right, x), mul(this.up, y)));
    const q = conjugate(this.pose.q);
    return { origin: rotate(add(fromCenter, mul(this.back, 8 * this.mesh.size)), q),
      direction: rotate(mul(this.back, -1), q) };
  }

  invalidate() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); });
  }

  drawGizmo() {
    const context = this.gizmo.querySelector("canvas").getContext("2d");
    const ratio = this.gizmo.querySelector("canvas").width / 92;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, 92, 92);
    const projected = [0, 1, 2].map((i) => ({
      i, x: this.right[i] * 29, y: -this.up[i] * 29, z: this.back[i],
    }));
    for (const { i, x, y, z } of projected.sort((a, b) => a.z - b.z)) {
      const button = this.gizmo.querySelectorAll("button")[i];
      button.style.setProperty("--x", (46 + x) + "px");
      button.style.setProperty("--y", (46 + y) + "px");
      button.style.zIndex = String(Math.round(5 + z * 3));
      context.strokeStyle = "rgb(" + this.colors.axes[i].map((v) => Math.round(v * 255)).join(" ") + ")";
      context.lineWidth = 1.6;
      context.beginPath();
      context.moveTo(46, 46);
      context.lineTo(46 + x, 46 + y);
      context.stroke();
    }
  }

  modelTransform(isLocal) {
    const { gl, uniform: u } = this;
    const inverse = isLocal ? conjugate(this.pose.q) : [0, 0, 0, 1];
    const position = isLocal ? this.pose.t : [0, 0, 0];
    const offset = mul(sub(position, this.target), 1 / this.mesh.size);
    gl.uniform3fv(u.right, rotate(this.right, inverse));
    gl.uniform3fv(u.up, rotate(this.up, inverse));
    gl.uniform3fv(u.back, rotate(this.back, inverse));
    gl.uniform3fv(u.offset, [dot(offset, this.right), dot(offset, this.up), dot(offset, this.back)]);
  }

  style(color, opacity, mode = 0, bias = 0, pointSize = 1) {
    const { gl, uniform: u } = this;
    gl.uniform4fv(u.color, [...color, opacity]);
    gl.uniform1i(u.mode, mode);
    gl.uniform1f(u.bias, bias);
    gl.uniform1f(u.pointSize, pointSize * this.pixelRatio);
  }

  vertexBuffer(name) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.staticBuffers[name]);
    gl.vertexAttribPointer(this.position, 3, gl.FLOAT, false, 0, 0);
  }

  primitives(points, glMode) {
    const gl = this.gl;
    if (!points.length) return;
    this.upload("lines", gl.ARRAY_BUFFER, Float32Array.from(points.flat(), (x) => x / this.mesh.size));
    this.vertexBuffer("lines");
    gl.drawArrays(glMode, 0, points.length);
  }

  drawGrid() {
    const { gl, colors } = this;
    const magnitude = 10 ** Math.floor(Math.log10(this.mesh.size * this.span / 9));
    const value = this.mesh.size * this.span / (9 * magnitude);
    const step = (value < 2 ? 1 : value < 5 ? 2 : 5) * magnitude;
    const wide = 13 * step * Math.max(1, this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight));
    const points = [], majors = [];
    const center = this.target.map((x) => Math.round(x / step) * step);
    for (const i of [0, 1]) {
      const d = 1 - i;
      for (let n = -Math.ceil(wide / step); n <= wide / step; n++) {
        const level = center[i] + n * step;
        if (level === 0) continue;
        const a = [0, 0, 0], b = [0, 0, 0];
        a[i] = b[i] = level;
        a[d] = center[d] - wide;
        b[d] = center[d] + wide;
        const lines = Math.round(level / step) % 5 === 0 ? majors : points;
        lines.push(a, b);
      }
    }
    gl.disable(gl.DEPTH_TEST);
    this.modelTransform(false);
    this.style(colors.grid, 0.17);
    this.primitives(points, gl.LINES);
    this.style(colors.grid, 0.32);
    this.primitives(majors, gl.LINES);
    for (let d = 0; d < 2; d++) {
      this.style(colors.axes[d], 0.55);
      this.primitives([mul(axis(d), center[d] - wide), mul(axis(d), center[d] + wide)], gl.LINES);
    }
    gl.enable(gl.DEPTH_TEST);
  }

  draw() {
    const { gl, canvas, uniform: u, colors } = this;
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(canvas.clientWidth * this.pixelRatio));
    const height = Math.max(1, Math.round(canvas.clientHeight * this.pixelRatio));
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    gl.viewport(0, 0, width, height);
    gl.clearColor(...colors.background, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.drawGizmo();
    if (!this.mesh) return;
    gl.useProgram(this.program);
    gl.enableVertexAttribArray(this.position);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const zoom = 2 * Math.min(width, height) / this.span;
    gl.uniform2f(u.scale, zoom / width, zoom / height);
    if (this.grid) this.drawGrid();
    this.modelTransform(true);
    this.vertexBuffer("mesh");
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.staticBuffers.faces);
    this.style(colors.mesh, 1, 1);
    gl.drawElements(gl.TRIANGLES, this.mesh.faces.length, gl.UNSIGNED_INT, 0);

    if (this.wire) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.staticBuffers.edges);
      this.style(colors.edge, 0.38, 0, -0.00008);
      gl.drawElements(gl.LINES, this.mesh.edges.length, gl.UNSIGNED_INT, 0);
    }
    const { region, path = [], marks = [], hovered, planes = [], active, line } = this.overlays;
    if (region) {
      this.style(colors.selection, 0.38, 0, -0.0001);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.staticBuffers.region);
      gl.drawElements(gl.TRIANGLES, region.length, gl.UNSIGNED_INT, 0);
    }
    const point = (index) => Array.from(this.mesh.positions.subarray(index * 3, index * 3 + 3));
    gl.depthMask(false);
    for (const [i, plane] of planes.entries()) {
      const tint = colors.planes[i % colors.planes.length];
      const normal = plane.direction;
      const tangent = unit(cross(normal, Math.abs(normal[2]) < 0.8 ? axis(2) : axis(1)));
      const radius = Math.max(plane.radius * 0.86, this.mesh.size * 0.018);
      const a = mul(tangent, radius), b = mul(cross(normal, tangent), radius);
      const corners = [add(a, b), sub(a, b), mul(add(a, b), -1), sub(b, a)].map((p) => add(plane.point, p));
      this.style(tint, active === i ? 0.28 : 0.13, 0, -0.00013);
      this.primitives([corners[0], corners[1], corners[2], corners[0], corners[2], corners[3]], gl.TRIANGLES);
      this.style(tint, active === i ? 0.95 : 0.55, 0, -0.00015);
      this.primitives(corners, gl.LINE_LOOP);
      const stem = mul(normal, Math.min(this.mesh.size * 0.18, radius * 0.8));
      const end = add(plane.point, stem);
      const barb = sub(end, mul(stem, 0.24));
      const wing = mul(tangent, Math.hypot(...stem) * 0.095);
      this.primitives([plane.point, end, end, add(barb, wing), end, sub(barb, wing)], gl.LINES);
    }
    if (line) {
      const length = this.mesh.size * 0.44;
      this.style(colors.accent, 1, 0, -0.0002);
      this.primitives([add(line.point, mul(line.direction, -length)), add(line.point, mul(line.direction, length))], gl.LINES);
    }
    this.style(colors.selection, 1, 0, -0.00026);
    this.primitives(path.map(point), gl.LINE_STRIP);
    this.style(colors.selection, 1, 2, -0.00028, 8);
    this.primitives(marks.map(point), gl.POINTS);
    if (hovered != null) {
      this.style(colors.selection, 0.9, 2, -0.0003, 12);
      this.primitives([point(hovered)], gl.POINTS);
    }
    gl.depthMask(true);
  }
}
