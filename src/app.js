import { Viewport } from "./viewport.js";
import { align, axisResidual, centerOnAxes, flipAlignment, meanLine, meanPlane, planeIntersection, referenceParameters } from "./alignment.js";
import { identity } from "./math.js";
import { readSession, stlFingerprint, writeSession } from "./sessions.js";
import workerSource from "./worker.js?source";

const get = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  "viewport", "gizmo", "stage", "stage-message", "drop-indicator", "open", "file", "demo", "export",
  "session-prompt", "session-description", "restore-session",
  "simplify", "simplify-prompt", "simplify-counts", "simplify-subsets", "triangle-target", "restore-mesh",
  "filename", "full-filename", "file-tooltip", "mesh-info", "view", "zoom-fit", "grid", "wire", "normals",
  "subset-count", "subset-instruction",
  "close-subset", "undo-point", "clear-subset", "add-subset", "subsets", "robust",
  "outlier-field", "outlier-percent", "fit-plane", "fit-line", "fit-frustum", "cylinder",
  "reference-count", "references-empty", "references", "feature", "reference-a", "reference-a-label", "second-plane",
  "fit-actions", "cylinder-option", "measure-plane-spacing", "plane-group-hint", "plane-group-options",
  "plane-group-counts", "fit-parallel-planes", "measurements-panel", "measurements",
  "mean-plane", "mean-line", "mean-reference-actions", "mean-reference-options", "mean-reference-legend",
  "mean-reference-choices", "create-mean-reference", "cancel-mean-reference",
  "plane-b", "save-intersection", "place", "place-label", "lock", "apply", "undo-pose", "residual", "lock-panel", "locks",
  "center-surface", "center-hint",
].map((id) => [id, get(id)]));
const axes = [...document.querySelectorAll('input[name="axis"]')];
const centerAxes = [...document.querySelectorAll('input[name="center-axis"]')];
const axisName = ["X", "Y", "Z"];
const count = new Intl.NumberFormat();
const digits = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });
const degrees = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
const measurementDigits = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 8 });
const emptySubset = () => ({ marks: [], paths: [], closed: false, selection: null });
const fitTypes = ["plane", "line", "frustum"];
const meanFits = { plane: meanPlane, line: meanLine };
const alignmentType = () => state.mode === "plane" ? "plane" : "line";

function updateAppearanceLabels() {
  for (const control of document.querySelectorAll("[data-ag-theme-toggle], [data-ag-palette-toggle]")) {
    const label = control.getAttribute("aria-label")?.replace(/^Switch /, "switch ");
    if (!label) continue;
    control.setAttribute("aria-label", label);
    control.title = label;
  }
}

const state = {
  subset: emptySubset(), subsets: [], references: [], locks: [], history: [], busy: false, hovered: null,
  primary: null, secondary: null, nextReference: 1, mode: "plane", place: { plane: true, line: false },
  meanSelection: null,
  openReference: null,
  sessionFile: null,
  grouping: false,
  measurements: [],
};

let stageMessageTimer;

function showStage(message, kind = "") {
  clearTimeout(stageMessageTimer);
  ui["stage-message"].textContent = message;
  ui["stage-message"].dataset.kind = kind;
  ui["stage-message"].hidden = !message;
  if (kind === "success") {
    stageMessageTimer = setTimeout(() => showStage(subsetHint()), 4000);
  }
}

function subsetHint(subset = state.subset) {
  const { closed, selection, marks } = subset;
  if (selection) return "";
  if (subset.invalidPatch) return "Reopen the loop and redraw the boundary away from gaps.";
  if (closed) return "Click a side of the loop to select the patch.";
  return marks.length >= 3 ? "Right-click to close the loop." : "";
}

function showResult(message, kind = "") {
  ui.residual.textContent = message;
  ui.residual.dataset.kind = kind;
  ui.residual.hidden = !message;
}

let requestId = 0;
let workerError = null;
const requests = new Map();
const worker = startWorker();

worker?.addEventListener("message", ({ data: { id, result, error } }) => {
  const request = requests.get(id);
  if (!request) return;
  requests.delete(id);
  if (error) request.reject(new Error(error));
  else request.resolve(result);
});

worker?.addEventListener("error", () => {
  workerError = new Error("The mesh worker stopped. Reload this page to continue.");
  for (const request of requests.values()) request.reject(workerError);
  requests.clear();
  showStage(workerError.message, "error");
  renderControls();
});

function startWorker() {
  const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
  try {
    const meshWorker = new Worker(url);
    const release = () => URL.revokeObjectURL(url);
    meshWorker.addEventListener("message", release, { once: true });
    meshWorker.addEventListener("error", release, { once: true });
    return meshWorker;
  } catch {
    URL.revokeObjectURL(url);
    workerError = new Error("The mesh worker could not start in this browser.");
    showStage(workerError.message, "error");
  }
}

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
  hoverPoint(null);
  if (message) showStage(message);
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
    pick: pickPoint, hover: hoverPoint, rightClick: subsetRightClick, command: subsetShortcut,
    onView: (name) => { ui.view.value = name; },
  });
} catch (error) {
  showStage(error.message, "error");
}

function reference() {
  const first = state.references.find(({ id }) => id === state.primary);
  if (state.mode !== "intersection") return first;
  const second = state.references.find(({ id }) => id === state.secondary);
  if (!first || !second) return null;
  return {
    ...planeIntersection(first, second),
    label: first.label + " ∩ " + second.label,
    ids: [first.id, second.id],
  };
}

