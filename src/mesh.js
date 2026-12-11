import { add, sub, mul, dot, cross, norm, unit, clamp, bounds, rotate, worldPoint, rotationAxis } from "./math.js";

const number = "[-+]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][-+]?[0-9]+)?";

export function readSTL(buffer) {
  const view = new DataView(buffer);
  if (view.byteLength >= 84) {
    const count = view.getUint32(80, true);
    if (count > 0 && 84 + count * 50 === view.byteLength) {
      const values = new Float32Array(count * 9);
      for (let f = 0; f < count; f++) {
        for (let i = 0; i < 9; i++) values[f * 9 + i] = view.getFloat32(96 + f * 50 + i * 4, true);
      }
      return values;
    }
  }
  const text = new TextDecoder().decode(buffer);
  if (!/^\s*solid(?:\s|$)/i.test(text)) throw new Error("The file is not a complete binary or ASCII STL.");
  const facets = new RegExp(
    "facet\\s+normal\\s+" + [number, number, number].join("\\s+") +
    "\\s+outer\\s+loop\\s+" +
    Array(3).fill("vertex\\s+(" + number + ")\\s+(" + number + ")\\s+(" + number + ")").join("\\s+") +
    "\\s+endloop\\s+endfacet", "gi",
  );
  const values = [];
  for (const match of text.matchAll(facets)) {
    for (let i = 1; i <= 9; i++) values.push(Number(match[i]));
  }
  if (!values.length || values.length / 9 !== (text.match(/\bfacet\s+normal\b/gi) ?? []).length ||
      !/\bendsolid\b/i.test(text)) throw new Error("The ASCII STL has missing or invalid facets.");
  return Float64Array.from(values);
}

export function buildMesh(soup) {
  if (!soup.length || soup.length % 9 || soup.some((value) => !Number.isFinite(value))) {
    throw new Error("The STL has no usable triangles or contains invalid coordinates.");
  }
  const { center, size } = bounds(soup);
  if (!Number.isFinite(size) || size <= 0) throw new Error("The STL has no usable extent.");
  const lookup = new Map();
  const unique = [];
  const indices = [];
  for (let i = 0; i < soup.length; i += 9) {
    const face = [];
    for (let j = i; j < i + 9; j += 3) {
      const key = soup[j] + "," + soup[j + 1] + "," + soup[j + 2];
      let index = lookup.get(key);
      if (index === undefined) {
        index = unique.length / 3;
        lookup.set(key, index);
        unique.push(soup[j] - center[0], soup[j + 1] - center[1], soup[j + 2] - center[2]);
      }
      face.push(index);
    }
    const [a, b, c] = face.map((index) => index * 3);
    const ab = [unique[b] - unique[a], unique[b + 1] - unique[a + 1], unique[b + 2] - unique[a + 2]];
    const ac = [unique[c] - unique[a], unique[c + 1] - unique[a + 1], unique[c + 2] - unique[a + 2]];
    if (norm(cross(ab, ac)) > 0) indices.push(...face);
  }
  if (!indices.length) throw new Error("The STL has no triangles with positive area.");
  return { positions: Float64Array.from(unique), faces: Uint32Array.from(indices), center, size };
}

export const vertex = (mesh, index) => [
  mesh.positions[index * 3], mesh.positions[index * 3 + 1], mesh.positions[index * 3 + 2],
];

export function surfaceCentroid(mesh) {
  const weighted = [0, 0, 0];
  let totalArea = 0;
  for (let i = 0; i < mesh.faces.length; i += 3) {
    const a = vertex(mesh, mesh.faces[i]);
    const b = vertex(mesh, mesh.faces[i + 1]);
    const c = vertex(mesh, mesh.faces[i + 2]);
    const area = norm(cross(sub(b, a), sub(c, a)));
    totalArea += area;
    for (let d = 0; d < 3; d++) weighted[d] += area * (a[d] + b[d] + c[d]) / 3;
  }
  if (!(totalArea > 0)) throw new Error("The mesh has no positive surface area.");
  return weighted.map((value) => value / totalArea);
}

