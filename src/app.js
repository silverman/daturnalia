import { Viewport } from "./viewport.js";
import { align, planeIntersection } from "./alignment.js";
import { identity } from "./math.js";

const get = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  "viewport", "gizmo", "stage", "stage-message", "drop-indicator", "open", "file", "demo", "export",
  "filename", "mesh-info", "view", "zoom-fit", "grid", "wire", "patch-count", "patch-instruction",
  "close-patch", "undo-point", "clear-patch", "robust", "tolerance-field", "tolerance", "fit-plane",
  "plane-count", "planes-empty", "planes", "feature", "plane-a", "plane-a-label", "second-plane",
  "plane-b", "place", "place-label", "lock", "apply", "undo-pose", "residual", "lock-panel", "locks",
].map((id) => [id, get(id)]));
const axes = [...document.querySelectorAll('input[name="axis"]')];
const axisName = ["X", "Y", "Z"];
const count = new Intl.NumberFormat();
const digits = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });
const degrees = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
const emptyPatch = () => ({ marks: [], paths: [], closed: false, region: null });

const state = {
  patch: emptyPatch(), planes: [], locks: [], history: [], busy: false, hovered: null,
  primary: null, secondary: null, nextPlane: 1, mode: "plane", place: { plane: true, line: false },
};

function showStage(message, kind = "") {
  ui["stage-message"].textContent = message;
  ui["stage-message"].dataset.kind = kind;
  ui["stage-message"].hidden = !message;
}

function showResult(message, kind = "") {
  ui.residual.textContent = message;
  ui.residual.dataset.kind = kind;
  ui.residual.hidden = !message;
}

const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
let requestId = 0;
let workerError = null;
const requests = new Map();

worker.addEventListener("message", ({ data: { id, result, error } }) => {
  const request = requests.get(id);
  if (!request) return;
  requests.delete(id);
  if (error) request.reject(new Error(error));
  else request.resolve(result);
});

worker.addEventListener("error", () => {
  workerError = new Error("The mesh worker stopped. Reload this page to continue.");
  for (const request of requests.values()) request.reject(workerError);
  requests.clear();
  showStage(workerError.message, "error");
  renderControls();
});

function request(task, payload = {}, transfer = []) {
  if (workerError) return Promise.reject(workerError);
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    worker.postMessage({ id, task, payload }, transfer);
    requests.set(id, { resolve, reject });
  });
}

async function run(action, message) {
  if (state.busy || workerError) return;
  state.busy = true;
  state.hovered = null;
  if (message) showStage(message);
  renderPatch();
  renderControls();
  renderLists();
  try {
    await action();
  } catch (error) {
    showStage(error.message, "error");
  } finally {
    state.busy = false;
    render();
  }
}

let viewport;
try {
  viewport = new Viewport(ui.viewport, ui.gizmo, {
    pick: pickPoint, hover: hoverPoint, command: patchShortcut,
    onView: (name) => { ui.view.value = name; },
  });
} catch (error) {
  showStage(error.message, "error");
}

function reference() {
  const first = state.planes.find(({ id }) => id === state.primary);
  if (state.mode === "plane") return first;
  const second = state.planes.find(({ id }) => id === state.secondary);
  if (!first || !second) return null;
  return {
    ...planeIntersection(first, second),
    label: first.label + " ∩ " + second.label,
    ids: [first.id, second.id],
  };
}

function renderPatch() {
  if (!viewport || !state.mesh) return;
  const { patch, planes } = state;
  let line;
  if (state.mode === "line") {
    try { line = reference(); } catch { /* The alignment button reports parallel planes. */ }
  }
  ui.viewport.dataset.mode = patch.closed ? "seed" : "boundary";
  viewport.setOverlays({
    region: patch.region?.triangles, path: patch.paths.at(-1), marks: patch.marks,
    hovered: patch.closed ? null : state.hovered, planes,
    active: planes.findIndex(({ id }) => id === state.primary), line,
  });
}

function option(label, value) {
  return new Option(label, value);
}