function currentSelection() {
  const { selection, marks, paths, closed } = state.subset;
  if (selection) return selection;
  if (marks.length < 2) return null;
  const vertices = paths.at(-1);
  return { vertices, vertexCount: vertices.length - Number(closed) };
}

function selectedSubsets(current = currentSelection()) {
  return current ? [...state.subsets, current] : state.subsets;
}

function groupedSubsets(selected = selectedSubsets()) {
  const groups = [[], []];
  selected.forEach((region, i) => {
    const group = (i === state.subsets.length ? state.subset : region).group;
    if (group === "A") groups[0].push(region);
    if (group === "B") groups[1].push(region);
  });
  return groups;
}

function renderSubset() {
  if (!viewport || !state.mesh) return;
  const { subset, subsets, references } = state;
  let intersection;
  if (state.mode === "intersection") {
    try { intersection = reference(); } catch { /* The alignment buttons report parallel planes. */ }
  }
  ui.viewport.dataset.mode = subset.closed ? "side" : "boundary";
  viewport.setOverlays({
    regions: selectedSubsets().flatMap(({ faces }) => faces ? [faces] : []),
    savedPaths: subsets.flatMap(({ vertices }) => vertices ? [vertices] : []),
    path: subset.paths.at(-1), marks: subset.marks,
    hovered: subset.closed ? null : state.hovered,
    references, active: state.mode === "intersection" ? null : state.primary, intersection,
  });
}

function option(label, value) {
  return new Option(label, value);
}

function updateReferenceOptions() {
  const planes = state.references.filter(({ type }) => type === "plane");
  const available = Object.fromEntries(fitTypes.map((type) => [type, state.references.some((entry) => entry.type === type)]));
  available.intersection = planes.length > 1;
  for (const choice of ui.feature.options) choice.disabled = !available[choice.value];
  if (!available[state.mode]) state.mode = fitTypes.find((type) => available[type]) ?? "plane";

  const choices = state.mode === "intersection" ? planes : state.references.filter(({ type }) => type === state.mode);
  if (!choices.some(({ id }) => id === state.primary)) state.primary = choices.at(-1)?.id ?? null;
  const others = planes.filter(({ id }) => id !== state.primary);
  if (!others.some(({ id }) => id === state.secondary)) state.secondary = others.at(-1)?.id ?? null;
  ui["reference-a"].replaceChildren(...(choices.length
    ? choices.map(({ label, id }) => option(label, id))
    : [option("create a reference first", "")]));
  ui["plane-b"].replaceChildren(...others.map(({ label, id }) => option(label, id)));
  ui["reference-a"].value = state.primary ?? "";
  ui["plane-b"].value = state.secondary ?? "";
  ui.feature.value = state.mode;
}