const nextCorner = (i) => i % 3 === 2 ? i - 2 : i + 1;

export function buildTopology(mesh) {
  const { faces } = mesh;
  const count = mesh.positions.length / 3;
  const paired = new Int32Array(faces.length).fill(-1);
  const keys = new Map();
  const degree = new Uint32Array(count);
  const lo = (a, b) => Math.min(a, b);
  const hi = (a, b) => Math.max(a, b);
  const key = (a, b) => lo(a, b) * count + hi(a, b);
  for (let i = 0; i < faces.length; i++) {
    const a = faces[i], b = faces[nextCorner(i)];
    const edge = key(a, b);
    const first = keys.get(edge);
    if (first === undefined) {
      keys.set(edge, i);
      degree[a]++;
      degree[b]++;
    } else if (paired[first] === -1) {
      paired[first] = i;
      paired[i] = first;
    } else {
      if (paired[first] >= 0) paired[paired[first]] = -2;
      paired[first] = paired[i] = -2;
    }
  }
  const offset = new Uint32Array(count + 1);
  for (let i = 0; i < count; i++) offset[i + 1] = offset[i] + degree[i];
  const insert = offset.slice();
  const adjacent = new Uint32Array(offset[count]);
  const edges = new Uint32Array(keys.size * 2);
  let cursor = 0;
  for (const i of keys.values()) {
    // Mesh edges shared by more than two faces cannot define an unambiguous boundary.
    if (paired[i] === -2) continue;
    const a = faces[i], b = faces[nextCorner(i)];
    adjacent[insert[a]++] = b;
    adjacent[insert[b]++] = a;
  }
  for (const i of keys.values()) {
    edges[cursor++] = faces[i];
    edges[cursor++] = faces[nextCorner(i)];
  }
  return { ...mesh, paired, keys, key, adjacent, offset, end: insert, edges };
}

class MinHeap {
  values = [];

  push(entry) {
    let i = this.values.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (entry.score >= this.values[parent].score) break;
      this.values[i] = this.values[parent];
      i = parent;
    }
    this.values[i] = entry;
  }

  pop() {
    const first = this.values[0];
    const tail = this.values.pop();
    if (!this.values.length) return first;
    let i = 0;
    while (i * 2 + 1 < this.values.length) {
      let child = i * 2 + 1;
      const right = child + 1;
      if (right < this.values.length && this.values[right].score < this.values[child].score) child = right;
      if (tail.score <= this.values[child].score) break;
      this.values[i] = this.values[child];
      i = child;
    }
    this.values[i] = tail;
    return first;
  }
}

export function surfacePath(mesh, from, to, excluded = new Set()) {
  if (from === to) throw new Error("Choose a different mesh vertex.");
  const start = vertex(mesh, from);
  const goal = vertex(mesh, to);
  const chord = sub(goal, start);
  const chordLength = norm(chord);
  const direction = unit(chord);
  const weight = 4 / chordLength;
  const deviation = (point) => {
    const relative = sub(point, start);
    const along = clamp(dot(relative, direction), 0, chordLength);
    return norm(sub(relative, mul(direction, along)));
  };
  function search(maxDistance) {
    const queue = new MinHeap();
    const seen = new Map([[from, { cost: 0, previous: -1, distance: 0 }]]);
    queue.push({ index: from, cost: 0, score: chordLength });
    while (queue.values.length) {
      const { index, cost } = queue.pop();
      const current = seen.get(index);
      if (cost !== current.cost) continue;
      if (index === to) {
        const path = [];
        for (let i = to; i >= 0; i = seen.get(i).previous) path.push(i);
        return path.reverse();
      }
      const point = vertex(mesh, index);
      for (let i = mesh.offset[index]; i < mesh.end[index]; i++) {
        const next = mesh.adjacent[i];
        if (next !== to && excluded.has(next)) continue;
        // A closing edge may not retrace the first or last segment of the polyline.
        if (excluded.has("edge:" + mesh.key(index, next))) continue;
        const neighbor = vertex(mesh, next);
        const known = seen.get(next);
        const distance = known?.distance ?? (next === to ? 0 : deviation(neighbor));
        if (distance > maxDistance) continue;
        // Charge both edge length and distance from the straight line.
        const length = norm(sub(point, neighbor));
        const candidate = cost + length * (1 + weight * (current.distance + distance));
        if (candidate >= (known?.cost ?? Infinity)) continue;
        seen.set(next, { cost: candidate, previous: index, distance });
        const remaining = norm(sub(neighbor, goal)) + weight * distance ** 2;
        queue.push({ index: next, cost: candidate, score: candidate + remaining });
      }
    }
    return null;
  }

  // Search near the chord first on dense scans. Curvature and gaps can require a wider route.
  const path = search(chordLength * 0.03) ?? search(Infinity);
  if (path) return path;
  throw new Error("There is no unused surface path between these vertices. Try a different point.");
}

