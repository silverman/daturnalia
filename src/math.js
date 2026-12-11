export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (v, scalar) => [v[0] * scalar, v[1] * scalar, v[2] * scalar];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];
export const norm = (v) => Math.hypot(...v);
export const unit = (v) => mul(v, 1 / (norm(v) || 1));
export const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
export const axis = (i) => [Number(i === 0), Number(i === 1), Number(i === 2)];
export const identity = () => [0, 0, 0, 1];
export const conjugate = ([x, y, z, w]) => [-x, -y, -z, w];

export function perpendicularBasis(direction) {
  const u = unit(cross(direction, Math.abs(direction[2]) < 0.8 ? axis(2) : axis(1)));
  return [u, cross(direction, u)];
}

export function rotate(v, q) {
  const twice = mul(cross(q, v), 2);
  return add(add(v, mul(twice, q[3])), cross(q, twice));
}

export function rotationAxis(direction, angle) {
  return [...mul(direction, Math.sin(angle / 2)), Math.cos(angle / 2)];
}

export function combine(a, b) {
  const xyz = add(cross(a, b), add(mul(a, b[3]), mul(b, a[3])));
  const w = a[3] * b[3] - dot(a, b);
  const length = Math.hypot(...xyz, w);
  return [...mul(xyz, 1 / length), w / length];
}

export function turnToward(from, to) {
  const turn = cross(from, to);
  const sine = norm(turn);
  if (sine > 1e-12) return rotationAxis(mul(turn, 1 / sine), Math.atan2(sine, dot(from, to)));
  if (dot(from, to) >= 0) return identity();
  const other = Math.abs(from[0]) < 0.8 ? axis(0) : axis(1);
  return rotationAxis(unit(cross(from, other)), Math.PI);
}

export const worldPoint = (pose, point) => add(rotate(point, pose.q), pose.t);

export function bounds(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const d = i % 3;
    min[d] = Math.min(min[d], positions[i]);
    max[d] = Math.max(max[d], positions[i]);
  }
  return { min, max, center: add(min, mul(sub(max, min), 0.5)), size: norm(sub(max, min)) };
}