function renderControls() {
  const { mesh, subset, references, locks, busy, mode } = state;
  const current = currentSelection();
  const selected = selectedSubsets(current);
  const ready = Boolean(mesh && !busy && !workerError);
  const hasReference = ready && state.primary !== null;
  const intersection = mode === "intersection";
  const drawing = subset.marks.length > 0;
  const hasSurface = selected.some(({ faces }) => faces);
  const hasSelection = ready && selected.length > 0 && (!drawing || Boolean(current));
  const vertexCount = selected.reduce((sum, region) => sum + region.vertexCount, 0);
  ui.open.disabled = ui.demo.disabled = !viewport || busy || Boolean(workerError);
  ui.export.disabled = !ready;
  ui.simplify.disabled = !ready || mesh.originalTriangles < 2;
  ui["restore-mesh"].hidden = mesh?.triangleTarget == null;
  ui["restore-mesh"].disabled = !ready;
  ui["close-subset"].disabled = !ready || subset.closed || subset.marks.length < 3;
  ui["undo-point"].disabled = ui["clear-subset"].disabled = !ready || !subset.marks.length;
  ui["undo-point"].textContent = subset.closed ? "reopen" : "undo point";
  ui["clear-subset"].textContent = state.subsets.length ? "clear current" : "clear";
  ui["add-subset"].disabled = !ready || !current;
  ui.robust.disabled = ui["outlier-percent"].disabled = ui.cylinder.disabled = !ready;
  ui["outlier-field"].hidden = !ui.robust.checked;
  ui["fit-plane"].disabled = !ready || !hasSurface || (drawing && !subset.selection);
  ui["fit-line"].disabled = !hasSelection;
  ui["fit-frustum"].disabled = !hasSelection || vertexCount < (ui.cylinder.checked ? 5 : 6);
  ui["fit-frustum"].textContent = ui.cylinder.checked ? "fit cylinder" : "fit frustum";
  ui.feature.disabled = ui["reference-a"].disabled = ui.place.disabled = ui.lock.disabled = !hasReference;
  ui["second-plane"].hidden = ui["save-intersection"].hidden = !intersection;
  ui["reference-a-label"].textContent = intersection ? "first plane" : mode === "frustum" ? "frustum or cylinder" : mode;
  ui["plane-b"].disabled = ui["save-intersection"].disabled = !hasReference || !intersection;
  ui["place-label"].textContent = mode === "frustum" ? "place axis through origin"
    : alignmentType() === "line" ? "place line through origin" : "place plane at axis origin";
  ui.place.checked = state.place[alignmentType()];
  ui.apply.disabled = !hasReference;
  ui["undo-pose"].disabled = !ready || !state.history.length;
  for (const input of axes) input.disabled = !hasReference;
  const lockedCoordinates = new Set(locks.flatMap((entry) => entry.coordinates.map(({ index }) => index)));
  for (const input of centerAxes) input.disabled = !ready || lockedCoordinates.has(Number(input.value));
  const unavailable = [...lockedCoordinates].sort().map((index) => axisName[index]);
  ui["center-hint"].hidden = !ready || !unavailable.length;
  ui["center-hint"].textContent = unavailable.length
    ? "Locked positions make " + unavailable.join(", ") + " unavailable."
    : "";
  ui["center-surface"].disabled = !ready || !centerAxes.some((input) => input.checked && !input.disabled);

  const points = subset.marks.length + (subset.marks.length === 1 ? " point" : " points");
  ui["subset-count"].textContent = selected.length === 1 ? count.format(selected[0].vertexCount) + " vertices"
    : selected.length ? count.format(selected.length) + " subsets" : points;
  ui["subset-instruction"].textContent = subsetInstruction(subset);
  const { grouping, measurements } = state;
  ui["measure-plane-spacing"].disabled = !ready;
  ui["measure-plane-spacing"].textContent = grouping ? "done grouping" : "measure plane spacing";
  ui["measure-plane-spacing"].setAttribute("aria-expanded", String(grouping));
  ui["cylinder-option"].hidden = ui["fit-actions"].hidden = grouping;
  ui["plane-group-hint"].hidden = ui["plane-group-options"].hidden = !grouping;
  if (grouping) {
    const groups = groupedSubsets(selected);
    ui["plane-group-counts"].textContent = groups.map((group, i) =>
      (i === 0 ? "A" : "B") + " · " + group.length + (group.length === 1 ? " subset" : " subsets")).join("   |   ");
    const awaitingPatch = subset.group && subset.closed && !subset.selection;
    ui["fit-parallel-planes"].disabled = !ready || Boolean(awaitingPatch)
      || !groups.every((group) => group.reduce((total, region) => total + region.vertexCount, 0) >= 3);
  }
  ui["measurements-panel"].hidden = !measurements.length;
  ui["reference-count"].textContent = references.length + (references.length === 1 ? " reference" : " references");
  ui["references-empty"].hidden = Boolean(references.length);
  for (const type of Object.keys(meanFits)) {
    const canAverage = meanCandidates(type).length >= 2;
    if (!canAverage && state.meanSelection?.type === type) state.meanSelection = null;
    const opener = ui["mean-" + type];
    opener.disabled = !ready || !canAverage;
    opener.setAttribute("aria-expanded", String(state.meanSelection?.type === type));
  }
  const selection = state.meanSelection;
  ui["mean-reference-actions"].hidden = Boolean(selection);
  ui["mean-reference-options"].hidden = !selection;
  ui["create-mean-reference"].disabled = !ready || (selection?.ids.size ?? 0) < 2;
  if (selection) {
    ui["mean-reference-legend"].textContent = "select at least two " + (selection.type === "plane" ? "planes" : "lines or axes");
    ui["create-mean-reference"].textContent = "create mean " + selection.type;
  }
  ui["lock-panel"].hidden = !locks.length;
}

function subsetInstruction(subset) {
  if (subset.selection) return "Click the other side to switch, or right-click to add another subset.";
  if (subset.closed) return subsetHint(subset);
  if (subset.marks.length >= 2) return "Fit a line to the path, or keep drawing and close a loop to select a patch.";
  return "Click vertices to trace a path along the mesh.";
}

function button(label, action) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.addEventListener("click", action);
  return element;
}

async function copyValue(value) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }
  } catch { /* Fall back to a selected text field when clipboard access is unavailable. */ }

  const previous = document.activeElement;
  const field = document.createElement("textarea");
  field.value = value;
  field.readOnly = true;
  field.tabIndex = -1;
  field.style.cssText = "position: fixed; top: 0; left: 0; opacity: 0; pointer-events: none";
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    if (!document.execCommand("copy")) throw new Error("Copy failed.");
  } finally {
    field.remove();
    previous?.focus({ preventScroll: true });
  }
}

function copyButton(label, value) {
  const copy = button("copy", async () => {
    try {
      await copyValue(value);
      copy.textContent = "copied";
      setTimeout(() => { copy.textContent = "copy"; }, 1400);
    } catch {
      showStage("Could not copy " + label + ". Select the value to copy it.", "error");
    }
  });
  copy.className = "outline small";
  copy.setAttribute("aria-label", "copy " + label);
  return copy;
}

function renderReferenceDetails(entry, detail) {
  const frame = document.createElement("p");
  frame.className = "meta";
  frame.textContent = "world coordinates · distances in STL units";
  const parameters = document.createElement("dl");
  parameters.className = "reference-parameters";
  for (const [label, value] of referenceParameters(entry, state.pose)) {
    const components = Array.isArray(value) ? value : [value];
    const text = components.join(", ");
    const row = document.createElement("div");
    const term = document.createElement("dt");
    term.textContent = label;
    const definition = document.createElement("dd");
    const number = document.createElement("code");
    number.textContent = components.map((component) => Number(component.toPrecision(8))).join(", ");
    const copy = copyButton(label + " for " + entry.label, text);
    definition.append(number, copy);
    row.append(term, definition);
    parameters.append(row);
  }
  const notes = document.createElement("p");
  notes.className = "meta";
  notes.textContent = entry.source ?? (count.format(entry.inliers) + " of " + count.format(entry.vertices)
    + " vertices used. RMS distance " + digits.format(entry.rms) + ", max " + digits.format(entry.max) + " STL units.");
  detail.replaceChildren(frame, parameters, notes);
}

