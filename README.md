# Daturnalia

[Open Daturnalia](https://silverman.github.io/daturnalia/)

Align a CrealityScan STL to world coordinates before importing it into CAD. The app handles ASCII and binary STL files in the browser and exports an aligned binary STL in the original coordinate units.

## Run

Open `index.html` in a desktop browser with WebGL 2. The demo scan loads automatically. A local server is optional. To use one, run `npm start` with Python 3 installed and open [localhost:5173](http://localhost:5173).

1. Open or drop an STL. Click two vertices to trace a path along the mesh. **Fit line** uses every vertex along that path. You can keep clicking to extend the path.
2. To select a surface patch, draw around it and right-click to close the loop. The app selects the side with fewer vertices. The cursor changes from a crosshair to a pointer, and you can click the other side to switch. **Fit plane** becomes available after the surface is selected.
3. Click **add another subset** to save the current path or surface patch and start another. You can also right-click once a patch is selected. Fits use all selected vertices, counting shared vertices once. A plane fit requires at least one surface patch. To trim outliers, turn on **ignore outliers** and enter a percentage. The fit shows the RMS distance of the retained vertices.
4. For a tapered round part, select the curved side surface and click **fit frustum**. For a constant-radius part, check **constrain frustum to cylinder** and click **fit cylinder**.
5. To form a line from planes, choose **plane intersection** under **alignment** and select two planes. Click **save as line** to add the intersection to the reference list. You can also align using the selected planes directly.
6. Choose a reference, pick X, Y, or Z, and click **align**. A frustum or cylinder uses its center axis. Axis alignment uses the nearer of the two directions along the target axis. By default, a plane's reference point moves to coordinate zero along that axis. Placing a line or fitted axis through the origin is optional.
7. Keep **lock this alignment** checked to preserve the resulting direction and any coordinates set by the operation. A later alignment uses the remaining freedom and reports the angle it could achieve. Unlocking preserves the current pose.
8. Export the aligned STL. The original file is unchanged.

Use **surface center of mass** to shift the triangle-area-weighted center of the displayed mesh to zero on any combination of X, Y, and Z. The shift changes position only, preserves orientation, participates in undo, and leaves coordinates held by locked alignments unavailable.

Daturnalia saves your work in this browser after each edit, with one session per STL filename. Reopen the original STL and choose **restore session** to recover the alignment, references, locks, undo history, and subsets. **Overwrite session** replaces the saved work with a fresh session. If the STL contents have changed, start fresh so the old selections cannot be applied to another mesh. To keep using your saved sessions, open the app the same way in the same browser.

Use **simplify mesh** to set a target triangle count with [quadric edge collapse](https://www.cs.cmu.edu/~garland/quadrics/), the method used by [PrusaSlicer](https://forum.prusa3d.com/forum/prusaslicer/prusaslicer-2-4-0-alpha1/). The result can stop short of the target to protect boundaries and avoid creating or worsening sliver triangles. Fitted references, locks, and alignment are retained. Drawn subsets are cleared because they refer to the previous mesh's triangles and vertices. **Export STL** uses the mesh currently shown. When the mesh is simplified, **restore full mesh** appears in the toolbar and returns to the original geometry. Saved sessions remember the simplification target.

Use **flip** beside a locked alignment to reverse its signed direction while retaining locked positions and all other locked directions. Two other independent locked directions prevent the rotation. Unlock one if you need to make that flip. The signed axis labels show the new directions, and **undo** reverses the operation.

Each locked alignment reports its angle from the requested world axis. Exact alignments use an arrow and show 0° off; alignments limited by other locks say **toward** the axis and highlight the remaining angle.

In **references**, click **choose planes to average**, select two or more planes, and click **create mean plane**. Each plane has equal weight. The app orients the normals toward the first selected plane in the list, then averages the plane equations. The new plane can be used for alignment or intersections.

Use **choose lines to average** to select two or more fitted lines, saved plane intersections, or frustum and cylinder axes, then click **create mean line**. Each selected line or axis has equal weight. The result is a line reference you can use for alignment or include in another average.

Click the chevron beside a reference to see its parameters and fit quality. One reference can be expanded at a time. Points and directions follow the current alignment, and distances use STL units. Each **copy** button copies its parameter at full precision.

To measure between two planar features, click **measure plane spacing** and assign your subsets to **A** or **B**. Each group can contain multiple subsets and must span a plane. **Fit parallel planes** solves for one shared normal and two offsets in a single least-squares fit. Each distinct vertex within a group has equal weight. **Ignore outliers** trims the specified percentage separately on each side. The two fitted planes are added to **references**, and their perpendicular distance stays in **plane spacing** and saves with the session.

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
| Right-click on the viewport or Enter | Close an open boundary |
| Right-click with a patch selected | Add another subset |
| Backspace / Escape | Undo a boundary point or reopen the loop / clear the boundary |

The boundary follows the triangles already present in the scan. Coarse triangles can make boundaries jagged. Gaps, disconnected pieces, and edges shared by more than two triangles can prevent a loop from enclosing a selectable patch.

Turn on **normal colors** to see surface direction in world coordinates. Red, green, and blue show the X, Y, and Z components of each face's normal. The colors stay fixed as you orbit the scan.

## Development

```sh
npm ci
npm run build
npm test
```

Rebuild `dist/daturnalia.js` after editing JavaScript in `src/`. The bundle includes the Web Worker for geometry work and is ready to run without installing packages. The Argento 0.1.0 distribution is vendored in `vendor/argento/` from the local `argento-style` project (MIT per its package metadata).
