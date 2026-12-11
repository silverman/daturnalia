import { add, sub, mul, dot, cross, norm, unit } from "./math.js";
import { vertex } from "./mesh.js";
import { fitFrustumModel, frustumResidual } from "./frustum.js";

function centroid(points) {
  let point = [0, 0, 0];
  for (const p of points) point = add(point, p);
  return mul(point, 1 / points.length);
}

function scatterMatrix(points, point) {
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
  return covariance;
}

function eigenFrame(covariance) {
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
  return {
    scale, values: order.map((i) => eigenvalues[i]),
    directions: order.map((i) => unit(vectors.map((row) => row[i]))),
  };
}

function principalFrame(points) {
  const point = centroid(points);
  return { point, ...eigenFrame(scatterMatrix(points, point)) };
}

function leastSquares(points, type) {
  const { point, scale, values, directions } = principalFrame(points);
  if (type === "line") {
    if (scale <= 0) throw new Error("Select at least two distinct vertices to fit a line.");
    return { direction: directions[2], point };
  }
  if (values[1] <= scale * 1e-12) throw new Error("The selected vertices do not span a plane.");
  return { direction: directions[0], point };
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

function residualsFrom(model, type) {
  const { point, direction } = model;
  if (type === "frustum") {
    const distance = frustumResidual(model);
    return (p) => distance(p) ** 2;
  }
  if (type === "line") {
    return (p) => {
      const perpendicular = cross(sub(p, point), direction);
      return dot(perpendicular, perpendicular);
    };
  }
  const offset = dot(point, direction);
  return (p) => (dot(p, direction) - offset) ** 2;
}

function trimmedSubset(points, model, keep, type) {
  const residual = residualsFrom(model, type);
  const distances = Float64Array.from(points, residual).sort();
  const cutoff = distances[keep - 1];
  let ties = 0;
  for (let i = keep - 1; i >= 0 && distances[i] === cutoff; i--) ties++;
  return points.filter((p) => {
    const distance = residual(p);
    return distance < cutoff || (distance === cutoff && ties-- > 0);
  });
}

function sampledDirection(points, type) {
  const [a, b, c] = points;
  const span = sub(b, a);
  if (type === "line") return norm(span) > 0 ? unit(span) : null;
  const side = sub(c, a);
  const normal = cross(span, side);
  return norm(normal) > 1e-12 * norm(span) * norm(side) ? unit(normal) : null;
}

function initialTrimmedModel(points, keep, type, minimum) {
  const random = randomGenerator();
  const count = Math.min(4096, points.length);
  const sample = Array.from({ length: count }, (_, i) =>
    points[Math.floor((i + random()) * points.length / count)]);
  const retained = Math.max(minimum, Math.ceil(count * keep / points.length));
  let best = null;
  for (let iteration = 0; iteration < 220; iteration++) {
    const trial = Array.from({ length: minimum }, () => sample[Math.floor(random() * count)]);
    const direction = sampledDirection(trial, type);
    if (!direction) continue;
    const model = { point: trial[0], direction };
    const distances = Float64Array.from(sample, residualsFrom(model, type)).sort();
    let error = 0;
    for (let i = 0; i < retained; i++) error += distances[i];
    if (!best || error < best.error) best = { ...model, error };
  }
  return best ?? leastSquares(points, type);
}

function validateOutliers(outlierPercent) {
  if (!Number.isFinite(outlierPercent) || outlierPercent < 0 || outlierPercent > 49) {
    throw new Error("Enter an outlier percentage from 0 to 49.");
  }
}

function regionPoints(mesh, region, vertices, visitFace) {
  const unique = new Set(vertices);
  for (const face of region) {
    const a = mesh.faces[face * 3], b = mesh.faces[face * 3 + 1], c = mesh.faces[face * 3 + 2];
    unique.add(a).add(b).add(c);
    visitFace?.(a, b, c);
  }
  return Array.from(unique, (i) => vertex(mesh, i));
}

function retainedCount(points, percent, minimum) {
  return Math.max(minimum, points.length - Math.floor(points.length * percent / 100));
}

function fitGeometry(mesh, region, vertices, type, outlierPercent, cylinder = false) {
  validateOutliers(outlierPercent);
  let faceNormal = [0, 0, 0];
  const normals = [];
  const random = randomGenerator();
  let faceCount = 0;
  const points = regionPoints(mesh, region, vertices, type === "line" ? undefined : (a, b, c) => {
    if (type === "plane") {
      const p = vertex(mesh, a);
      faceNormal = add(faceNormal, cross(sub(vertex(mesh, b), p), sub(vertex(mesh, c), p)));
    }
    if (type === "frustum") {
      const slot = faceCount < 1024 ? faceCount : Math.floor(random() * (faceCount + 1));
      faceCount++;
      if (slot < 1024) {
        const p = vertex(mesh, a);
        normals[slot] = unit(cross(sub(vertex(mesh, b), p), sub(vertex(mesh, c), p)));
      }
    }
  });
  const name = cylinder ? "cylinder" : type;
  const minimum = { line: 2, plane: 3, cylinder: 5, frustum: 6 }[name];
  if (points.length < minimum) throw new Error("Select at least " + minimum + " distinct vertices to fit a " + name + ".");
  const keep = retainedCount(points, outlierPercent, minimum);
  if (type === "frustum") {
    const normalDirection = normals.length >= 3 ? principalFrame(normals).directions[0] : null;
    return fitFrustumModel(points, principalFrame(points), normalDirection, cylinder, keep,
      (samples, model, retain) => trimmedSubset(samples, model, retain, type));
  }
  let inliers = points;
  let model;
  if (keep < points.length) {
    // Approximate least trimmed squares with sampled models and trimmed refits.
    model = initialTrimmedModel(points, keep, type, minimum);
    for (let i = 0; i < 3; i++) {
      inliers = trimmedSubset(points, model, keep, type);
      model = leastSquares(inliers, type);
    }
  } else {
    model = leastSquares(points, type);
  }
  if (type === "plane" && dot(model.direction, faceNormal) < 0) model.direction = mul(model.direction, -1);
  if (type === "line" && points.length === 2 && dot(model.direction, sub(points[1], points[0])) < 0) {
    model.direction = mul(model.direction, -1);
  }
  return summarizeFit(model, type, points, inliers);
}

function summarizeFit(model, type, points, inliers) {
  const residual = residualsFrom(model, type);
  let squared = 0, max = 0, radius = 0;
  const range = [Infinity, -Infinity];
  for (const p of inliers) {
    const delta = sub(p, model.point);
    const error = residual(p);
    squared += error;
    max = Math.max(max, error);
    radius = Math.max(radius, norm(delta));
    if (type === "line") {
      const position = dot(delta, model.direction);
      range[0] = Math.min(range[0], position);
      range[1] = Math.max(range[1], position);
    }
  }
  return {
    ...model, type, rms: Math.sqrt(squared / inliers.length), max: Math.sqrt(max), radius,
    inliers: inliers.length, vertices: points.length,
    ...(type === "line" && { range }),
  };
}

function jointPlaneModel(groups) {
  const points = groups.map(centroid);
  const scatters = groups.map((group, i) => scatterMatrix(group, points[i]));
  for (const [i, matrix] of scatters.entries()) {
    const { scale, values } = eigenFrame(matrix.map((row) => row.slice()));
    if (values[1] <= scale * 1e-12) throw new Error("Group " + (i === 0 ? "A" : "B") + " does not span a plane.");
  }
  // Center each group on its own centroid before pooling the covariance.
  // This removes the spacing from the direction fit and solves for both offsets together.
  const pooled = scatters[0].map((row, i) => row.map((value, j) => value + scatters[1][i][j]));
  const { directions: [normal] } = eigenFrame(pooled);
  const signed = dot(normal, sub(points[1], points[0]));
  const direction = signed < 0 ? mul(normal, -1) : normal;
  return { distance: Math.abs(signed), planes: points.map((point) => ({ point, direction })) };
}

function initialJointPlaneModel(groups, keep) {
  const random = randomGenerator();
  const samples = groups.map((group) => {
    const count = Math.min(2048, group.length);
    return Array.from({ length: count }, (_, i) => group[Math.floor((i + random()) * group.length / count)]);
  });
  const retained = samples.map((sample, i) => Math.max(3, Math.ceil(sample.length * keep[i] / groups[i].length)));
  let best;
  for (let i = 0; i < 160; i++) {
    const sample = samples[i % 2];
    const trial = Array.from({ length: 3 }, () => sample[Math.floor(random() * sample.length)]);
    const direction = sampledDirection(trial, "plane");
    if (!direction) continue;
    let error = 0;
    const planes = samples.map((side, j) => {
      const projection = Float64Array.from(side, (p) => dot(p, direction)).sort();
      const mid = Math.floor(projection.length / 2);
      const offset = (projection[mid] + projection[Math.floor((projection.length - 1) / 2)]) / 2;
      const residuals = projection.map((value) => (value - offset) ** 2).sort();
      let squared = 0;
      for (let k = 0; k < retained[j]; k++) squared += residuals[k];
      error += squared * groups[j].length / side.length;
      return { direction, point: mul(direction, offset) };
    });
    if (!best || error < best.error) best = { planes, error };
  }
  return best ?? jointPlaneModel(groups);
}

export function fitParallelPlanes(mesh, selections, outlierPercent = 0) {
  validateOutliers(outlierPercent);
  const groups = selections.map(({ region, vertices }) => regionPoints(mesh, region, vertices));
  for (const [i, points] of groups.entries()) {
    if (points.length < 3) throw new Error("Group " + (i === 0 ? "A" : "B") + " needs at least three distinct vertices.");
  }
  const keep = groups.map((points) => retainedCount(points, outlierPercent, 3));
  let retained = groups;
  let model = jointPlaneModel(groups);
  if (keep.some((n, i) => n < groups[i].length)) {
    model = initialJointPlaneModel(groups, keep);
    for (let i = 0; i < 3; i++) {
      retained = groups.map((points, j) => trimmedSubset(points, model.planes[j], keep[j], "plane"));
      model = jointPlaneModel(retained);
    }
  }
  return {
    distance: model.distance,
    planes: model.planes.map((plane, i) => summarizeFit(plane, "plane", groups[i], retained[i])),
  };
}

export function fitPlane(mesh, region, outlierPercent = 0, vertices = []) {
  return fitGeometry(mesh, region, vertices, "plane", outlierPercent);
}

export function fitLine(mesh, region, outlierPercent = 0, vertices = []) {
  return fitGeometry(mesh, region, vertices, "line", outlierPercent);
}

export function fitFrustum(mesh, region, outlierPercent = 0, vertices = [], cylinder = false) {
  return fitGeometry(mesh, region, vertices, "frustum", outlierPercent, cylinder);
}
