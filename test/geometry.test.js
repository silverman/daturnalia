import assert from "node:assert/strict";
import { test } from "node:test";
import { align, axisResidual, centerOnAxes, flipAlignment, meanLine, meanPlane, planeIntersection, referenceParameters } from "../src/alignment.js";
import { fitFrustum, fitLine, fitParallelPlanes, fitPlane } from "../src/fit.js";
import { add, cross, dot, identity, mul, norm, perpendicularBasis, rotate, rotationAxis, sub, unit, worldPoint } from "../src/math.js";
import {
  appendPath, buildMesh, buildTopology, demoTriangles, exportSTL, readSTL, smallestSurfaceRegion,
  surfaceCentroid, surfaceRegion, unionFaces, vertex,
} from "../src/mesh.js";
import { buildPicker } from "../src/pick.js";
import { simplifyMesh } from "../src/simplify.js";
import { canvasColor } from "../src/viewport.js";

const near = (actual, expected, tolerance = 1e-8) =>
  assert.ok(Math.abs(actual - expected) < tolerance, actual + " ≠ " + expected);
const nearVector = (actual, expected) => near(norm(sub(actual, expected)), 0);
const plane = (direction, point) => ({ type: "plane", direction: unit(direction), point });

test("theme colors use canvas pixels rather than browser-specific fill style serialization", () => {
  let assigned;
  const context = {
    clearRect() {},
    fillRect() {},
    set fillStyle(value) { assigned = value; },
    get fillStyle() { return "rgb(29, 32, 33)"; },
    getImageData() { return { data: Uint8ClampedArray.of(29, 32, 33, 255) }; },
  };
  assert.deepEqual(canvasColor(context, "#1d2021"), [29 / 255, 32 / 255, 33 / 255]);
  assert.equal(assigned, "#1d2021");
});

test("surface centroid weights triangle centers by area", () => {
  const mesh = {
    positions: Float64Array.from([
      0, 0, 0, 2, 0, 0, 0, 2, 0,
      0, 0, 2, 1, 0, 2, 0, 1, 2,
    ]),
    faces: Uint32Array.from([0, 1, 2, 3, 4, 5]),
  };
  nearVector(surfaceCentroid(mesh), [0.6, 0.6, 0.4]);
});

test("surface centering translates only the selected world axes", () => {
  const pose = { q: rotationAxis([0, 0, 1], Math.PI / 2), t: [10, 20, 30] };
  const result = centerOnAxes(pose, [1, 2, 3], [0, 2]);
  nearVector(result.point, [8, 21, 33]);
  nearVector(worldPoint(result.pose, [1, 2, 3]), [0, 21, 0]);
  nearVector(result.pose.t, [2, 20, -3]);
  nearVector(rotate([1, 0, 0], result.pose.q), [0, 1, 0]);
});

test("axis residual reports exact and constrained alignment angles", () => {
  near(axisResidual([0, 0, -1], 2), 0);
  near(axisResidual(unit([1, 0, 1]), 2), 45);
});

test("a mean plane weights parallel source planes equally despite opposite normals", () => {
  const result = meanPlane([
    plane([0, 0, 1], [7, 6, 0]),
    plane([0, 0, -1], [1, 2, 2]),
    plane([0, 0, 1], [3, 4, 10]),
  ]);
  nearVector(result.direction, [0, 0, 1]);
  near(result.point[2], 4);
});

test("the mean of intersecting planes bisects them through their intersection", () => {
  const result = meanPlane([
    plane([0, 0, 1], [100, -7, 2]),
    plane([1, 0, 0], [4, 100, 33]),
  ]);
  nearVector(result.direction, unit([1, 0, 1]));
  near(dot(result.direction, sub([4, -15, 2], result.point)), 0);
  const aligned = align({ q: identity(), t: [0, 0, 0] }, [], result, 2, true);
  near(aligned.angle, 0);
  near(worldPoint(aligned.pose, result.point)[2], 0);
});