function updatePlaneOptions() {
  const { planes } = state;
  if (!planes.some(({ id }) => id === state.primary)) state.primary = planes.at(-1)?.id ?? null;
  const others = planes.filter(({ id }) => id !== state.primary);
  if (!others.some(({ id }) => id === state.secondary)) state.secondary = others.at(-1)?.id ?? null;
  if (!others.length) state.mode = "plane";
  ui["plane-a"].replaceChildren(...(planes.length
    ? planes.map(({ label, id }) => option(label, id))
    : [option("Fit a plane first", "")]));
  ui["plane-b"].replaceChildren(...others.map(({ label, id }) => option(label, id)));
  ui["plane-a"].value = state.primary ?? "";
  ui["plane-b"].value = state.secondary ?? "";
  ui.feature.value = state.mode;
  ui.feature.options[1].disabled = !others.length;
}

function renderControls() {
  const { mesh, patch, planes, locks, busy, mode } = state;
  const ready = Boolean(mesh && !busy && !workerError);
  const hasPlanes = ready && planes.length > 0;
  const line = mode === "line";
  ui.open.disabled = ui.demo.disabled = !viewport || busy || Boolean(workerError);
  ui.export.disabled = !ready;
  ui["close-patch"].disabled = !ready || patch.closed || patch.marks.length < 3;
  ui["undo-point"].disabled = ui["clear-patch"].disabled = !ready || !patch.marks.length;
  ui["undo-point"].textContent = patch.closed ? "Reopen" : "Undo point";
  ui.robust.disabled = ui.tolerance.disabled = !ready;
  ui["tolerance-field"].hidden = !ui.robust.checked;
  ui["fit-plane"].disabled = !ready || !patch.region;
  ui.feature.disabled = ui["plane-a"].disabled = ui.place.disabled = ui.lock.disabled = !hasPlanes;
  ui["second-plane"].hidden = !line;
  ui["plane-a-label"].textContent = line ? "First plane" : "Plane";
  ui["plane-b"].disabled = !hasPlanes || !line;
  ui["place-label"].textContent = line ? "Place line through origin" : "Place plane at axis origin";
  ui.place.checked = state.place[mode];
  ui.apply.disabled = !hasPlanes;
  ui["undo-pose"].disabled = !ready || !state.history.length;
  for (const input of axes) input.disabled = !hasPlanes;

  ui["patch-count"].textContent = patch.region ? count.format(patch.region.vertexCount) + " vertices"
    : patch.marks.length + (patch.marks.length === 1 ? " point" : " points");
  ui["patch-instruction"].textContent = patch.region ? "Fit the highlighted patch, or click the other side to change it."
    : patch.closed ? "Click inside the loop to select the patch."
    : "Click vertices around a flat area. Each segment follows the mesh surface.";
  ui["plane-count"].textContent = planes.length + (planes.length === 1 ? " plane" : " planes");
  ui["planes-empty"].hidden = Boolean(planes.length);
  ui["lock-panel"].hidden = !locks.length;
}

function button(label, action) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.addEventListener("click", action);
  return element;
}

function renderLists() {
  const { planes, locks } = state;
  ui.planes.replaceChildren(...planes.map((plane, i) => {
    const item = document.createElement("li");
    const pick = button(plane.label, () => {
      state.primary = plane.id;
      showResult("");
      render();
    });
    pick.setAttribute("aria-pressed", String(plane.id === state.primary));
    pick.disabled = state.busy;
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.setProperty("--swatch", "var(--plane-" + i % 6 + ")");
    const error = document.createElement("small");
    error.textContent = "RMS " + digits.format(plane.rms);
    pick.title = count.format(plane.inliers) + " of " + count.format(plane.vertices)
      + " vertices used. RMS " + digits.format(plane.rms) + ", max " + digits.format(plane.max) + " STL units.";
    pick.prepend(swatch);
    pick.append(error);
    const remove = button("×", () => {
      state.planes = planes.filter(({ id }) => id !== plane.id);
      showResult("");
      render();
    });
    const locked = locks.some(({ ids }) => ids.includes(plane.id));
    remove.className = "quiet small remove-plane";
    remove.setAttribute("aria-label", "Remove " + plane.label);
    remove.title = locked ? "Unlock alignments using this plane first" : "Remove " + plane.label;
    remove.disabled = locked || state.busy;
    item.append(pick, remove);
    return item;
  }));
  ui.locks.replaceChildren(...locks.map((lock) => {
    const item = document.createElement("li");
    const description = document.createElement("span");
    description.textContent = lock.label + " → " + axisName[lock.axis];
    const coordinates = document.createElement("small");
    coordinates.textContent = lock.coordinates.length
      ? "Direction and " + lock.coordinates.map(({ index }) => axisName[index]).join(", ") + " position"
      : "Direction";
    description.append(coordinates);
    const unlock = button("Unlock", () => {
      saveHistory();
      state.locks = state.locks.filter((entry) => entry !== lock);
      showResult("");
      render();
    });
    unlock.className = "quiet small";
    unlock.disabled = state.busy;
    unlock.setAttribute("aria-label", "Unlock " + lock.label + " on " + axisName[lock.axis]);
    item.append(description, unlock);
    return item;
  }));
}

