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

function meanPoint(references) {
  return mul(references.reduce((sum, reference) => add(sum, reference.point), [0, 0, 0]), 1 / references.length);
}

function orientedDirection(direction, reference) {
  return mul(unit(direction), dot(direction, reference) < 0 ? -1 : 1);
}

export function meanPlane(planes) {
  if (planes.length < 2) throw new Error("Select at least two planes.");
  const center = meanPoint(planes);
  const reference = planes[0].direction;
  let normal = [0, 0, 0];
  let offset = 0;
  for (const plane of planes) {
    const oriented = orientedDirection(plane.direction, reference);
    normal = add(normal, oriented);
    offset += dot(oriented, sub(plane.point, center));
  }
  // Average the signed plane equations, then normalize the normal and offset together.
  const length = norm(normal);
  const direction = mul(normal, 1 / length);
  const point = add(center, mul(direction, offset / length));
  let radius = 0;
  for (const plane of planes) {
    const lateral = norm(cross(direction, sub(plane.point, point)));
    radius = Math.max(radius, (plane.radius ?? 0) + lateral);
  }
  return { type: "plane", direction, point, radius };
}

export function meanLine(lines) {
  if (lines.length < 2) throw new Error("Select at least two lines or axes.");
  const center = meanPoint(lines);
  const reference = lines[0].direction;
  let directionSum = [0, 0, 0];
  let momentSum = [0, 0, 0];
  for (const line of lines) {
    const direction = orientedDirection(line.direction, reference);
    directionSum = add(directionSum, direction);
    momentSum = add(momentSum, cross(sub(line.point, center), direction));
  }
  // The moment is invariant when the stored point moves along its line.
  const offset = mul(cross(directionSum, momentSum), 1 / dot(directionSum, directionSum));
  return { type: "line", direction: unit(directionSum), point: add(center, offset) };
}

export function referenceParameters(reference, pose) {
  const direction = rotate(reference.direction, pose.q);
  const point = worldPoint(pose, reference.point);
  if (reference.type === "plane") return [["point on plane", point], ["unit normal", direction]];

  const at = (distance) => add(point, mul(direction, distance));
  if (reference.type === "line") {
    const parameters = [["point on line", point], ["unit direction", direction]];
    if (reference.range) {
      const [start, end] = reference.range;
      parameters.push(["start point", at(start)], ["end point", at(end)]);
    }
    return parameters;
  }

  const [start, end] = reference.range;
  const centers = [["end 1 center", at(start)], ["end 2 center", at(end)]];
  const axisDirection = ["axis direction", direction];
  if (reference.cylinder) {
    return [...centers, ["radius", reference.radius], axisDirection];
  }
  const radius = (distance) => Math.max(0, reference.radius + reference.slope * distance);
  return [centers[0], ["end 1 radius", radius(start)], centers[1], ["end 2 radius", radius(end)], axisDirection];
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

function preserveCoordinates(pose, coordinates) {
  for (const { index, point, value } of coordinates) {
    pose.t[index] = value - rotate(point, pose.q)[index];
  }
}

export function axisResidual(direction, axisIndex) {
  return Math.acos(clamp(Math.abs(direction[axisIndex]), 0, 1)) * 180 / Math.PI;
}

export function centerOnAxes(pose, point, indices) {
  const landed = worldPoint(pose, point);
  const next = { q: pose.q.slice(), t: pose.t.slice() };
  for (const index of new Set(indices)) next.t[index] -= landed[index];
  return { pose: next, point: landed };
}

export function align(pose, locks, feature, axisIndex, place) {
  const target = axis(axisIndex);
  const correction = alignmentRotation(rotate(feature.direction, pose.q), target, locks);
  const next = { q: combine(correction, pose.q), t: pose.t.slice() };
  const requested = place ? (feature.type !== "plane"
    ? [0, 1, 2].filter((i) => i !== axisIndex)
    : [axisIndex]) : [];
  const fixed = locks.flatMap((lock) => lock.coordinates);
  const occupied = new Set(fixed.map(({ index }) => index));
  preserveCoordinates(next, fixed);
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
    angle: axisResidual(direction, axisIndex),
    offset: Math.hypot(...requested.map((index) => landed[index])),
    blockedCoordinates: requested.filter((index) => occupied.has(index)),
  };
}

export function flipAlignment(pose, locks, selected) {
  const others = locks.filter((lock) => lock !== selected);
  const pivot = others[0]?.direction;
  // A nontrivial rotation can fix directions only along its rotation axis.
  if (pivot && others.some(({ direction }) => norm(cross(pivot, direction)) > 1e-10)) {
    throw new Error("Two other locked directions fix the rotation. Unlock one to flip this alignment.");
  }
  const correction = pivot
    ? rotationAxis(unit(pivot), Math.PI)
    : turnToward(selected.direction, mul(selected.direction, -1));
  const direction = unit(rotate(selected.direction, correction));
  const target = axis(selected.axis);
  const before = dot(selected.direction, target);
  const after = dot(direction, target);
  if (Math.abs(before) < 1e-10 || Math.abs(after) < 1e-10 || Math.sign(before) === Math.sign(after)) {
    throw new Error("The other locks prevent this alignment from reversing. Unlock a conflicting alignment to flip it.");
  }

  const anchor = selected.point ?? selected.coordinates[0]?.point ?? [0, 0, 0];
  const q = combine(correction, pose.q);
  const next = { q, t: sub(worldPoint(pose, anchor), rotate(anchor, q)) };
  preserveCoordinates(next, locks.flatMap((lock) => lock.coordinates));
  return {
    pose: next,
    locks: locks.map((lock) => lock === selected ? { ...lock, direction } : lock),
    angle: axisResidual(direction, selected.axis),
  };
}
