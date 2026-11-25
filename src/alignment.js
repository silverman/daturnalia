import {
  add, sub, mul, dot, cross, norm, unit, clamp, axis, identity,
  rotate, rotationAxis, combine, turnToward, worldPoint,
} from "./math.js";

export function planeIntersection(a, b) {
  const line = cross(a.direction, b.direction);
  const length = norm(line);
  if (length < 1e-6) throw new Error("These planes are too close to parallel to define a stable intersection.");
  const direction = mul(line, 1 / length);
  const point = mul(add(
    mul(cross(b.direction, direction), dot(a.direction, a.point)),
    mul(cross(direction, a.direction), dot(b.direction, b.point)),
  ), 1 / length);
  return { direction, point, type: "line" };
}

function alignmentRotation(direction, target, locks) {
  if (!locks.length) return turnToward(direction, dot(direction, target) < 0 ? mul(target, -1) : target);
  const fixed = locks[0].direction;
  if (locks.some(({ direction }) => norm(cross(fixed, direction)) > 1e-10)) return identity();

  // With one fixed direction the only allowable rotation is around that direction.
  const from = sub(direction, mul(fixed, dot(fixed, direction)));
  const toward = sub(target, mul(fixed, dot(fixed, target)));
  if (norm(from) * norm(toward) < 1e-14) return identity();
  const angle = Math.atan2(dot(fixed, cross(from, toward)), dot(from, toward));
  const opposite = angle > 0 ? angle - Math.PI : angle + Math.PI;
  const forwardScore = Math.abs(dot(rotate(direction, rotationAxis(fixed, angle)), target));
  const oppositeScore = Math.abs(dot(rotate(direction, rotationAxis(fixed, opposite)), target));
  const best = Math.abs(forwardScore - oppositeScore) < 1e-12
    ? (Math.abs(angle) <= Math.abs(opposite) ? angle : opposite)
    : (forwardScore > oppositeScore ? angle : opposite);
  return rotationAxis(fixed, best);
}

export function align(pose, locks, feature, axisIndex, place) {
  const target = axis(axisIndex);
  const correction = alignmentRotation(rotate(feature.direction, pose.q), target, locks);
  const next = { q: combine(correction, pose.q), t: pose.t.slice() };
  const requested = place ? (feature.type === "line"
    ? [0, 1, 2].filter((i) => i !== axisIndex)
    : [axisIndex]) : [];
  const fixed = locks.flatMap((lock) => lock.coordinates);
  const occupied = new Set(fixed.map(({ index }) => index));
  for (const { index, point, value } of fixed) {
    next.t[index] = value - rotate(point, next.q)[index];
  }
  const anchor = rotate(feature.point, next.q);
  const coordinates = [];
  for (const index of requested) {
    if (occupied.has(index)) continue;
    next.t[index] = -anchor[index];
    coordinates.push({ index, point: feature.point, value: 0 });
  }
  const direction = unit(rotate(feature.direction, next.q));
  const landed = worldPoint(next, feature.point);
  return {
    pose: next, direction, coordinates,
    angle: Math.acos(clamp(Math.abs(dot(direction, target)), 0, 1)) * 180 / Math.PI,
    offset: Math.hypot(...requested.map((index) => landed[index])),
    blockedCoordinates: requested.filter((index) => occupied.has(index)),
  };
}