function setReferenceExpanded(toggle, detail, expanded) {
  toggle.setAttribute("aria-expanded", String(expanded));
  detail.hidden = !expanded;
}

function subsetGroupControl(label, subset) {
  const group = document.createElement("select");
  group.className = "subset-group";
  group.setAttribute("aria-label", "plane group for " + label);
  group.append(option("none", ""), option("A", "A"), option("B", "B"));
  group.value = subset.group ?? "";
  group.disabled = state.busy || Boolean(workerError);
  group.addEventListener("change", () => {
    subset.group = group.value;
    renderControls();
    saveSession();
  });
  return group;
}

function renderMeasurements() {
  ui.measurements.replaceChildren(...state.measurements.map((measurement) => {
    const item = document.createElement("li");
    const label = document.createElement("p");
    label.className = "meta";
    label.textContent = "A · " + measurement.planes[0] + "   |   B · " + measurement.planes[1];
    const row = document.createElement("div");
    row.className = "measurement-row";
    const value = document.createElement("strong");
    value.textContent = measurementDigits.format(measurement.distance) + " STL units";
    const description = "spacing between " + measurement.planes.join(" and ");
    const remove = button("×", () => {
      state.measurements = state.measurements.filter((entry) => entry !== measurement);
      renderSessionEdit();
    });
    remove.className = "quiet small";
    remove.setAttribute("aria-label", "remove " + description);
    remove.disabled = state.busy;
    row.append(value, copyButton(description, String(measurement.distance)), remove);
    item.append(label, row);
    return item;
  }));
}

function renderLists() {
  const { subsets, references, locks } = state;
  ui.subsets.replaceChildren(...selectedSubsets().map((region, i) => {
    const item = document.createElement("li");
    const label = "subset " + (i + 1);
    const current = i === subsets.length;
    const description = document.createElement("span");
    description.textContent = label + (current ? " · current" : "") + " · " + count.format(region.vertexCount) + " vertices";
    item.append(description);
    if (state.grouping) item.append(subsetGroupControl(label, current ? state.subset : region));
    if (current) return item;

    const remove = button("remove", () => {
      state.subsets = state.subsets.filter((saved) => saved !== region);
      showStage("Subset removed.", "success");
      renderSessionEdit();
    });
    remove.className = "outline small";
    remove.setAttribute("aria-label", "remove " + label);
    remove.disabled = state.busy;
    item.append(remove);
    return item;
  }));
  renderMeasurements();
  ui.references.replaceChildren(...references.map((entry, i) => {
    const item = document.createElement("li");
    const row = document.createElement("div");
    row.className = "reference-row";
    const pick = button(entry.label, () => {
      selectReference(entry);
      showResult("");
      renderSessionEdit();
    });
    pick.className = "quiet reference-pick";
    pick.setAttribute("aria-pressed", String(entry.id === state.primary || (state.mode === "intersection" && entry.id === state.secondary)));
    pick.disabled = state.busy;
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.setProperty("--swatch", "var(--plane-" + i % 6 + ")");
    pick.prepend(swatch);
    const detail = document.createElement("div");
    detail.className = "reference-details";
    detail.id = "reference-details-" + entry.id;
    const toggle = button("", () => {
      const previous = state.openReference;
      const expanding = previous !== entry.id;
      if (previous !== null && expanding) {
        setReferenceExpanded(get("reference-toggle-" + previous), get("reference-details-" + previous), false);
      }
      state.openReference = expanding ? entry.id : null;
      if (expanding) renderReferenceDetails(entry, detail);
      setReferenceExpanded(toggle, detail, expanding);
    });
    toggle.id = "reference-toggle-" + entry.id;
    toggle.className = "quiet reference-toggle";
    toggle.setAttribute("aria-label", "details for " + entry.label);
    toggle.setAttribute("aria-controls", detail.id);
    setReferenceExpanded(toggle, detail, state.openReference === entry.id);
    if (!detail.hidden) renderReferenceDetails(entry, detail);
    const remove = button("×", () => {
      state.references = references.filter(({ id }) => id !== entry.id);
      state.meanSelection?.ids.delete(entry.id);
      if (state.openReference === entry.id) state.openReference = null;
      showResult("");
      renderSessionEdit();
    });
    const locked = locks.some(({ ids }) => ids.includes(entry.id));
    remove.className = "quiet";
    remove.setAttribute("aria-label", "remove " + entry.label);
    remove.title = locked ? "unlock alignments using this reference first" : "remove " + entry.label;
    remove.disabled = locked || state.busy;
    row.append(toggle, pick, remove);
    item.append(row, detail);
    return item;
  }));
  renderMeanChoices();
  ui.locks.replaceChildren(...locks.map((lock) => {
    const item = document.createElement("li");
    const description = document.createElement("span");
    const axis = axisName[lock.axis];
    const component = lock.direction[lock.axis];
    const sign = Math.abs(component) < 1e-10 ? "" : component < 0 ? "−" : "+";
    const residual = axisResidual(lock.direction, lock.axis);
    const exact = residual <= 0.001;
    description.textContent = lock.label + (exact ? " → " : " toward ") + sign + axis;
    const coordinates = document.createElement("small");
    const constraint = lock.coordinates.length
      ? "orientation and " + lock.coordinates.map(({ index }) => axisName[index]).join(", ") + " position"
      : "orientation";
    coordinates.textContent = degrees.format(residual) + "° off · " + constraint;
    coordinates.dataset.kind = exact ? "" : "approximate";
    description.append(coordinates);
    const flip = button("flip", () => reverseAlignment(lock));
    flip.className = "outline small";
    flip.disabled = state.busy;
    flip.setAttribute("aria-label", "flip " + lock.label + " on " + axis);
    const unlock = button("unlock", () => {
      saveHistory();
      state.locks = state.locks.filter((entry) => entry !== lock);
      showResult("");
      renderSessionEdit();
    });
    unlock.className = "outline small";
    unlock.disabled = state.busy;
    unlock.setAttribute("aria-label", "unlock " + lock.label + " on " + axis);
    const actions = document.createElement("div");
    actions.className = "lock-actions";
    actions.append(flip, unlock);
    item.append(description, actions);
    return item;
  }));
}