test("a plane pair fits one normal from within-group variation, with separate offsets", () => {
  const q = rotationAxis(unit([1, 1, 0]), 0.53);
  const patch = (width, height, xOffset, zOffset, slope) => [
    [-width, -height], [width, -height], [width, height], [-width, height],
  ].map(([x, y]) => rotate([x + xOffset, y, zOffset + slope * x], q));
  // Group A has four times the horizontal scatter, but opposite slopes.
  // This makes the summed cross terms cancel without averaging separate normals.
  const mesh = {
    positions: Float64Array.from([...patch(4, 3, 0, 0, 0.1), ...patch(2, 3, 60, 7, -0.4)].flat()),
    faces: Uint32Array.from([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
  };
  const groups = [{ region: [0, 1], vertices: [0, 2] }, { region: [2, 3], vertices: [5, 6] }];
  const result = fitParallelPlanes(mesh, groups);
  near(result.distance, 7);
  nearVector(result.planes[0].direction, rotate([0, 0, 1], q));
  nearVector(result.planes[1].direction, result.planes[0].direction);
  near(result.planes[0].rms, 0.4);
  near(result.planes[1].rms, 0.8);
  assert.deepEqual(result.planes.map(({ vertices }) => vertices), [4, 4]);
});

test("the joint plane fit trims outliers separately on each side", () => {
  const points = [1, 6].flatMap((z, i) => [
    ...Array.from({ length: 9 }, (_, j) => [j % 3, Math.floor(j / 3), z]),
    [13, 5, i === 0 ? 80 : -40],
  ]);
  const mesh = { positions: Float64Array.from(points.flat()) };
  const groups = [0, 10].map((start) => ({
    region: [], vertices: Array.from({ length: 10 }, (_, i) => start + i),
  }));
  const result = fitParallelPlanes(mesh, groups, 10);
  near(result.distance, 5);
  nearVector(result.planes[0].direction, [0, 0, 1]);
  assert.deepEqual(result.planes.map(({ inliers }) => inliers), [9, 9]);
  assert.throws(() => fitParallelPlanes(mesh, [groups[0], { region: [], vertices: [10, 11, 12] }]), /Group B does not span a plane/);
});

test("a mean line weights fitted lines and frustum and cylinder axes equally", () => {
  const result = meanLine([
    { type: "line", direction: [0, 0, 1], point: [1, 3, 30] },
    { type: "frustum", direction: [0, 0, -1], point: [4, 6, 0], range: [-3, 2] },
    { type: "frustum", cylinder: true, direction: [0, 0, 1], point: [7, 0, 60], range: [-1, 50] },
  ]);
  assert.equal(result.type, "line");
  nearVector(result.direction, [0, 0, 1]);
  near(result.point[0], 4);
  near(result.point[1], 3);
  const aligned = align({ q: identity(), t: [0, 0, 0] }, [], result, 2, true);
  near(aligned.angle, 0);
  near(norm(cross(worldPoint(aligned.pose, result.point), result.direction)), 0);
});

test("a mean line bisects intersecting lines through their intersection", () => {
  const intersection = [2, -5, 3];
  const result = meanLine([
    { direction: [1, 0, 0], point: add(intersection, [10, 0, 0]) },
    { direction: [0, 0, 1], point: add(intersection, [0, 0, -20]) },
  ]);
  nearVector(result.direction, unit([1, 0, 1]));
  near(norm(cross(sub(result.point, intersection), result.direction)), 0);
});

test("reference parameters use aligned coordinates and preserve frustum end radii", () => {
  const pose = { q: rotationAxis([0, 1, 0], Math.PI / 2), t: [10, 20, 30] };
  const reference = { type: "frustum", point: [1, 2, 3], direction: [0, 0, 1], range: [-1, 2], radius: 3, slope: 0.25 };
  const frustum = Object.fromEntries(referenceParameters(reference, pose));
  nearVector(frustum["end 1 center"], [12, 22, 29]);
  nearVector(frustum["end 2 center"], [15, 22, 29]);
  nearVector(frustum["axis direction"], [1, 0, 0]);
  near(frustum["end 1 radius"], 2.75);
  near(frustum["end 2 radius"], 3.5);

  const cylinder = Object.fromEntries(referenceParameters({ ...reference, cylinder: true, slope: 0 }, pose));
  nearVector(cylinder["end 2 center"], [15, 22, 29]);
  near(cylinder.radius, 3);

  const line = Object.fromEntries(referenceParameters({ ...reference, type: "line" }, pose));
  nearVector(line["start point"], [12, 22, 29]);
  nearVector(line["end point"], [15, 22, 29]);

  const surface = Object.fromEntries(referenceParameters({ ...reference, type: "plane" }, pose));
  nearVector(surface["point on plane"], [13, 22, 29]);
  nearVector(surface["unit normal"], [1, 0, 0]);
});

function plate(size, height = () => 0) {
  const soup = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = [x, y, height(x, y)];
      const b = [x + 1, y, height(x + 1, y)];
      const c = [x + 1, y + 1, height(x + 1, y + 1)];
      const d = [x, y + 1, height(x, y + 1)];
      soup.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  return buildTopology(buildMesh(Float64Array.from(soup)));
}

function pickAt(mesh, x, y) {
  return buildPicker(mesh)([x - mesh.center[0], y - mesh.center[1], 10], [0, 0, -1]);
}

test("quadric simplification keeps a closed mesh watertight and round-trips its triangle count", () => {
  const original = buildMesh(demoTriangles());
  const simplified = simplifyMesh(original, 500);
  assert.equal(simplified.faces.length / 3, 500);
  assert.ok(simplified.positions.length < original.positions.length);
  assert.deepEqual(simplifyMesh(original, 500), simplified);
  assert.ok(buildTopology(simplified).paired.every((partner) => partner >= 0));
  for (let i = 0; i < simplified.faces.length; i += 3) {
    const a = vertex(simplified, simplified.faces[i]);
    const b = vertex(simplified, simplified.faces[i + 1]);
    const c = vertex(simplified, simplified.faces[i + 2]);
    const u = sub(b, a), v = sub(c, a), w = sub(c, b);
    const aspect = Math.max(dot(u, u), dot(v, v), dot(w, w)) / norm(cross(u, v));
    assert.ok(aspect <= 8, "Simplification created a sliver with aspect " + aspect);
  }
  const output = exportSTL(simplified, { q: identity(), t: original.center });
  assert.equal(buildMesh(readSTL(output)).faces.length, simplified.faces.length);
});

test("quadric simplification preserves planar coordinates and the original open boundary", () => {
  const original = plate(11, () => 3);
  const simplified = buildTopology(simplifyMesh(original, 70));
  const border = (mesh) => Array.from(mesh.paired.keys())
    .filter((i) => mesh.paired[i] === -1)
    .map((i) => {
      const j = i % 3 === 2 ? i - 2 : i + 1;
      return [vertex(mesh, mesh.faces[i]), vertex(mesh, mesh.faces[j])].join("|");
    }).sort();
  assert.ok(simplified.faces.length / 3 <= 70);
  assert.deepEqual(border(simplified), border(original));
  assert.ok(simplified.positions.every((value, i) => i % 3 !== 2 || value === 0));
  assert.deepEqual(simplified.center, original.center);
});

test("a mesh-edge loop selects the connected interior and fits a plane", () => {
  const mesh = plate(6);
  const picks = [[1, 1], [5, 1], [5, 5], [1, 5]].map(([x, y]) => pickAt(mesh, x, y).vertex);
  let path = [picks[0]];
  for (const index of [...picks.slice(1), picks[0]]) path = appendPath(mesh, path, index);
  assert.equal(path.length, 17);
  const interior = surfaceRegion(mesh, path, pickAt(mesh, 2.3, 2.7).face);
  const outside = surfaceRegion(mesh, path, pickAt(mesh, 0.3, 0.7).face);
  assert.equal(interior.length, 32);
  assert.equal(outside.length, 40);
  for (const loop of [path, [...path].reverse()]) {
    const chosen = smallestSurfaceRegion(mesh, loop);
    assert.equal(chosen.vertexCount, 25);
    assert.deepEqual(new Set(chosen.faces), new Set(interior));
  }
  const fit = fitPlane(mesh, interior);
  assert.equal(fit.vertices, 25);
  nearVector(fit.direction, [0, 0, 1]);
  near(fit.rms, 0);
});

test("automatic patch selection accepts a mesh rim and rejects a non-separating loop", () => {
  const open = plate(2);
  const boundary = [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1], [0, 0]]
    .map(([x, y]) => pickAt(open, x, y).vertex);
  const chosen = smallestSurfaceRegion(open, boundary);
  assert.equal(chosen.faces.length, 8);
  assert.equal(chosen.vertexCount, 9);

  const size = 6;
  const faces = [];
  const id = (x, y) => y % size * size + x % size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = id(x, y), b = id(x + 1, y), c = id(x + 1, y + 1), d = id(x, y + 1);
      faces.push(a, b, c, a, c, d);
    }
  }
  const torus = buildTopology({ faces: Uint32Array.from(faces), positions: new Float64Array(3 * size ** 2) });
  assert.equal(smallestSurfaceRegion(torus, [0, 1, 2, 3, 4, 5, 0]), null);
});