export function appendPath(mesh, path, vertexIndex) {
  const excluded = new Set(path);
  for (let i = 1; i < path.length; i++) excluded.add("edge:" + mesh.key(path[i - 1], path[i]));
  if (excluded.has(vertexIndex) && vertexIndex !== path[0]) throw new Error("That vertex is already on the boundary.");
  const segment = surfacePath(mesh, path.at(-1), vertexIndex, excluded);
  return [...path, ...segment.slice(1)];
}

function patchFlood(mesh, path) {
  if (path.length < 4 || path[0] !== path.at(-1)) throw new Error("Close the boundary before picking the patch.");
  const boundary = new Set();
  const blocked = new Set();
  for (let i = 1; i < path.length; i++) {
    const corner = mesh.keys.get(mesh.key(path[i - 1], path[i]));
    if (corner === undefined) throw new Error("The boundary must follow mesh edges.");
    boundary.add(corner);
    blocked.add(corner);
    if (mesh.paired[corner] >= 0) blocked.add(mesh.paired[corner]);
  }
  const used = new Uint8Array(mesh.faces.length / 3);
  const queue = new Uint32Array(used.length);
  let end = 0;
  const firstCorner = boundary.values().next().value;
  const seeds = [Math.floor(firstCorner / 3)];
  if (mesh.paired[firstCorner] >= 0) seeds.push(Math.floor(mesh.paired[firstCorner] / 3));

  function visit(seed, side) {
    if (used[seed]) return null;
    const begin = end;
    used[seed] = side;
    queue[end++] = seed;
    for (let start = begin; start < end; start++) {
      const first = queue[start] * 3;
      for (let i = first; i < first + 3; i++) {
        const opposite = mesh.paired[i];
        if (opposite < 0) continue;
        const other = Math.floor(opposite / 3);
        if (used[other] || blocked.has(i)) continue;
        used[other] = side;
        queue[end++] = other;
      }
    }
    for (const corner of boundary) {
      const opposite = mesh.paired[corner];
      const first = used[Math.floor(corner / 3)] === side;
      const second = opposite >= 0 && used[Math.floor(opposite / 3)] === side;
      if (opposite === -2 || first === second) return null;
    }
    return queue.subarray(begin, end);
  }
  return { visit, seeds };
}

export function surfaceRegion(mesh, path, seed) {
  const faces = patchFlood(mesh, path).visit(seed, 1);
  if (!faces) throw new Error("This loop does not bound a patch on the clicked side. Try the other side or redraw the loop away from gaps.");
  return faces.slice();
}

export function countRegionVertices(mesh, faces) {
  const seen = new Uint8Array(mesh.positions.length / 3);
  let count = 0;
  for (const face of faces) {
    const first = face * 3;
    for (let i = first; i < first + 3; i++) {
      const vertex = mesh.faces[i];
      if (seen[vertex]) continue;
      seen[vertex] = 1;
      count++;
    }
  }
  return count;
}

