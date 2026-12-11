import {
  readSTL, buildMesh, buildTopology, appendPath, surfaceRegion, smallestSurfaceRegion,
  countRegionVertices, unionFaces, exportSTL, demoTriangles, surfaceCentroid,
} from "./mesh.js";
import { buildPicker } from "./pick.js";
import { fitFrustum, fitLine, fitParallelPlanes, fitPlane } from "./fit.js";
import { simplifierVersion, simplifyMesh } from "./simplify.js";

let original, mesh, pick, activeTarget, activeVersion;
const fits = { line: fitLine, plane: fitPlane, frustum: fitFrustum };

function subsetInput(subsets) {
  const regions = subsets.flatMap(({ faces }) => faces ? [faces] : []);
  const vertices = subsets.flatMap(({ vertices }) => vertices ?? []);
  return { region: unionFaces(mesh, regions), vertices };
}

function setMesh(base, target, version = simplifierVersion) {
  const geometry = target === null ? base : simplifyMesh(base, target, version);
  const keepCurrent = base === original && target !== null && geometry === base;
  const triangleTarget = keepCurrent ? activeTarget : geometry === base ? null : target;
  const resultVersion = keepCurrent ? activeVersion : triangleTarget === null ? null : version;
  const unchanged = base === original && activeTarget === triangleTarget && activeVersion === resultVersion;
  const next = unchanged ? mesh : buildTopology(geometry);
  const nextPick = next === mesh ? pick : buildPicker(next);
  const positions = Float32Array.from(next.positions);
  if (positions.some((value) => !Number.isFinite(value))) throw new Error("The mesh exceeds the viewport's coordinate range.");
  original = base;
  activeTarget = triangleTarget;
  activeVersion = resultVersion;
  mesh = next;
  pick = nextPick;
  return {
    positions, faces: mesh.faces, edges: mesh.edges, center: mesh.center, size: mesh.size,
    surfaceCentroid: surfaceCentroid(mesh),
    originalTriangles: base.faces.length / 3, triangleTarget, simplifierVersion: resultVersion,
  };
}

const handlers = {
  load({ buffer, triangleTarget = null, simplifyVersion }) {
    return setMesh(buildMesh(buffer ? readSTL(buffer) : demoTriangles()), triangleTarget, simplifyVersion);
  },
  simplify({ triangleTarget }) {
    return setMesh(original, triangleTarget);
  },
  pick({ origin, direction }) {
    return pick(origin, direction);
  },
  path({ path, index }) {
    return appendPath(mesh, path, index);
  },
  closePatch({ path, index }) {
    const closed = appendPath(mesh, path, index);
    return { path: closed, selection: smallestSurfaceRegion(mesh, closed) };
  },
  region({ path, face }) {
    const faces = surfaceRegion(mesh, path, face);
    return { faces, vertexCount: countRegionVertices(mesh, faces) };
  },
  fit({ subsets, type, outlierPercent, cylinder }) {
    const { region, vertices } = subsetInput(subsets);
    return fits[type](mesh, region, outlierPercent, vertices, cylinder);
  },
  fitParallelPlanes({ groups, outlierPercent }) {
    return fitParallelPlanes(mesh, groups.map(subsetInput), outlierPercent);
  },
  export({ pose }) {
    return exportSTL(mesh, pose);
  },
};

self.onmessage = ({ data: { id, task, payload } }) => {
  try {
    const result = handlers[task](payload);
    const transfer = result instanceof ArrayBuffer ? [result] : [];
    if (task === "load" || task === "simplify") transfer.push(result.positions.buffer);
    if (task === "region") transfer.push(result.faces.buffer);
    if (task === "closePatch" && result.selection) transfer.push(result.selection.faces.buffer);
    self.postMessage({ id, result }, transfer);
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