test("one plane uses the unique vertices of overlapping and separate patches", () => {
  const mesh = plate(6, (x, y) => 0.15 * x - 0.2 * y);
  const regions = [Uint32Array.of(0, 1, 2, 3), Uint32Array.of(2, 3), Uint32Array.of(10, 11)];
  assert.deepEqual([...unionFaces(mesh, regions)], [0, 1, 2, 3, 10, 11]);
  const fit = fitPlane(mesh, unionFaces(mesh, regions));
  assert.equal(fit.vertices, 10);
  nearVector(fit.direction, unit([-0.15, 0.2, 1]));
  near(fit.point[0] + mesh.center[0], 2.8);
  near(fit.rms, 0);
});

test("two vertex samples define an exact line in sample order", () => {
  const mesh = plate(6, (x) => x * 0.2);
  const a = pickAt(mesh, 5, 3).vertex;
  const b = pickAt(mesh, 1, 2).vertex;
  const delta = sub(vertex(mesh, b), vertex(mesh, a));
  const line = fitLine(mesh, [], 49, [a, b]);
  nearVector(line.direction, unit(delta));
  near(line.rms, 0);
  near(line.range[1] - line.range[0], norm(delta));
  assert.throws(() => fitLine(mesh, [], 0, [a, a]), /two distinct|2 distinct/);
  assert.throws(() => fitPlane(mesh, [], 0, [a, b]), /3 distinct/);
});

