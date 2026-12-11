// Quadric edge collapse after Garland and Heckbert (SIGGRAPH '97).
// Each sweep contracts disjoint edges below an increasing error threshold.
const next = (i) => i % 3 === 2 ? i - 2 : i + 1;
const previous = (i) => i % 3 === 0 ? i + 2 : i - 1;
const quadricSize = 10;
const aspectLimit = 8;
const lengthBands = 32;
const errorBands = 8;
export const simplifierVersion = 1;

function vertexQuadrics(positions, faces) {
  const quadrics = new Float64Array(positions.length / 3 * quadricSize);
  const plane = new Float64Array(quadricSize);
  for (let i = 0; i < faces.length; i += 3) {
    const a = 3 * faces[i], b = 3 * faces[i + 1], c = 3 * faces[i + 2];
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const length = Math.sqrt(x * x + y * y + z * z);
    if (!length) continue;
    x /= length;
    y /= length;
    z /= length;
    const w = -(x * positions[a] + y * positions[a + 1] + z * positions[a + 2]);
    plane[0] = x * x;
    plane[1] = x * y;
    plane[2] = x * z;
    plane[3] = x * w;
    plane[4] = y * y;
    plane[5] = y * z;
    plane[6] = y * w;
    plane[7] = z * z;
    plane[8] = z * w;
    plane[9] = w * w;
    for (let corner = i; corner < i + 3; corner++) {
      const start = faces[corner] * quadricSize;
      for (let j = 0; j < quadricSize; j++) quadrics[start + j] += plane[j];
    }
  }
  return quadrics;
}

function edgePoint(positions, quadrics, a, b, point) {
  const pa = 3 * a, pb = 3 * b;
  const qa = quadricSize * a, qb = quadricSize * b;
  const xx = quadrics[qa] + quadrics[qb], xy = quadrics[qa + 1] + quadrics[qb + 1];
  const xz = quadrics[qa + 2] + quadrics[qb + 2], xw = quadrics[qa + 3] + quadrics[qb + 3];
  const yy = quadrics[qa + 4] + quadrics[qb + 4], yz = quadrics[qa + 5] + quadrics[qb + 5];
  const yw = quadrics[qa + 6] + quadrics[qb + 6], zz = quadrics[qa + 7] + quadrics[qb + 7];
  const zw = quadrics[qa + 8] + quadrics[qb + 8], ww = quadrics[qa + 9] + quadrics[qb + 9];
  const x = positions[pa], y = positions[pa + 1], z = positions[pa + 2];
  const dx = positions[pb] - x, dy = positions[pb + 1] - y, dz = positions[pb + 2] - z;
  const gx = xx * x + xy * y + xz * z + xw;
  const gy = xy * x + yy * y + yz * z + yw;
  const gz = xz * x + yz * y + zz * z + zw;
  const gradient = dx * gx + dy * gy + dz * gz;
  const curvature = dx * (xx * dx + xy * dy + xz * dz) +
    dy * (xy * dx + yy * dy + yz * dz) + dz * (xz * dx + yz * dy + zz * dz);
  const t = curvature > 1e-20 ? Math.max(0, Math.min(1, -gradient / curvature)) : 0.5;
  point[0] = x + t * dx;
  point[1] = y + t * dy;
  point[2] = z + t * dz;
  return x * (gx + xw) + y * (gy + yw) + z * (gz + zw) + ww + t * (2 * gradient + t * curvature);
}

