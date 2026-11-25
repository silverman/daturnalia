import { add, sub, mul, dot, cross, norm, unit } from "./math.js";
import { vertex } from "./mesh.js";

function leastSquares(points) {
  let point = [0, 0, 0];
  for (const p of points) point = add(point, p);
  point = mul(point, 1 / points.length);
  const covariance = Array.from({ length: 3 }, () => [0, 0, 0]);
  for (const p of points) {
    const v = sub(p, point);
    for (let i = 0; i < 3; i++) {
      for (let j = i; j < 3; j++) covariance[i][j] += v[i] * v[j];
    }
  }
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < i; j++) covariance[i][j] = covariance[j][i];
  }
  // Jacobi diagonalization of the symmetric 3×3 covariance matrix.
  const vectors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const scale = Math.max(...covariance.map((row, i) => row[i]));
  for (let step = 0; step < 30; step++) {
    let p = 0, q = 1;
    for (const [i, j] of [[0, 2], [1, 2]]) {
      if (Math.abs(covariance[i][j]) > Math.abs(covariance[p][q])) [p, q] = [i, j];
    }
    const off = covariance[p][q];
    if (Math.abs(off) <= scale * 1e-15) break;
    const a = covariance[p][p], b = covariance[q][q];
    const angle = 0.5 * Math.atan2(2 * off, b - a);
    const c = Math.cos(angle), s = Math.sin(angle);
    for (let k = 0; k < 3; k++) {
      if (k !== p && k !== q) {
        const x = covariance[p][k], y = covariance[q][k];
        covariance[p][k] = covariance[k][p] = c * x - s * y;
        covariance[q][k] = covariance[k][q] = s * x + c * y;
      }
      const x = vectors[k][p], y = vectors[k][q];
      vectors[k][p] = c * x - s * y;
      vectors[k][q] = s * x + c * y;
    }
    covariance[p][p] = c * c * a - 2 * s * c * off + s * s * b;
    covariance[q][q] = s * s * a + 2 * s * c * off + c * c * b;
    covariance[p][q] = covariance[q][p] = 0;
  }
  const eigenvalues = covariance.map((row, i) => row[i]);
  const order = [0, 1, 2].sort((a, b) => eigenvalues[a] - eigenvalues[b]);
  if (eigenvalues[order[1]] <= scale * 1e-12) throw new Error("The selected vertices do not span a plane.");
  return { direction: unit(vectors.map((row) => row[order[0]])), point };
}

function randomGenerator() {
  let state = 0x128497b7;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function ransac(points, tolerance) {
  const random = randomGenerator();
  const count = Math.min(4096, points.length);
  const sample = Array.from({ length: count }, (_, i) =>
    points[Math.floor((i + random()) * points.length / count)]);
  let best = null;
  for (let iteration = 0; iteration < 220; iteration++) {
    const [a, b, c] = Array.from({ length: 3 }, () => sample[Math.floor(random() * count)]);
    const normal = cross(sub(b, a), sub(c, a));
    if (norm(normal) <= 1e-12 * norm(sub(b, a)) * norm(sub(c, a))) continue;
    const direction = unit(normal);
    const d = dot(a, direction);
    let votes = 0, error = 0;
    for (const p of sample) {
      const distance = Math.abs(dot(p, direction) - d);
      if (distance <= tolerance) {
        votes++;
        error += distance * distance;
      }
    }
    if (!best || votes > best.votes || (votes === best.votes && error < best.error)) {
      best = { direction, point: a, votes, error };
    }
  }
  if (!best || best.votes < 3) throw new Error("RANSAC found too few inliers. Increase the distance tolerance.");
  return best;
}

export function fitPlane(mesh, region, tolerance = null) {
  const unique = new Set();
  let faceNormal = [0, 0, 0];
  for (const face of region) {
    const a = mesh.faces[face * 3], b = mesh.faces[face * 3 + 1], c = mesh.faces[face * 3 + 2];
    unique.add(a).add(b).add(c);
    const p = vertex(mesh, a);
    faceNormal = add(faceNormal, cross(sub(vertex(mesh, b), p), sub(vertex(mesh, c), p)));
  }
  const points = Array.from(unique, (i) => vertex(mesh, i));
  if (points.length < 3) throw new Error("Select a patch containing at least three vertices.");
  let inliers = points;
  let plane;
  if (tolerance !== null) {
    if (!Number.isFinite(tolerance) || tolerance <= 0) throw new Error("Enter a positive outlier distance.");
    const within = (fit) => points.filter((p) => Math.abs(dot(sub(p, fit.point), fit.direction)) <= tolerance);
    inliers = within(ransac(points, tolerance));
    if (inliers.length < 3) throw new Error("RANSAC found too few inliers. Increase the distance tolerance.");
    const refined = within(leastSquares(inliers));
    if (refined.length >= 3) inliers = refined;
  }
  plane = leastSquares(inliers);
  if (dot(plane.direction, faceNormal) < 0) plane.direction = mul(plane.direction, -1);
  let squared = 0, max = 0, radius = 0;
  for (const p of inliers) {
    const delta = sub(p, plane.point);
    const distance = Math.abs(dot(delta, plane.direction));
    squared += distance * distance;
    max = Math.max(max, distance);
    radius = Math.max(radius, norm(delta));
  }
  return { ...plane, type: "plane", rms: Math.sqrt(squared / inliers.length), max, radius,
    inliers: inliers.length, vertices: points.length };
}