test("a line fit includes the intermediate vertices of a two-click surface path", () => {
  const mesh = plate(6);
  const start = pickAt(mesh, 1, 5).vertex;
  const end = pickAt(mesh, 5, 1).vertex;
  const path = appendPath(mesh, [start], end);
  assert.ok(path.length > 2);
  near(fitLine(mesh, [], 0, [start, end]).rms, 0);
  const line = fitLine(mesh, [], 0, path);
  assert.equal(line.vertices, path.length);
  assert.ok(line.rms > 0);
});

test("a fit uses surface faces and explicit vertices together", () => {
  const mesh = plate(6);
  const shared = mesh.faces[0];
  const far = pickAt(mesh, 6, 6).vertex;
  const regions = [Uint32Array.of(0, 1), Uint32Array.of(0, 1)];
  const ids = [shared, far, far];
  const line = fitLine(mesh, unionFaces(mesh, regions), 0, ids);
  const plane = fitPlane(mesh, unionFaces(mesh, regions), 0, ids);
  assert.equal(line.vertices, 5);
  assert.equal(plane.vertices, 5);
  nearVector(plane.direction, [0, 0, 1]);
  near(Math.abs(dot(line.direction, unit([1, 1, 0]))), 1);
});

test("a line fit can ignore a distant selected vertex", () => {
  const mesh = plate(6);
  const row = [1, 2, 3, 4, 5].map((x) => pickAt(mesh, x, 1).vertex);
  const offLine = pickAt(mesh, 1, 5).vertex;
  const line = fitLine(mesh, [], 20, [...row, offLine]);
  assert.equal(line.inliers, 5);
  near(Math.abs(line.direction[0]), 1);
  near(line.rms, 0);
});

function roundSide(slope) {
  const direction = unit([0.7, -1.2, 0.4]);
  const center = [2, 3, -4];
  const [u, v] = perpendicularBasis(direction);
  const point = (row, column) => {
    const z = row / 2 - 2;
    const angle = column * 0.08;
    const radial = add(mul(u, Math.cos(angle)), mul(v, Math.sin(angle)));
    return add(add(center, mul(direction, z)), mul(radial, 3 + slope * z));
  };
  const soup = [];
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 18; column++) {
      const a = point(row, column), b = point(row, column + 1);
      const c = point(row + 1, column + 1), d = point(row + 1, column);
      soup.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  const mesh = buildMesh(Float64Array.from(soup));
  return { mesh, direction, center, faces: Array.from({ length: mesh.faces.length / 3 }, (_, i) => i) };
}

test("a frustum fit recovers the axis and both end radii from a tilted partial side", () => {
  const { mesh, direction, center, faces } = roundSide(0.2);
  const fit = fitFrustum(mesh, faces);
  near(Math.abs(dot(fit.direction, direction)), 1);
  near(norm(cross(sub(add(fit.point, mesh.center), center), direction)), 0);
  near(Math.abs(fit.slope), 0.2);
  const radii = fit.range.map((z) => fit.radius + fit.slope * z).sort((a, b) => a - b);
  near(radii[0], 2.6);
  near(radii[1], 3.4);
  near(fit.rms, 0);
});