function render() {
  updatePlaneOptions();
  renderControls();
  renderLists();
  renderPatch();
}

function load(file) {
  if (!viewport) return;
  run(async () => {
    const buffer = file ? await file.arrayBuffer() : null;
    const mesh = await request("load", { buffer }, buffer ? [buffer] : []);
    const pose = { q: identity(), t: mesh.center };
    Object.assign(state, {
      mesh, pose, patch: emptyPatch(), planes: [], locks: [], history: [],
      mode: "plane", nextPlane: 1, primary: null, secondary: null,
    });
    ui.filename.textContent = file?.name ?? "Demo scan.stl";
    ui.filename.title = ui.filename.textContent;
    ui["mesh-info"].textContent = count.format(mesh.faces.length / 3) + " triangles · "
      + count.format(mesh.positions.length / 3) + " vertices";
    ui.tolerance.value = Number((mesh.size * 0.002).toPrecision(3));
    viewport.setMesh(mesh, pose);
    showResult("");
    showStage("Click vertices around a flat area to begin.");
  }, file ? "Reading " + file.name + "…" : "Preparing demo scan…");
}

function pickPoint(event) {
  if (!state.mesh) return;
  run(async () => {
    const { patch } = state;
    const hit = await request("pick", viewport.ray(event));
    if (!hit) return;
    if (patch.closed) {
      patch.region = await request("region", { path: patch.paths.at(-1), face: hit.face });
      showStage("Patch selected. Ready to fit a plane.");
      return;
    }
    if (patch.marks.length >= 3 && hit.vertex === patch.marks[0]) {
      await closeLoop();
      return;
    }
    const path = patch.paths.length
      ? await request("path", { path: patch.paths.at(-1), index: hit.vertex })
      : [hit.vertex];
    patch.paths.push(path);
    patch.marks.push(hit.vertex);
    showStage(patch.marks.length < 3 ? "Add more boundary points."
      : "Add another point, or close the loop.");
  });
}

let hovering = false;
let hoverRevision = 0;
async function hoverPoint(event) {
  if (!event) {
    hoverRevision++;
    state.hovered = null;
    renderPatch();
    return;
  }
  if (!state.mesh || hovering || state.busy || state.patch.closed || workerError || event.buttons) return;
  const revision = hoverRevision;
  hovering = true;
  try {
    const hit = await request("pick", viewport.ray(event));
    if (revision !== hoverRevision || state.busy) return;
    state.hovered = hit?.vertex ?? null;
    renderPatch();
  } catch (error) {
    showStage(error.message, "error");
  } finally {
    hovering = false;
  }
}

async function closeLoop() {
  const { patch } = state;
  if (patch.closed || patch.marks.length < 3) return;
  const path = await request("path", { path: patch.paths.at(-1), index: patch.marks[0] });
  patch.paths.push(path);
  patch.closed = true;
  showStage("Click inside the loop to select the patch.");
}

function undoPoint() {
  const { patch } = state;
  if (state.busy || !patch.paths.length) return;
  patch.paths.pop();
  if (!patch.closed) patch.marks.pop();
  patch.closed = false;
  patch.region = null;
  showStage("Click vertices to edit the boundary.");
  render();
}

function clearPatch() {
  if (state.busy) return;
  state.patch = emptyPatch();
  state.hovered = null;
  showStage("Click vertices around a flat area to begin.");
  render();
}

function patchShortcut(event) {
  if (!state.mesh || state.busy || event.ctrlKey || event.shiftKey) return false;
  if (event.key === "Enter") run(closeLoop);
  else if (event.key === "Backspace") undoPoint();
  else if (event.key === "Escape") clearPatch();
  else return false;
  return true;
}

function fitPatch() {
  run(async () => {
    const plane = await request("fit", { tolerance: ui.robust.checked ? ui.tolerance.valueAsNumber : null });
    const id = state.nextPlane++;
    const label = "Plane " + id;
    state.planes.push({ ...plane, id, label, ids: [id] });
    state.primary = id;
    state.patch = emptyPatch();
    showResult("");
    showStage(label + " fitted. Select another patch or align the plane.", "success");
  }, "Fitting plane…");
}