function preservesFace(positions, a, b, c, point, checkShape) {
  a *= 3; b *= 3; c *= 3;
  const ex = positions[c] - positions[b], ey = positions[c + 1] - positions[b + 1], ez = positions[c + 2] - positions[b + 2];
  const ux = positions[a] - positions[b], uy = positions[a + 1] - positions[b + 1], uz = positions[a + 2] - positions[b + 2];
  const vx = point[0] - positions[b], vy = point[1] - positions[b + 1], vz = point[2] - positions[b + 2];
  const x = ey * uz - ez * uy, y = ez * ux - ex * uz, z = ex * uy - ey * ux;
  const nx = ey * vz - ez * vy, ny = ez * vx - ex * vz, nz = ex * vy - ey * vx;
  const dot = x * nx + y * ny + z * nz;
  const oldAreaSquared = x * x + y * y + z * z;
  const newAreaSquared = nx * nx + ny * ny + nz * nz;
  if (!(dot > 0 && dot * dot >= 0.04 * oldAreaSquared * newAreaSquared)) return false;
  if (!checkShape) return true;

  // Longest edge / shortest altitude detects slivers even when their normals agree.
  const baseSquared = ex * ex + ey * ey + ez * ez;
  const newLongest = Math.max(baseSquared, vx * vx + vy * vy + vz * vz, (vx - ex) ** 2 + (vy - ey) ** 2 + (vz - ez) ** 2);
  if (newLongest * newLongest <= aspectLimit ** 2 * newAreaSquared) return true;
  const oldLongest = Math.max(baseSquared, ux * ux + uy * uy + uz * uz, (ux - ex) ** 2 + (uy - ey) ** 2 + (uz - ez) ** 2);
  return newLongest * newLongest * oldAreaSquared <= oldLongest * oldLongest * newAreaSquared;
}

