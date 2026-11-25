# Scan Align

Align a CrealityScan STL to world coordinates before importing it into CAD. The app handles ASCII and binary STL files in the browser and exports an aligned binary STL in the original coordinate units.

## Run

Requires Python 3 for the local file server and a desktop browser with WebGL 2. Node.js runs the geometry tests.

```sh
npm start
```

Open [localhost:5173](http://localhost:5173). The app starts with a demo scan.

1. Open or drop an STL. Left-click vertices around a flat patch. Each segment follows the shortest available path along mesh edges.
2. Close the loop and click inside it. The app highlights the connected triangles on that side of the loop.
3. Fit a plane. For RANSAC, set the maximum inlier distance in STL units. Each plane shows its fit RMS.
4. Choose a plane normal or the intersection of two planes, then pick X, Y, or Z. Axis alignment uses the nearer of the two directions along that axis. By default, a plane's reference point moves to coordinate zero along the chosen axis. Placement of an intersection through the origin is optional.
5. Keep **Lock this alignment** checked to preserve the resulting direction and any coordinates set by the operation. A later alignment uses the remaining freedom and reports the angle it could achieve. Unlocking preserves the current pose.
6. Export the aligned STL. The original file is unchanged.

## Navigation

Based on the [Onshape desktop navigation controls](https://cad.onshape.com/help/Content/View/view_navigation_and_the_view_cube.htm).

| Input | Action |
| --- | --- |
| Right drag | Orbit |
| Middle drag or Ctrl + right drag | Pan |
| Scroll or Z / Shift + Z | Zoom |
| F or double middle click | Fit |
| Arrow keys | Rotate 15° |
| Shift / Ctrl + arrows | Rotate 90° / 5° |
| Ctrl + Shift + arrows | Pan |
| Shift + 1–7 | Front, back, left, right, top, bottom, isometric |
| Enter | Close the boundary |
| Backspace / Escape | Undo a boundary point or reopen the loop / clear the boundary |

The boundary follows the triangles already present in the scan. Coarse triangles can make boundaries jagged. Gaps, disconnected pieces, and edges shared by more than two triangles can prevent a loop from enclosing a selectable patch.

## Development

```sh
npm test
```

The app is a static site with a Web Worker for geometry work. No package installation or backend is required. The Argento 0.1.0 distribution is vendored in `vendor/argento/` from the local `argento-style` project (MIT per its package metadata).