function saveHistory() {
  state.history.push({ pose: state.pose, locks: state.locks });
}

function applyAlignment() {
  try {
    const feature = reference();
    if (!feature) return;
    const axis = Number(axes.find((input) => input.checked).value);
    const result = align(state.pose, state.locks, feature, axis, ui.place.checked);
    saveHistory();
    state.pose = result.pose;
    if (ui.lock.checked) {
      const ids = feature.ids;
      const sameFeature = (entry) => entry.ids.length === ids.length && ids.every((id) => entry.ids.includes(id));
      const existing = state.locks.find((entry) => entry.axis === axis && sameFeature(entry));
      const updated = {
        label: feature.label, ids, axis, direction: result.direction,
        coordinates: [...(existing?.coordinates ?? []), ...result.coordinates],
      };
      state.locks = [...state.locks.filter((entry) => entry !== existing), updated];
    }
    viewport.setPose(state.pose);
    const angle = degrees.format(result.angle) + "° from " + axisName[axis];
    const anchor = ui.place.checked ? " · Origin offset " + digits.format(result.offset) + " STL units" : "";
    const blocked = result.blockedCoordinates.length && result.offset > state.mesh.size * 1e-9
      ? " Existing locks limit placement." : "";
    showResult(angle + anchor + "." + blocked, result.angle > 0.001 ? "approximate" : "");
    render();
  } catch (error) {
    showResult(error.message, "error");
  }
}

function undoAlignment() {
  const previous = state.history.pop();
  if (!previous) return;
  state.pose = previous.pose;
  state.locks = previous.locks.filter(({ ids }) => ids.every((id) => state.planes.some((plane) => plane.id === id)));
  viewport.setPose(state.pose);
  showResult("");
  render();
}

function saveSTL() {
  run(async () => {
    const buffer = await request("export", { pose: state.pose });
    const url = URL.createObjectURL(new Blob([buffer], { type: "model/stl" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = ui.filename.textContent.replace(/\.stl$/i, "") + "-aligned.stl";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    showStage("Aligned STL exported.", "success");
  }, "Writing aligned STL…");
}

ui.open.addEventListener("click", () => ui.file.click());
ui.file.addEventListener("change", () => {
  if (ui.file.files[0]) load(ui.file.files[0]);
  ui.file.value = "";
});
ui.demo.addEventListener("click", () => load());
ui.export.addEventListener("click", saveSTL);
ui.view.addEventListener("change", () => viewport?.view(ui.view.value));
ui.gizmo.addEventListener("click", ({ target }) => {
  if (target.dataset.view) viewport?.view(target.dataset.view);
});
ui["zoom-fit"].addEventListener("click", () => viewport?.fit());
for (const name of ["grid", "wire"]) {
  ui[name].addEventListener("click", () => {
    if (!viewport) return;
    viewport[name] = !viewport[name];
    ui[name].setAttribute("aria-pressed", String(viewport[name]));
    viewport.invalidate();
  });
}
ui["close-patch"].addEventListener("click", () => run(closeLoop));
ui["undo-point"].addEventListener("click", undoPoint);
ui["clear-patch"].addEventListener("click", clearPatch);
ui.robust.addEventListener("change", renderControls);
ui["fit-plane"].addEventListener("click", fitPatch);
for (const [field, key] of [["feature", "mode"], ["plane-a", "primary"], ["plane-b", "secondary"]]) {
  ui[field].addEventListener("change", () => {
    state[key] = field === "feature" ? ui[field].value : Number(ui[field].value);
    showResult("");
    render();
  });
}
for (const input of axes) input.addEventListener("change", () => showResult(""));
ui.place.addEventListener("change", () => {
  state.place[state.mode] = ui.place.checked;
  showResult("");
});
ui.apply.addEventListener("click", applyAlignment);
ui["undo-pose"].addEventListener("click", undoAlignment);

window.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  ui["drop-indicator"].hidden = false;
});
window.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) ui["drop-indicator"].hidden = true;
});
window.addEventListener("drop", (event) => {
  event.preventDefault();
  ui["drop-indicator"].hidden = true;
  const file = event.dataTransfer.files[0];
  if (file) load(file);
});

render();
load();