function meanCandidates(type) {
  return state.references.filter((entry) => entry.type === type || (type === "line" && entry.type === "frustum"));
}

function meanCandidateLabel(entry) {
  return entry.label + (entry.type === "frustum" ? " axis" : "");
}

function renderMeanChoices() {
  const selection = state.meanSelection;
  const candidates = selection ? meanCandidates(selection.type) : [];
  ui["mean-reference-choices"].replaceChildren(...candidates.map((entry) => {
    const label = document.createElement("label");
    label.className = "checkbox";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selection.ids.has(entry.id);
    checkbox.disabled = state.busy || Boolean(workerError);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selection.ids.add(entry.id);
      else selection.ids.delete(entry.id);
      ui["create-mean-reference"].disabled = state.busy || Boolean(workerError) || selection.ids.size < 2;
    });
    label.append(checkbox, meanCandidateLabel(entry));
    return label;
  }));
}

function render() {
  updateReferenceOptions();
  renderControls();
  renderLists();
  renderSubset();
}

function renderSessionEdit() {
  render();
  saveSession();
}

function saveSession() {
  const { sessionFile, pose, subset, subsets, references, locks, history, nextReference, mode, primary, secondary, place, grouping, measurements } = state;
  if (!sessionFile) return;
  const session = {
    version: 1,
    fingerprint: sessionFile.fingerprint,
    triangleTarget: state.mesh.triangleTarget,
    simplifierVersion: state.mesh.simplifierVersion,
    alignment: { pose, subset, subsets, references, locks, history, nextReference, mode, primary, secondary, place, grouping, measurements },
    options: {
      axis: axes.find((input) => input.checked)?.value,
      lock: ui.lock.checked,
      robust: ui.robust.checked,
      outliers: ui["outlier-percent"].value,
      cylinder: ui.cylinder.checked,
      centerAxes: centerAxes.map((input) => input.checked),
    },
  };
  return writeSession(sessionFile.name, session).catch(() => {
    if (state.sessionFile === sessionFile) showStage("Could not save the alignment session in this browser.", "error");
  });
}

function restoreSessionOptions({ axis, lock, robust, outliers, cylinder, centerAxes: savedCenterAxes }) {
  const input = axes.find((entry) => entry.value === axis);
  if (input) input.checked = true;
  ui.lock.checked = lock;
  ui.robust.checked = robust;
  ui["outlier-percent"].value = outliers;
  ui.cylinder.checked = cylinder;
  if (savedCenterAxes) centerAxes.forEach((input, i) => { input.checked = Boolean(savedCenterAxes[i]); });
}

function chooseSessionAction(filename, saved, fingerprint) {
  const compatible = saved.version === 1 && saved.fingerprint === fingerprint;
  ui["session-description"].textContent = compatible
    ? "Restore the saved alignment for " + filename + ", or overwrite it with a fresh session."
    : "The saved alignment for " + filename + " does not match this STL or app version. Overwrite it to start fresh.";
  ui["restore-session"].disabled = !compatible;
  const dialog = ui["session-prompt"];
  dialog.returnValue = "cancel";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true });
  });
}

function load(file) {
  if (!viewport) return;
  return run(async () => {
    const buffer = file ? await file.arrayBuffer() : null;
    let sessionFile = null;
    let restored;
    let overwrite = false;
    if (file) {
      const fingerprint = stlFingerprint(buffer);
      let saved;
      try {
        saved = await readSession(file.name);
        sessionFile = { name: file.name, fingerprint };
      } catch { /* Keep loading when browser storage is blocked. */ }
      if (saved) {
        const action = await chooseSessionAction(file.name, saved, fingerprint);
        if (action === "restore" && !ui["restore-session"].disabled) restored = saved;
        else if (action === "overwrite") overwrite = true;
        else {
          showStage(subsetHint());
          return;
        }
      }
    }
    const triangleTarget = restored?.triangleTarget ?? null;
    const legacySubsets = triangleTarget !== null && (restored.alignment.subsets.length || restored.alignment.subset.marks.length);
    const simplifyVersion = restored?.simplifierVersion ?? (legacySubsets ? 0 : undefined);
    const mesh = await request("load", { buffer, triangleTarget, simplifyVersion }, buffer ? [buffer] : []);
    const pose = { q: identity(), t: mesh.center };
    Object.assign(state, {
      mesh, pose, subset: emptySubset(), subsets: [], references: [], locks: [], history: [],
      mode: "plane", nextReference: 1, primary: null, secondary: null, meanSelection: null, openReference: null,
      sessionFile, grouping: false, measurements: [],
    }, restored?.alignment);
    if (restored) restoreSessionOptions(restored.options);
    ui.filename.textContent = file?.name ?? "demo scan.stl";
    ui["full-filename"].textContent = ui.filename.textContent;
    showMeshCounts(mesh);
    ui["file-tooltip"].hidden = false;
    viewport.setMesh(mesh, state.pose);
    showResult("");
    if (restored) showStage(mesh.simplifierVersion === 0
      ? "Session restored with its saved mesh. Simplify again to use the updated method."
      : "Alignment session restored.", "success");
    else if (file && !sessionFile) showStage("Browser storage is unavailable for alignment sessions.", "error");
    else showStage("");
    if (overwrite) await saveSession();
  }, file ? "reading " + file.name + "…" : "preparing demo scan…");
}

