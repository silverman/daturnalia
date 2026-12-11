import { add, sub, mul, dot, cross, norm, unit, perpendicularBasis } from "./math.js";

function solve(matrix, rhs) {
  const rows = matrix.map((row, i) => [...row, rhs[i]]);
  const size = rows.length;
  const scale = Math.max(...matrix.map((row, i) => Math.abs(row[i])));
  for (let i = 0; i < size; i++) {
    let pivot = i;
    for (let j = i + 1; j < size; j++) {
      if (Math.abs(rows[j][i]) > Math.abs(rows[pivot][i])) pivot = j;
    }
    if (Math.abs(rows[pivot][i]) <= scale * 1e-12) return null;
    [rows[i], rows[pivot]] = [rows[pivot], rows[i]];
    const divisor = rows[i][i];
    for (let k = i; k <= size; k++) rows[i][k] /= divisor;
    for (let j = 0; j < size; j++) {
      if (j === i) continue;
      const factor = rows[j][i];
      for (let k = i; k <= size; k++) rows[j][k] -= factor * rows[i][k];
    }
  }
  return rows.map((row) => row[size]);
}

function normalEquations(size) {
  const matrix = Array.from({ length: size }, () => new Float64Array(size));
  const rhs = new Float64Array(size);
  return {
    matrix, rhs,
    accumulate(row, value) {
      for (let i = 0; i < size; i++) {
        rhs[i] += row[i] * value;
        for (let j = 0; j <= i; j++) matrix[i][j] += row[i] * row[j];
      }
    },
    system(damping = 0) {
      return matrix.map((row, i) => {
        const symmetric = row.map((value, j) => i < j ? matrix[j][i] : value);
        symmetric[i] = row[i] * (1 + damping) + damping * 1e-8;
        return symmetric;
      });
    },
  };
}

export function frustumResidual({ point, direction, radius, slope }) {
  const scale = Math.hypot(1, slope);
  return (p) => {
    const delta = sub(p, point);
    const z = dot(delta, direction);
    const radial = norm(cross(delta, direction));
    return (radial - radius - slope * z) / scale;
  };
}

function projectedSeed(points, direction, cylinder) {
  const [u, v] = perpendicularBasis(direction);
  // Expanding the squared radial equation gives a linear seed for the axis offset.
  const equations = normalEquations(cylinder ? 3 : 5);
  for (const p of points) {
    const x = dot(p, u), y = dot(p, v), z = dot(p, direction);
    equations.accumulate([2 * x, 2 * y, 1, z, z * z], x * x + y * y);
  }
  const solution = solve(equations.system(), equations.rhs);
  const [x, y] = solution ?? [0, 0];
  const point = add(mul(u, x), mul(v, y));
  const profile = normalEquations(cylinder ? 1 : 2);
  for (const p of points) profile.accumulate([1, dot(p, direction)], norm(cross(sub(p, point), direction)));
  const [radius, slope = 0] = solve(profile.system(), profile.rhs) ?? [1, 0];
  return { point, direction, radius, slope };
}

function objective(points, model) {
  const distance = frustumResidual(model);
  let sum = 0;
  for (const p of points) sum += distance(p) ** 2;
  return sum;
}