export function smallestSurfaceRegion(mesh, path) {
  const { visit, seeds } = patchFlood(mesh, path);
  let best = null;
  for (const [i, seed] of seeds.entries()) {
    const faces = visit(seed, i + 1);
    if (!faces) continue;
    const vertexCount = countRegionVertices(mesh, faces);
    if (!best || vertexCount < best.vertexCount || (vertexCount === best.vertexCount && faces.length < best.faces.length)) {
      best = { faces, vertexCount };
    }
  }
  return best && { faces: best.faces.slice(), vertexCount: best.vertexCount };
}

export function* unionFaces(mesh, regions) {
  if (regions.length <= 1) {
    yield* regions[0] ?? [];
    return;
  }
  const seen = new Uint8Array(mesh.faces.length / 3);
  for (const region of regions) {
    for (const face of region) {
      if (seen[face]) continue;
      seen[face] = 1;
      yield face;
    }
  }
}

export function exportSTL(mesh, pose) {
  const count = mesh.faces.length / 3;
  const buffer = new ArrayBuffer(84 + count * 50);
  const view = new DataView(buffer);
  new Uint8Array(buffer, 0, 80).set(new TextEncoder().encode("Daturnalia | aligned STL"));
  view.setUint32(80, count, true);
  for (let f = 0; f < count; f++) {
    const points = [0, 1, 2].map((i) => worldPoint(pose, vertex(mesh, mesh.faces[f * 3 + i])));
    const normal = unit(cross(sub(points[1], points[0]), sub(points[2], points[0])));
    const values = [...normal, ...points.flat()];
    for (let i = 0; i < values.length; i++) {
      if (!Number.isFinite(Math.fround(values[i]))) throw new Error("Aligned coordinates exceed the range of binary STL.");
      view.setFloat32(84 + f * 50 + i * 4, values[i], true);
    }
  }
  return buffer;
}

export function demoTriangles() {
  const sizes = [22, 15, 13];
  const solid = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < sizes[0] && y < sizes[1] && z < sizes[2] &&
    (z < 3 || (y >= 10 && x >= 2 && x < 20) || (x >= 14 && x < 19 && y >= 5 && z < 8));
  const values = [];
  const q = rotationAxis(unit([0.35, 0.85, 0.35]), 0.39);
  const point = (indices) => {
    const [x, y, z] = indices;
    const raw = mul(sub(indices, [9, 6, 4]), 4);
    raw[0] += 0.19 * Math.sin(y * 2.13 + z * 1.43);
    raw[1] += 0.18 * Math.sin(x * 1.83 + z * 1.13);
    raw[2] += 0.22 * Math.sin(x * 1.29 + y * 2.52);
    return add(rotate(raw, q), [18, -6, 14]);
  };
  for (let x = 0; x < sizes[0]; x++) {
    for (let y = 0; y < sizes[1]; y++) {
      for (let z = 0; z < sizes[2]; z++) {
        if (!solid(x, y, z)) continue;
        const cell = [x, y, z];
        for (let d = 0; d < 3; d++) {
          for (const side of [-1, 1]) {
            const neighbor = cell.slice();
            neighbor[d] += side;
            if (solid(...neighbor)) continue;
            const u = (d + 1) % 3, v = (d + 2) % 3;
            const corner = (a, b) => {
              const p = cell.slice();
              p[d] += Number(side === 1);
              p[u] += a;
              p[v] += b;
              return point(p);
            };
            const a = corner(0, 0), b = corner(1, 0), c = corner(1, 1), e = corner(0, 1);
            const face = side === 1 ? [a, b, c, a, c, e] : [a, c, b, a, e, c];
            values.push(...face.flat());
          }
        }
      }
    }
  }
  return Float64Array.from(values);
}