function showMeshCounts(mesh) {
  const original = mesh.triangleTarget === null ? "" : " · " + count.format(mesh.originalTriangles) + " original triangles";
  ui["mesh-info"].textContent = count.format(mesh.faces.length / 3) + " triangles · "
    + count.format(mesh.positions.length / 3) + " vertices" + original;
}

function openSimplifyPrompt() {
  const { mesh, subsets, subset } = state;
  const current = mesh.faces.length / 3;
  ui["simplify-counts"].textContent = count.format(current) + " triangles now · "
    + count.format(mesh.originalTriangles) + " in the original STL";
  ui["simplify-subsets"].hidden = !subsets.length && !subset.marks.length;
  ui["triangle-target"].max = mesh.originalTriangles - 1;
  ui["triangle-target"].value = mesh.triangleTarget ?? Math.floor(mesh.originalTriangles / 2);
  const dialog = ui["simplify-prompt"];
  dialog.returnValue = "cancel";
  dialog.showModal();
}

function changeMeshResolution(triangleTarget) {
  if (triangleTarget === state.mesh.triangleTarget && state.mesh.simplifierVersion !== 0) return;
  run(async () => {
    const mesh = await request("simplify", { triangleTarget });
    if (mesh.triangleTarget === state.mesh.triangleTarget && mesh.simplifierVersion === state.mesh.simplifierVersion) {
      showStage("No further triangles could be removed at that target.", "success");
      return;
    }
    Object.assign(state, { mesh, subset: emptySubset(), subsets: [] });
    viewport.setMesh(mesh, state.pose);
    showMeshCounts(mesh);
    const triangles = count.format(mesh.faces.length / 3);
    const message = mesh.triangleTarget === null ? "Full mesh restored. "
      : "Mesh simplified. ";
    showStage(message + triangles + " triangles.", "success");
    saveSession();
  }, triangleTarget === null ? "restoring full mesh…" : "simplifying mesh…");
}

function pickPoint(event) {
  if (!state.mesh) return;
  run(async () => {
    const { subset } = state;
    const hit = await request("pick", viewport.ray(event));
    if (!hit) return;
    if (subset.closed) {
      if (subset.selection?.faces.includes(hit.face)) return;
      subset.selection = await request("region", { path: subset.paths.at(-1), face: hit.face });
      subset.invalidPatch = false;
      showStage("Patch selected.", "success");
      saveSession();
      return;
    }
    if (hit.vertex === subset.marks[0]) {
      if (subset.marks.length < 3) throw new Error("Choose another vertex before closing the loop.");
      await closeLoop();
      return;
    }
    let path = [hit.vertex];
    if (subset.paths.length) {
      showStage("tracing boundary…");
      path = await request("path", { path: subset.paths.at(-1), index: hit.vertex });
    }
    subset.paths.push(path);
    subset.marks.push(hit.vertex);
    showStage(subsetHint());
    saveSession();
  });
}

let hovering = false;
let hoverRevision = 0;
let pendingHover = null;
let hoverTimer = null;
let lastHoverRay = null;
let lastHoverTime = -Infinity;

function showHovered(vertex) {
  if (state.hovered === vertex) return;
  state.hovered = vertex;
  renderSubset();
}

function hoverPoint(event) {
  if (!event) {
    hoverRevision++;
    pendingHover = lastHoverRay = null;
    clearTimeout(hoverTimer);
    hoverTimer = null;
    showHovered(null);
    return;
  }
  if (!state.mesh || state.busy || state.subset.closed || state.subset.selection || workerError || event.buttons) return;
  pendingHover = { clientX: Math.round(event.clientX), clientY: Math.round(event.clientY) };
  queueHover();
}

function queueHover() {
  if (!pendingHover || hovering || hoverTimer !== null) return;
  hoverTimer = setTimeout(pickHovered, Math.max(0, lastHoverTime + 1000 / 30 - performance.now()));
}

async function pickHovered() {
  hoverTimer = null;
  const position = pendingHover;
  pendingHover = null;
  const ray = viewport.ray(position);
  const coordinates = [...ray.origin, ...ray.direction];
  if (lastHoverRay?.every((value, i) => value === coordinates[i])) return;
  lastHoverRay = coordinates;
  lastHoverTime = performance.now();
  const revision = hoverRevision;
  hovering = true;
  try {
    const hit = await request("pick", ray);
    if (revision !== hoverRevision || state.busy) return;
    showHovered(hit?.vertex ?? null);
  } catch (error) {
    showStage(error.message, "error");
  } finally {
    hovering = false;
    queueHover();
  }
}

