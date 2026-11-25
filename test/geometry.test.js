import assert from "node:assert/strict";
import { test } from "node:test";
import { align, planeIntersection } from "../src/alignment.js";
import { fitPlane } from "../src/fit.js";
import { dot, identity, norm, rotate, sub, unit, worldPoint } from "../src/math.js";
import { appendPath, buildMesh, buildTopology, demoTriangles, exportSTL, readSTL, surfaceRegion } from "../src/mesh.js";
import { buildPicker } from "../src/pick.js";

const near = (actual, expected, tolerance = 1e-8) =>
  assert.ok(Math.abs(actual - expected) < tolerance, actual + " ≠ " + expected);
const nearVector = (actual, expected) => near(norm(sub(actual, expected)), 0);
const plane = (direction, point) => ({ type: "plane", direction: unit(direction), point });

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
  const fit = fitPlane(mesh, interior);
  assert.equal(fit.vertices, 25);
  nearVector(fit.direction, [0, 0, 1]);
  near(fit.rms, 0);
});

test("RANSAC rejects a spike while retaining the remaining vertices", () => {
  const mesh = plate(6, (x, y) => 0.3 * x - 0.2 * y + (x === 3 && y === 3 ? 3 : 0));
  const region = Array.from({ length: mesh.faces.length / 3 }, (_, i) => i);
  const raw = fitPlane(mesh, region);
  const robust = fitPlane(mesh, region, 0.01);
  assert.ok(raw.rms > 0.2);
  assert.equal(robust.inliers, 48);
  nearVector(robust.direction, unit([-0.3, 0.2, 1]));
  near(robust.rms, 0);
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