test("a cylinder fit holds the radius constant and its axis can be placed through the origin", () => {
  const { mesh, direction, faces } = roundSide(0);
  const fit = fitFrustum(mesh, faces, 0, [], true);
  assert.equal(fit.slope, 0);
  near(fit.radius, 3);
  near(fit.rms, 0);
  near(Math.abs(dot(fit.direction, direction)), 1);
  const aligned = align({ q: identity(), t: mesh.center }, [], fit, 2, true);
  near(Math.abs(aligned.direction[2]), 1);
  near(aligned.offset, 0);
  assert.deepEqual(aligned.coordinates.map(({ index }) => index), [0, 1]);
});

test("a flat patch does not constrain a frustum or cylinder", () => {
  const mesh = plate(3);
  const faces = Array.from({ length: mesh.faces.length / 3 }, (_, i) => i);
  assert.throws(() => fitFrustum(mesh, faces), /curved side surface/);
  assert.throws(() => fitFrustum(mesh, faces, 0, [], true), /curved side surface/);
});

test("an oblique boundary stays close to the straight line and follows mesh edges", () => {
  const mesh = plate(20);
  const from = pickAt(mesh, 1, 17).vertex;
  const to = pickAt(mesh, 19, 1).vertex;
  const start = vertex(mesh, from);
  const direction = unit(sub(vertex(mesh, to), start));
  const path = appendPath(mesh, [from], to);
  assert.equal(path[0], from);
  assert.equal(path.at(-1), to);
  for (let i = 1; i < path.length; i++) {
    assert.ok(mesh.keys.has(mesh.key(path[i - 1], path[i])));
    assert.ok(norm(cross(sub(vertex(mesh, path[i]), start), direction)) < 0.7);
  }
});

test("percentage trimming rejects a spike regardless of the mesh units", () => {
  const mesh = plate(6, (x, y) => 0.3 * x - 0.2 * y + (x === 3 && y === 3 ? 3 : 0));
  const region = Array.from({ length: mesh.faces.length / 3 }, (_, i) => i);
  const raw = fitPlane(mesh, region);
  const robust = fitPlane(mesh, region, 3);
  assert.ok(raw.rms > 0.2);
  assert.equal(robust.inliers, 48);
  nearVector(robust.direction, unit([-0.3, 0.2, 1]));
  near(robust.rms, 0);
  const scaled = { ...mesh, positions: mesh.positions.map((coordinate) => coordinate * 1000) };
  const scaledFit = fitPlane(scaled, region, 3);
  assert.equal(scaledFit.inliers, robust.inliers);
  nearVector(scaledFit.direction, robust.direction);
});

test("flipping reverses the selected plane while keeping perpendicular locked planes in place", () => {
  const initial = { q: identity(), t: [12, -4, 6] };
  const xy = plane([0, 0, 1], [1, 2, 3]);
  const xz = plane([0, 1, 0], [2, 1, 5]);
  const first = { ...align(initial, [], xy, 2, true), axis: 2 };
  const second = { ...align(first.pose, [first], xz, 1, true), axis: 1 };
  const locks = [first, second];
  const flipped = flipAlignment(second.pose, locks, first);
  nearVector(flipped.locks[0].direction, [0, 0, -1]);
  nearVector(flipped.locks[1].direction, [0, 1, 0]);
  nearVector(rotate(xy.direction, flipped.pose.q), flipped.locks[0].direction);
  near(worldPoint(flipped.pose, xy.point)[2], 0);
  near(worldPoint(flipped.pose, xz.point)[1], 0);
  assert.equal(flipped.locks[1], second);
});