async function closeLoop() {
  const { subset } = state;
  if (subset.closed || subset.marks.length < 3) return;
  showStage("closing loop…");
  const { path, selection } = await request("closePatch", { path: subset.paths.at(-1), index: subset.marks[0] });
  subset.paths.push(path);
  subset.closed = true;
  subset.selection = selection;
  subset.invalidPatch = !selection;
  if (selection) showStage("Patch selected automatically.", "success");
  else showStage("This loop does not bound a patch. " + subsetHint(), "error");
  saveSession();
}

function closeBoundary() {
  if (!ui["close-subset"].disabled) run(closeLoop);
}

function subsetRightClick() {
  if (state.subset.selection) addSubset();
  else closeBoundary();
}

function undoPoint() {
  const { subset } = state;
  if (state.busy || !subset.marks.length) return;
  subset.paths.pop();
  if (!subset.closed) subset.marks.pop();
  subset.closed = false;
  subset.selection = null;
  subset.invalidPatch = false;
  showStage(subsetHint());
  renderSessionEdit();
}

function clearSubset() {
  if (state.busy) return;
  state.subset = emptySubset();
  hoverPoint(null);
  showStage("");
  renderSessionEdit();
}

function subsetShortcut(event) {
  if (!state.mesh || state.busy || event.ctrlKey || event.shiftKey) return false;
  if (event.key === "Enter") closeBoundary();
  else if (event.key === "Backspace") undoPoint();
  else if (event.key === "Escape") clearSubset();
  else return false;
  return true;
}

function addSubset() {
  if (ui["add-subset"].disabled) return;
  state.subsets = [...state.subsets, { ...currentSelection(), group: state.subset.group }];
  state.subset = emptySubset();
  showStage("Subset added.", "success");
  renderSessionEdit();
}

function selectReference(entry) {
  state.mode = entry.type;
  state.primary = entry.id;
}

function addReference(model) {
  const id = state.nextReference++;
  const entry = { ...model, id, label: (model.cylinder ? "cylinder" : model.type) + " " + id, ids: [id] };
  state.references.push(entry);
  selectReference(entry);
  showResult("");
  return entry;
}

function fitSubset(type) {
  if (ui["fit-" + type].disabled) return;
  const cylinder = type === "frustum" && ui.cylinder.checked;
  run(async () => {
    const outlierPercent = ui.robust.checked ? ui["outlier-percent"].valueAsNumber : 0;
    const model = await request("fit", { subsets: selectedSubsets(), type, outlierPercent, cylinder });
    const entry = addReference(model);
    state.subset = emptySubset();
    state.subsets = [];
    showStage("Fitted " + entry.label + ".", "success");
    saveSession();
  }, "fitting " + (cylinder ? "cylinder" : type) + "…");
}

function fitPlaneSpacing() {
  if (ui["fit-parallel-planes"].disabled) return;
  run(async () => {
    const outlierPercent = ui.robust.checked ? ui["outlier-percent"].valueAsNumber : 0;
    const result = await request("fitParallelPlanes", { groups: groupedSubsets(), outlierPercent });
    const planes = result.planes.map((plane) => addReference(plane).label);
    state.measurements.push({ planes, distance: result.distance });
    showStage("Plane spacing measured.", "success");
    saveSession();
  }, "fitting parallel planes…");
}

function saveIntersection() {
  if (ui["save-intersection"].disabled) return;
  try {
    const line = reference();
    const entry = addReference({ ...line, source: line.label });
    showStage("Created " + entry.label + " from " + line.label + ".", "success");
    renderSessionEdit();
  } catch (error) {
    showResult(error.message, "error");
  }
}

function createMeanReference() {
  if (ui["create-mean-reference"].disabled) return;
  const { type, ids } = state.meanSelection;
  const selected = meanCandidates(type).filter(({ id }) => ids.has(id));
  const source = "Mean of " + selected.map(meanCandidateLabel).join(", ") + ".";
  const entry = addReference({ ...meanFits[type](selected), source });
  const features = type === "plane" ? "planes" : "lines or axes";
  showStage("Created " + entry.label + " from " + selected.length + " " + features + ".", "success");
  closeMeanPicker();
  saveSession();
}

function closeMeanPicker() {
  const { type } = state.meanSelection;
  state.meanSelection = null;
  render();
  ui["mean-" + type].focus();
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
        label: feature.label, ids, axis, point: feature.point, direction: result.direction,
        coordinates: [...(existing?.coordinates ?? []), ...result.coordinates],
      };
      state.locks = [...state.locks.filter((entry) => entry !== existing), updated];
    }
    viewport.setPose(state.pose);
    const angle = degrees.format(result.angle) + "° from " + axisName[axis];
    const anchor = ui.place.checked ? " · origin offset " + digits.format(result.offset) + " STL units" : "";
    const blocked = result.blockedCoordinates.length && result.offset > state.mesh.size * 1e-9
      ? " Existing locks limit placement." : "";
    showResult(angle + anchor + "." + blocked, result.angle > 0.001 ? "approximate" : "");
    renderSessionEdit();
  } catch (error) {
    showResult(error.message, "error");
  }
}

function centerSurfaceAtOrigin() {
  const indices = centerAxes.filter((input) => input.checked && !input.disabled).map((input) => Number(input.value));
  if (!indices.length || !state.mesh?.surfaceCentroid) return;
  const result = centerOnAxes(state.pose, state.mesh.surfaceCentroid, indices);
  const distance = Math.hypot(...indices.map((index) => result.point[index]));
  const names = indices.map((index) => axisName[index]).join(", ");
  if (distance <= state.mesh.size * 1e-12) {
    showResult("Surface center is already at zero on " + names + ".");
    return;
  }
  saveHistory();
  state.pose = result.pose;
  viewport.setPose(state.pose);
  showResult("Set surface center " + names + " to zero · shifted " + digits.format(distance) + " STL units.");
  renderSessionEdit();
}