export function simplifyMesh(mesh, targetTriangles, version = simplifierVersion) {
  if (!Number.isInteger(targetTriangles) || targetTriangles < 1) throw new Error("Choose a positive triangle count.");
  const originalCount = mesh.faces.length;
  if (originalCount <= targetTriangles * 3) return mesh;

  const positions = mesh.positions.map((value) => value / mesh.size);
  const faces = mesh.faces.slice();
  const quadrics = vertexQuadrics(positions, faces);
  const vertices = positions.length / 3;
  const heads = new Int32Array(vertices);
  const links = new Int32Array(faces.length);
  const locked = new Uint8Array(vertices);
  const frozen = new Uint8Array(vertices);
  const neighbors = new Int32Array(vertices);
  const replacement = new Int32Array(vertices);
  const point = new Float64Array(3);
  // Older saves with drawn subsets need the original face and vertex numbers.
  const checkShape = version !== 0;
  const buckets = checkShape ? new Int32Array(errorBands * lengthBands) : null;
  const edges = checkShape ? new Int32Array(faces.length) : null;
  let indices = originalCount;
  let stamp = 0;

  function buildLinks() {
    heads.fill(-1);
    for (let i = 0; i < indices; i++) {
      const v = faces[i];
      links[i] = heads[v];
      heads[v] = i;
    }
  }

  function lockBoundaryVertices() {
    for (let v = 0; v < vertices; v++) {
      for (let i = heads[v]; i !== -1; i = links[i]) {
        neighbors[faces[next(i)]]++;
        neighbors[faces[previous(i)]]++;
      }
      for (let i = heads[v]; i !== -1; i = links[i]) {
        const a = faces[next(i)], b = faces[previous(i)];
        if ((neighbors[a] && neighbors[a] !== 2) || (neighbors[b] && neighbors[b] !== 2)) locked[v] = 1;
        neighbors[a] = neighbors[b] = 0;
      }
    }
  }

  function canCollapse(a, b) {
    // The link condition rejects collapses that would pinch or join the surface.
    stamp++;
    let shared = 0;
    for (let i = heads[a]; i !== -1; i = links[i]) {
      const u = faces[next(i)], v = faces[previous(i)];
      neighbors[u] = neighbors[v] = stamp;
      if (u === b || v === b) shared++;
      else if (!preservesFace(positions, a, u, v, point, checkShape)) return false;
    }
    if (shared !== 2) return false;
    let common = 0;
    for (let i = heads[b]; i !== -1; i = links[i]) {
      const u = faces[next(i)], v = faces[previous(i)];
      const seenU = Math.abs(neighbors[u]) === stamp, seenV = Math.abs(neighbors[v]) === stamp;
      if (neighbors[u] === stamp) { common++; neighbors[u] = -stamp; }
      if (neighbors[v] === stamp) { common++; neighbors[v] = -stamp; }
      if (u === a || v === a) continue;
      if ((seenU && seenV) || !preservesFace(positions, b, u, v, point, checkShape)) return false;
    }
    return common === 2;
  }

  function freezeNeighbors(vertex) {
    frozen[vertex] = 1;
    for (let i = heads[vertex]; i !== -1; i = links[i]) {
      frozen[faces[next(i)]] = frozen[faces[previous(i)]] = 1;
    }
  }

  function rankEdges(threshold) {
    buckets.fill(-1);
    for (let i = indices - 1; i >= 0; i--) {
      const a = faces[i], b = faces[next(i)];
      if (a >= b || locked[a] || locked[b]) continue;
      const error = edgePoint(positions, quadrics, a, b, point);
      if (error > threshold) continue;
      const x = positions[3 * a] - positions[3 * b];
      const y = positions[3 * a + 1] - positions[3 * b + 1];
      const z = positions[3 * a + 2] - positions[3 * b + 2];
      const errorBand = Math.max(0, Math.min(errorBands - 1, errorBands + Math.floor(Math.log2(Math.max(0, error) / threshold))));
      const lengthBand = Math.max(0, Math.min(lengthBands - 1, lengthBands + Math.floor(Math.log2(x * x + y * y + z * z) / 2)));
      const rank = errorBand * lengthBands + lengthBand;
      edges[i] = buckets[rank];
      buckets[rank] = i;
    }
  }

  function tryCollapse(i, threshold) {
    const a = faces[i], b = faces[next(i)];
    if (a >= b || locked[a] || locked[b] || frozen[a] || frozen[b]) return 0;
    if (edgePoint(positions, quadrics, a, b, point) > threshold || !canCollapse(a, b)) return 0;
    replacement[b] = a;
    freezeNeighbors(a);
    freezeNeighbors(b);
    positions.set(point, 3 * a);
    for (let j = 0; j < quadricSize; j++) quadrics[a * quadricSize + j] += quadrics[b * quadricSize + j];
    return 6;
  }

  const target = targetTriangles * 3;
  let threshold = 1e-12;
  buildLinks();
  lockBoundaryVertices();
  while (indices > target && threshold <= 1) {
    frozen.fill(0);
    replacement.fill(-1);
    let remaining = indices;
    if (checkShape) {
      rankEdges(threshold);
      for (const head of buckets) {
        for (let i = head; i !== -1 && remaining > target; i = edges[i]) remaining -= tryCollapse(i, threshold);
        if (remaining <= target) break;
      }
    } else {
      for (let i = 0; i < indices && remaining > target; i++) remaining -= tryCollapse(i, threshold);
    }
    if (remaining < indices) {
      let end = 0;
      for (let i = 0; i < indices; i += 3) {
        const va = faces[i], vb = faces[i + 1], vc = faces[i + 2];
        const a = replacement[va] < 0 ? va : replacement[va];
        const b = replacement[vb] < 0 ? vb : replacement[vb];
        const c = replacement[vc] < 0 ? vc : replacement[vc];
        if (a === b || b === c || a === c) continue;
        faces[end++] = a;
        faces[end++] = b;
        faces[end++] = c;
      }
      if (indices - end < indices * 0.015) threshold *= 8;
      indices = end;
      if (indices > target) buildLinks();
    } else threshold *= 8;
  }
  if (indices === originalCount) return mesh;

  replacement.fill(-1);
  let used = 0;
  for (let i = 0; i < indices; i++) {
    const vertex = faces[i];
    if (replacement[vertex] < 0) replacement[vertex] = used++;
    faces[i] = replacement[vertex];
  }
  const compactPositions = new Float64Array(3 * used);
  for (let vertex = 0; vertex < vertices; vertex++) {
    const id = replacement[vertex];
    if (id < 0) continue;
    for (let j = 0; j < 3; j++) {
      const index = 3 * vertex + j;
      compactPositions[3 * id + j] = locked[vertex] ? mesh.positions[index] : positions[index] * mesh.size;
    }
  }
  return { center: mesh.center, size: mesh.size, faces: faces.slice(0, indices), positions: compactPositions };
}
