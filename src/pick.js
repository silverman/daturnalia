import { cross, dot, sub } from "./math.js";
import { vertex } from "./mesh.js";

export function buildPicker(mesh) {
  const { faces, positions } = mesh;
  const count = faces.length / 3;
  const order = Uint32Array.from({ length: count }, (_, i) => i);
  const centers = new Float64Array(faces.length);
  for (let i = 0; i < count; i++) {
    const a = faces[i * 3] * 3, b = faces[i * 3 + 1] * 3, c = faces[i * 3 + 2] * 3;
    for (let d = 0; d < 3; d++) centers[i * 3 + d] = (positions[a + d] + positions[b + d] + positions[c + d]) / 3;
  }
  function build(start, end, depth) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) {
      const face = order[i] * 3;
      for (let j = face; j < face + 3; j++) {
        const v = faces[j] * 3;
        for (let d = 0; d < 3; d++) {
          min[d] = Math.min(min[d], positions[v + d]);
          max[d] = Math.max(max[d], positions[v + d]);
        }
      }
    }
    const node = { min, max, start, end };
    if (end - start <= 16 || depth >= 32) return node;
    const spans = sub(max, min);
    const splitAxis = spans.indexOf(Math.max(...spans));
    const pivot = (min[splitAxis] + max[splitAxis]) / 2;
    let split = start;
    for (let i = start; i < end; i++) {
      if (centers[order[i] * 3 + splitAxis] < pivot) {
        const value = order[split];
        order[split++] = order[i];
        order[i] = value;
      }
    }
    if (split === start || split === end) split = (start + end) >>> 1;
    node.left = build(start, split, depth + 1);
    node.right = build(split, end, depth + 1);
    return node;
  }
  const tree = build(0, count, 0);

  function boxNear(node, origin, inverse, limit) {
    let near = 0, far = limit;
    for (let d = 0; d < 3; d++) {
      if (!Number.isFinite(inverse[d])) {
        if (origin[d] < node.min[d] || origin[d] > node.max[d]) return Infinity;
        continue;
      }
      const first = (node.min[d] - origin[d]) * inverse[d];
      const second = (node.max[d] - origin[d]) * inverse[d];
      near = Math.max(near, Math.min(first, second));
      far = Math.min(far, Math.max(first, second));
      if (far < near) return Infinity;
    }
    return near;
  }

  return function pick(origin, direction) {
    const inverse = direction.map((x) => 1 / x);
    let closest = Infinity;
    let result = null;
    function test(node, near) {
      if (near === Infinity || near > closest) return;
      if (node.left) {
        const a = boxNear(node.left, origin, inverse, closest);
        const b = boxNear(node.right, origin, inverse, closest);
        if (a <= b) {
          test(node.left, a);
          test(node.right, b);
        } else {
          test(node.right, b);
          test(node.left, a);
        }
        return;
      }
      for (let i = node.start; i < node.end; i++) {
        const face = order[i];
        const a = vertex(mesh, faces[face * 3]);
        const b = vertex(mesh, faces[face * 3 + 1]);
        const c = vertex(mesh, faces[face * 3 + 2]);
        const ab = sub(b, a), ac = sub(c, a), p = cross(direction, ac);
        const determinant = dot(ab, p);
        if (Math.abs(determinant) <= Number.EPSILON * Math.hypot(...ab) * Math.hypot(...ac)) continue;
        const t = sub(origin, a);
        const u = dot(t, p) / determinant;
        if (u < -1e-10 || u > 1 + 1e-10) continue;
        const q = cross(t, ab);
        const v = dot(direction, q) / determinant;
        if (v < -1e-10 || u + v > 1 + 1e-10) continue;
        const distance = dot(ac, q) / determinant;
        if (distance >= 0 && distance < closest) {
          closest = distance;
          const deltas = [t, sub(origin, b), sub(origin, c)];
          const screenDistances = deltas.map((delta) => dot(cross(delta, direction), cross(delta, direction)));
          result = { face, vertex: faces[face * 3 + screenDistances.indexOf(Math.min(...screenDistances))] };
        }
      }
    }
    test(tree, boxNear(tree, origin, inverse, closest));
    return result;
  };
}