function reverseAlignment(selected) {
  try {
    const { pose, locks, angle } = flipAlignment(state.pose, state.locks, selected);
    saveHistory();
    Object.assign(state, { pose, locks });
    viewport.setPose(pose);
    const axis = axisName[selected.axis];
    const offset = angle > 0.001 ? " Now " + degrees.format(angle) + "° from " + axis + "." : "";
    showResult("Flipped " + selected.label + " on " + axis + "." + offset, offset ? "approximate" : "");
    renderSessionEdit();
  } catch (error) {
    showResult(error.message, "error");
  }
}

function undoAlignment() {
  const previous = state.history.pop();
  if (!previous) return;
  state.pose = previous.pose;
  state.locks = previous.locks.filter(({ ids }) => ids.every((id) => state.references.some((entry) => entry.id === id)));
  viewport.setPose(state.pose);
  showResult("");
  renderSessionEdit();
}

function saveSTL() {
  run(async () => {
    const buffer = await request("export", { pose: state.pose });
    const url = URL.createObjectURL(new Blob([buffer], { type: "model/stl" }));
    const link = document.createElement("a");
    link.href = url;
    const suffix = state.mesh.triangleTarget === null ? "-aligned.stl" : "-aligned-simplified.stl";
    link.download = ui.filename.textContent.replace(/\.stl$/i, "") + suffix;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    showStage("Aligned STL exported.", "success");
  }, "writing aligned STL…");
}

ui.open.addEventListener("click", () => ui.file.click());
ui.file.addEventListener("change", () => {
  if (ui.file.files[0]) load(ui.file.files[0]);
  ui.file.value = "";
});
ui.demo.addEventListener("click", () => load());
ui.simplify.addEventListener("click", openSimplifyPrompt);
ui["restore-mesh"].addEventListener("click", () => {
  const hasSubsets = state.subsets.length || state.subset.marks.length;
  if (hasSubsets && !window.confirm("Restoring the full mesh clears the drawn subsets. Fitted references and alignments are kept. Continue?")) return;
  changeMeshResolution(null);
});
ui["simplify-prompt"].addEventListener("close", () => {
  const action = ui["simplify-prompt"].returnValue;
  if (action === "simplify") changeMeshResolution(ui["triangle-target"].valueAsNumber);
});
ui.export.addEventListener("click", saveSTL);
ui.view.addEventListener("change", () => viewport?.view(ui.view.value));
ui.gizmo.addEventListener("click", ({ target }) => {
  if (target.dataset.view) viewport?.view(target.dataset.view);
});
ui["zoom-fit"].addEventListener("click", () => viewport?.fit());
for (const name of ["grid", "wire", "normals"]) {
  ui[name].addEventListener("click", () => {
    if (!viewport) return;
    viewport[name] = !viewport[name];
    ui[name].setAttribute("aria-pressed", String(viewport[name]));
    viewport.invalidate();
  });
}
ui["close-subset"].addEventListener("click", closeBoundary);
ui["undo-point"].addEventListener("click", undoPoint);
ui["clear-subset"].addEventListener("click", clearSubset);
ui["add-subset"].addEventListener("click", addSubset);
ui["measure-plane-spacing"].addEventListener("click", () => {
  state.grouping = !state.grouping;
  renderSessionEdit();
});
ui["fit-parallel-planes"].addEventListener("click", fitPlaneSpacing);
for (const control of [ui.robust, ui["outlier-percent"], ui.cylinder, ui.lock]) {
  control.addEventListener("change", () => {
    renderControls();
    saveSession();
  });
}
for (const type of fitTypes) ui["fit-" + type].addEventListener("click", () => fitSubset(type));
for (const [field, key] of [["feature", "mode"], ["reference-a", "primary"], ["plane-b", "secondary"]]) {
  ui[field].addEventListener("change", () => {
    state[key] = field === "feature" ? ui[field].value : Number(ui[field].value);
    showResult("");
    renderSessionEdit();
  });
}
for (const input of axes) {
  input.addEventListener("change", () => {
    showResult("");
    saveSession();
  });
}
for (const input of centerAxes) {
  input.addEventListener("change", () => {
    showResult("");
    renderControls();
    saveSession();
  });
}
ui.place.addEventListener("change", () => {
  state.place[alignmentType()] = ui.place.checked;
  showResult("");
  saveSession();
});
ui.apply.addEventListener("click", applyAlignment);
ui["center-surface"].addEventListener("click", centerSurfaceAtOrigin);
ui["save-intersection"].addEventListener("click", saveIntersection);
for (const type of Object.keys(meanFits)) {
  ui["mean-" + type].addEventListener("click", () => {
    state.meanSelection = { type, ids: new Set() };
    renderControls();
    renderMeanChoices();
    ui["mean-reference-choices"].querySelector("input")?.focus();
  });
}
ui["cancel-mean-reference"].addEventListener("click", closeMeanPicker);
ui["create-mean-reference"].addEventListener("click", createMeanReference);
ui["undo-pose"].addEventListener("click", undoAlignment);
document.addEventListener("argento:themechange", updateAppearanceLabels);
document.addEventListener("argento:palettechange", updateAppearanceLabels);
updateAppearanceLabels();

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