function refine(points, model, cylinder, steps) {
  let error = objective(points, model);
  let damping = 0.001;
  for (let i = 0; i < steps && error > points.length * 1e-26; i++) {
    const { point, direction, radius, slope } = model;
    const [u, v] = perpendicularBasis(direction);
    const scale = Math.hypot(1, slope);
    const equations = normalEquations(cylinder ? 5 : 6);
    for (const p of points) {
      const diff = sub(p, point);
      const x = dot(diff, u), y = dot(diff, v), z = dot(diff, direction);
      const radial = Math.hypot(x, y);
      const inverse = radial > 1e-12 ? 1 / radial : 0;
      const residual = (radial - radius - slope * z) / scale;
      const tilt = (-z * inverse - slope) / scale;
      equations.accumulate([
        -x * inverse / scale, -y * inverse / scale, x * tilt, y * tilt, -1 / scale,
        -z / scale - residual * slope / (scale * scale),
      ], -residual);
    }
    let improved = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      const step = solve(equations.system(damping), equations.rhs);
      if (!step) break;
      const [x, y, tiltX, tiltY, deltaRadius, deltaSlope = 0] = step;
      const nextDirection = unit(add(direction, add(mul(u, tiltX), mul(v, tiltY))));
      const translated = add(point, add(mul(u, x), mul(v, y)));
      const axial = dot(translated, nextDirection);
      const nextSlope = slope + deltaSlope;
      const next = {
        point: sub(translated, mul(nextDirection, axial)), direction: nextDirection,
        radius: radius + deltaRadius - nextSlope * axial, slope: nextSlope,
      };
      const nextError = objective(points, next);
      if (nextError < error) {
        model = next;
        improved = nextError < error * (1 - 1e-10);
        error = nextError;
        damping = Math.max(1e-9, damping / 3);
        break;
      }
      damping *= 10;
    }
    if (!improved) break;
  }
  return model;
}

function span(points, model) {
  let min = Infinity, max = -Infinity;
  for (const p of points) {
    const z = dot(sub(p, model.point), model.direction);
    min = Math.min(min, z);
    max = Math.max(max, z);
  }
  return [min, max];
}

export function fitFrustumModel(points, frame, normalDirection, cylinder, keep, trim) {
  const { point: center, directions, values } = frame;
  const scale = Math.sqrt(values[2] / points.length);
  if (!(scale > 0) || values[0] <= values[2] * 1e-10) {
    throw new Error("Select a curved side surface with both angular and axial span.");
  }
  // These vertex copies belong to the fit. Normalize them in place for large selections.
  for (const p of points) {
    for (let i = 0; i < 3; i++) p[i] = (p[i] - center[i]) / scale;
  }
  const count = Math.min(2048, points.length);
  const sample = Array.from({ length: count }, (_, i) => points[Math.floor((i + 0.5) * points.length / count)]);
  const retain = Math.ceil(count * keep / points.length);
  const seeds = normalDirection ? [normalDirection, ...directions] : directions;
  let best = null;
  let bestError = Infinity;
  for (const direction of seeds) {
    let model = refine(sample, projectedSeed(sample, direction, cylinder), cylinder, 35);
    const inliers = retain < count ? trim(sample, model, retain) : sample;
    if (inliers !== sample) model = refine(inliers, model, cylinder, 24);
    const range = span(inliers, model);
    const error = objective(inliers, model);
    if (range.some((z) => model.radius + model.slope * z < -1e-8)) continue;
    if (error < bestError) {
      best = model;
      bestError = error;
    }
  }
  if (!best) throw new Error("Could not fit a frustum to this selection. Select its curved side surface.");

  let inliers = points;
  const passes = keep < points.length ? 3 : 1;
  for (let i = 0; i < passes; i++) {
    if (keep < points.length) inliers = trim(points, best, keep);
    best = refine(inliers, best, cylinder, 12);
  }
  const range = span(inliers, best);
  if (range[1] - range[0] <= 1e-8 || range.some((z) => best.radius + best.slope * z < -1e-8)) {
    throw new Error("The selected surface does not define a usable frustum.");
  }
  const residual = frustumResidual(best);
  let squared = 0, max = 0;
  for (const p of inliers) {
    const distance = Math.abs(residual(p));
    squared += distance * distance;
    max = Math.max(max, distance);
  }
  return {
    type: "frustum", point: add(center, mul(best.point, scale)), direction: best.direction,
    radius: best.radius * scale, slope: best.slope, range: range.map((z) => z * scale), cylinder,
    rms: Math.sqrt(squared / inliers.length) * scale, max: max * scale,
    inliers: inliers.length, vertices: points.length,
  };
}
