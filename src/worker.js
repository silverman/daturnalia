import { readSTL, buildMesh, buildTopology, appendPath, surfaceRegion, exportSTL, demoTriangles } from "./mesh.js";
import { buildPicker } from "./pick.js";
import { fitPlane } from "./fit.js";

let mesh, pick, region;
const handlers = {
  load({ buffer }) {
    const next = buildTopology(buildMesh(buffer ? readSTL(buffer) : demoTriangles()));
    const nextPick = buildPicker(next);
    const positions = Float32Array.from(next.positions);
    if (positions.some((value) => !Number.isFinite(value))) throw new Error("The mesh exceeds the viewport's coordinate range.");
    mesh = next;
    pick = nextPick;
    region = null;
    return { positions, faces: mesh.faces, edges: mesh.edges, center: mesh.center, size: mesh.size };
  },
  pick({ origin, direction }) {
    return pick(origin, direction);
  },
  path({ path, index }) {
    return appendPath(mesh, path, index);
  },
  region({ path, face }) {
    const next = surfaceRegion(mesh, path, face);
    const triangles = new Uint32Array(next.length * 3);
    const vertices = new Set();
    for (let i = 0; i < next.length; i++) {
      const f = next[i] * 3;
      for (let j = 0; j < 3; j++) {
        const vertex = mesh.faces[f + j];
        triangles[i * 3 + j] = vertex;
        vertices.add(vertex);
      }
    }
    region = next;
    return { triangles, vertexCount: vertices.size };
  },
  fit({ tolerance }) {
    return fitPlane(mesh, region, tolerance);
  },
  export({ pose }) {
    return exportSTL(mesh, pose);
  },
};

self.onmessage = ({ data: { id, task, payload } }) => {
  try {
    const result = handlers[task](payload);
    const transfer = result instanceof ArrayBuffer ? [result] : [];
    if (task === "load") transfer.push(result.positions.buffer);
    if (task === "region") transfer.push(result.triangles.buffer);
    self.postMessage({ id, result }, transfer);
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