test("flipping a slightly tilted alignment leaves the other locked direction and positions intact", () => {
  const initial = { q: identity(), t: [12, -4, 6] };
  const xy = plane([0, 0, 1], [1, 2, 3]);
  const xz = plane([0, 1, 0.035], [2, 1, 5]);
  const first = { ...align(initial, [], xy, 2, true), axis: 2, point: xy.point };
  const second = { ...align(first.pose, [first], xz, 1, true), axis: 1, point: xz.point };
  const locks = [first, second];
  const selected = flipAlignment(second.pose, locks, second);
  nearVector(rotate(xy.direction, selected.pose.q), first.direction);
  assert.ok(selected.locks[1].direction[1] < 0);
  near(selected.angle, second.angle);
  near(worldPoint(selected.pose, xy.point)[2], 0);
  near(worldPoint(selected.pose, xz.point)[1], 0);

  const base = flipAlignment(second.pose, locks, first);
  assert.ok(base.locks[0].direction[2] < 0);
  nearVector(rotate(xz.direction, base.pose.q), second.direction);
  near(worldPoint(base.pose, xy.point)[2], 0);
  near(worldPoint(base.pose, xz.point)[1], 0);
});

test("a single flip is refused when the other locks fix the rotation", () => {
  const pose = { q: identity(), t: [0, 0, 0] };
  const locks = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((direction, axis) => ({ direction, axis, coordinates: [] }));
  assert.throws(() => flipAlignment(pose, locks, locks[2]), /Two other locked directions/);
  assert.throws(() => flipAlignment(pose, [locks[2], { ...locks[2] }], locks[2]), /prevent this alignment/);
});

test("a constrained second plane reaches its closest angle and preserves the first plane", () => {
  const first = plane([1, 0, 2], [10, 8, 5]);
  const second = plane([0, 2, 1], [1, 4, 2]);
  const initial = { q: identity(), t: [15, -8, 23] };
  const base = align(initial, [], first, 2, true);
  nearVector(base.direction, [0, 0, 1]);
  near(worldPoint(base.pose, first.point)[2], 0);
  const adjusted = align(base.pose, [base], second, 0, true);
  nearVector(rotate(first.direction, adjusted.pose.q), base.direction);
  near(worldPoint(adjusted.pose, first.point)[2], 0);
  near(worldPoint(adjusted.pose, second.point)[0], 0);
  near(adjusted.direction[1], 0);
  near(adjusted.angle, Math.asin(Math.abs(dot(first.direction, second.direction))) * 180 / Math.PI);
  assert.throws(() => planeIntersection(first, first), /parallel/);
});

test("an intersection can align first or after a plane lock, with origin placement", () => {
  const first = plane([0, 0, 1], [1, 3, 5]);
  const second = plane([2, 1, 1], [1, 5, 3]);
  const line = planeIntersection(first, second);
  for (const surface of [first, second]) {
    near(dot(surface.direction, sub(line.point, surface.point)), 0);
    near(dot(surface.direction, line.direction), 0);
  }
  const initial = { q: identity(), t: [9, 1, 3] };
  const only = align(initial, [], line, 1, true);
  near(only.angle, 0);
  near(only.offset, 0);
  const base = align(initial, [], first, 2, true);
  const adjusted = align(base.pose, [base], line, 1, true);
  near(adjusted.angle, 0);
  near(adjusted.offset, 0);
  near(worldPoint(adjusted.pose, first.point)[2], 0);
  const third = align(adjusted.pose, [base, adjusted], second, 0, true);
  nearVector(rotate(first.direction, third.pose.q), base.direction);
  nearVector(rotate(line.direction, third.pose.q), adjusted.direction);
  near(worldPoint(third.pose, line.point)[0], 0);
  near(worldPoint(third.pose, line.point)[2], 0);
  near(third.angle, Math.atan(1 / Math.sqrt(5)) * 180 / Math.PI);
});

test("ASCII import and binary export preserve units and apply the rigid pose", () => {
  const ascii = new TextEncoder().encode(
    "solid test\n facet normal 0 0 1\n outer loop\n vertex 1 2 3\n vertex 2 2 3\n" +
    " vertex 1 3 3\n endloop\n endfacet\nendsolid test\n",
  );
  const mesh = buildMesh(readSTL(ascii.buffer));
  const pose = { q: identity(), t: mesh.center.map((value, i) => value + i + 1) };
  const output = exportSTL(mesh, pose);
  assert.equal(output.byteLength, 134);
  assert.deepEqual([...readSTL(output)], [2, 4, 6, 3, 4, 6, 2, 5, 6]);
  assert.throws(() => readSTL(new ArrayBuffer(12)), /STL/);
});

test("the demo is closed and has pickable surfaces", () => {
  const mesh = buildTopology(buildMesh(demoTriangles()));
  assert.ok(mesh.paired.every((corner) => corner >= 0));
  assert.ok(buildPicker(mesh)([0, 0, mesh.size], [0, 0, -1]));
});
