# @ncotb/kerne-gui

> **Alpha.** Part of [kerne](https://github.com/ncotb/kerne), early and changing: no stable API, no compatibility between versions, and not yet meant for others to depend on. Use it knowing that.

kerne's GUI: an interactive three.js viewer for STEP, glTF, three.js JSON and 3MF files, for debugging, prototyping and inspecting models.

## Install

```sh
npm install @ncotb/kerne-gui
```

ES modules only; Node 24.6 or later, or a browser through a bundler (Vite with [`@ncotb/vite`](https://www.npmjs.com/package/@ncotb/vite)). The package holds its TypeScript sources beside the JavaScript and declarations it publishes.

## What it is

A single-page web app built with Vite, served by any static server and usable offline once loaded (a progressive web app); a build is live at <https://ncotb.github.io/kerne/>. It opens every format through kerne's own packages, off the page's thread: STEP files parsed and meshed (by tess-kerne, OCCT or SMLib in Web Workers, cached in IndexedDB, appearing part by part), and glTF, GLB, three.js JSON and 3MF read by `gltf-import`, `threejs-import` and `3mf-import` into the same [scene model](https://github.com/ncotb/kerne/blob/main/packages/cad-scene/README.md#the-scene-model), so kerne's own exports' extras (names, STEP ids, faces, hidden and instanced placements, closed parts) come back as they were written. It has an orthographic camera with trackball controls (mouse and touch), an assembly tree with hiding, picking and selection with details, a CAD rendering style, section planes, export to every format kerne writes, and works on phones and tablets. Its controls are meant to be found by using it; the keyboard shortcuts are below. It is to become an extensible base for other GUIs; today its internals are not an API, but its automation interface (`window.cadViewer`, the address's parameters) is.

## Running it

```sh
npm run viewer -- start              # a dev server in the background (http://localhost:5180/); or npx kerne-gui start
npm run viewer -- open part.glb      # starts it if needed, then opens the file in the default browser
npm run viewer -- shot part.stp -o part.png --view iso   # starts it if needed; renders headlessly to a PNG
npm run viewer -- status
npm run viewer -- stop
```

The dev server serves a **content root**, by default the repository's `test_corpus/`, at `/content/`: `open` takes a file below it (`--content-root <dir>` to serve another directory; stop the server first if it is running with another). `start` and `open` also take `--port <n>`, `--lan` and `--https self|mkcert` (see [Phones, Tablets and https](#phones-tablets-and-https)). The server's process and URL are in `packages/kerne-gui/.run/server.json`, its output in `.run/server.log`.

## Keyboard shortcuts

| Key | Where | Does |
|---|---|---|
| **f** | the page | zoom selected (zoom all with nothing selected) |
| **1** to **6** | the page | look along an axis: front, back, left, right, top, bottom |
| **7**, **8**, **9**, **0** | the page | the isos: top, front, right; top, right, back; top, back, left; top, left, front |
| **shift** + **1** to **0** | the page | the same view, as if Fit were the other way |
| **h** | the page | hide selected |
| **s** | the page | show selected |
| **t** | the page | show or hide the tree |
| **g** | the page | cycle triangle edges (selected or all to off; off to selected where something is selected, else all) |
| **e** | the page | pick faces, edges, curves and vertices (with the tree's detail and Vertices), or back to parts |
| **r** | the page | reveal selected, or exit reveal while anything is revealed |
| **c** | the view, under the mouse | turn about the nearest point drawn under the mouse from now on (the orbit centre), the view as it is: nothing selected, nothing zoomed |
| **Space** | the page | select none |
| **up**, **down** | the tree | the focus (outlined row) to the previous or next row at the same level, or to the parent's |
| **right**, **left** | the tree | the focus to the first child (unfolding the row), or to the parent |
| **shift** + **up**, **down** | the tree | move the focus, selecting row by row |
| **Home**, **End** | the tree | the focus to the first or last row |
| **ctrl** + **Space** | the tree | toggle the focused row's selection |
| **Enter**, **shift** + **Enter** | the tree | click, shift-click the focused row |
| **up**, **down** | Pick... | move the cursor |
| **Enter**, **shift** + **Enter** | Pick... | click, shift-click the cursor's row |
| **Enter** | a dialog's one-line field (Load URL...) | its main button |
| **ctrl**/**cmd** + **Enter** | Select by ID...'s box | Select |
| **Escape** | a dialog, panel or menu | close it |

The page's keys act anywhere but in a form field (text, checkbox, pulldown), a dialog or a panel, and not with a modifier held (but shift with a digit); each does what its control does and is recorded as it (**c**, which has no control, is recorded as the camera it leaves). Each control shows its key, greyed, after its name: where there's a mouse or trackpad, and on a touch screen once a key has been pressed outside a text field (a keyboard attached; remembered in the browser).

## Driving it

**Links**: a page's address carries the view, so **Link to this view...** (File) shows a link that shows someone else exactly what you see, and a link can be written by hand; the model is linked as `model=`, by its path within the content root where it's below it, so the link works wherever the viewer is served with that content (the dev server, the deployment's demo models), else by its path on the server or its URL. The view follows after `#`, which browsers never send to the server, so a link can be as long as a view needs (servers refuse long queries: GitHub Pages one over about 8 KB, the dev server about 16 KB); the same parameters in the query, as older links have them, are read too (the fragment's first where both give one); `deterministic` and `controls=0` are the page's own options and go in the query. A link leaves out what is the device's own default (the meshing profile, medium on desktops and coarse on phones and tablets; the edge style, fat on desktops and thin on phones and tablets), so the same link meshes and draws as each device would; **Include device defaults** (in the same dialog, off by default, remembered in this browser) puts them in anyway (`profile=`, or the deflections where custom, and `edgeStyle=`), so it shows the same on any device. All optional, applied once the model has loaded:

| Parameter | Meaning |
|---|---|
| `view=iso` | an axis view, turned about the target (at once): front, back, left, right, top, bottom, iso (the world's: +X -Y +Z, Z up), isoX, isoY, isoZ (the file's axes) |
| `camera=px,py,pz,tx,ty,tz,ux,uy,uz,h[,x,y]` | the camera exactly: position, target, up, the view's height in world millimetres, and the pan (millimetres along the view's right and up) |
| `cut=x:12.5`, `cut=y:-3:flip`, `cut=none`; `caps=0` | section planes (repeated; `flip` cuts away the side below); caps off |
| `ao=0`, `smaa=0`, `edges=0`, `shininess=50`, `aoIntensity=3`, `aoRadius=16`, `aoQuality=Low` | rendering |
| `tree=0`, `detail=1`, `pick=assembly\|part\|detail`, `instances=1` | the tree panel, its faces/edges/curves, the pick level, all instances |
| `hide=<path>`, `show=<path>`, `alpha=0.3:<path>`, `alpha=default:<path>`, `tri=on:<path>`, `tri=off:<path>`, `reveal=<path>`, `unreveal=<path>` | (repeated) the appearance overrides, exactly these: nodes hidden, nodes shown inside something hidden, opacities (`default` the file's own), triangle edges, and nodes revealed or not revealed inside something revealed, each holding for what's below the node unless overridden there |
| `select=<path>` | (repeated) these selected |
| `face=445`, `part=453` (`#445`, several by spaces or commas, or repeated) | once the model has meshed (with the address's `backend=`, `keepFailing=`, `heal=`, `linearDeflection=`), the faces and parts with these STEP ids selected as Select by ID selects them (faces through the tree's detail, turned on), revealed in the tree and zoomed to; an id that matches nothing said with the address's problems in the status line |
| `deterministic` | one pixel per CSS pixel whatever the screen, so screenshots compare across machines |
| `heal=1`, `heal=0`; `healOff=strayPole,pcurveEnds`, `healOn=pcurveMissingOnFreeForm`; `healFit=0.001` | **Heal B-reps** for the model the address opens (address only, not in links made); fixes off or on from cad-heal's defaults (`pcurveMissing`: the elementary and free-form ones), and the fit tolerance in mm (**Fit (mm)** under **Healing fixes**), which turn healing on |
| `backend=kerne`, `fallback=none`; `minAngle=0`, `keepFailing=1` | the backend and fallback (`occt`, `smlib`, `kerne`; the fallback also `none`) for the model the address opens, and tess-kerne's **Min angle (degrees)** and **Keep faces that would fail**, those two only where kerne is the backend or the fallback (address only, as healing) |
| `profile=fine`; `linearDeflection=0.01`, `angularDeflection=10`, `edgeAngularDeflection=5` | the meshing's **Profile** (`coarse`, `medium`, `fine`, `custom`) for the model the address opens, or its **Deflection (mm)**, **Angle (degrees)** (between faces' normals) and **Edge angle (degrees)** (along edges), any of them making it custom (the others as the controls have them: the two angles are independent); any positive deflection, below the control's least too (address only, as healing; links made carry the open model's where it isn't the device's profile) |
| `controls=0` | the controls hidden (`kerne-gui shot` asks for it: its picture is of the view alone, so fits centre in the whole view) |

What can't be applied (an unknown path, a malformed value) is said in the status line. Nodes are named by **paths** that stay the same from one load to the next: occurrence names from one of the file's roots down (a placed part's its placement's, else its product's, else its part's: one node, so `as1/l-bracket-assembly:2/nut_3`), joined by `/`, each followed by `:k` for the k-th sibling of that name (k > 1), with `%`, `/` and `:` in names escaped as in URLs; below a part, its groups `faces`, `edges` and `vertices`, and below those `face#<STEP id>` (in glTF and three.js files without our extras, `face#<k>`, the primitive's or group's number), `edge#<id>`, `curve#<id>`, `vertex#<id>` and `point#<id>` (the kind alone where there's no id; `found` for a mesh file's found edges), as in `as1/plate_1/faces/face#123`. Older paths are still read: a face's straight below its part (`as1/plate_1/face#123`), and `curves` and `points`, read as the edges and vertices groups.

**`window.cadViewer`**, for scripts and the browser's console (`src/automation.ts`; version 5, which changes only by additions): `ready` (a promise: the start, `model=` and the view in the address, done), `load(url)` (resolves with the load's report once every part is meshed), `idle()` (nothing loading and the last frame drawn), `state()` (the view as the link has it, plus the model's name, URL, counts, bounding sphere and parts), `apply(state)` (returns what couldn't be applied), `link()`, `nodes()` (paths, kinds, names, hidden), `select(paths, {add})`, `hide(paths)`, `show(paths)` (each returns the paths that name nothing), `showAll()`, `view(name)`, `zoomAll()`, `zoomSelected()`, `pickAt(x, y)` (fractions of the view from its top left: the path and the point), `screenshot()` (a PNG data URL, drawn then). The controls follow whatever it does.

**`kerne-gui shot <file>`** renders a file below the content root headlessly (Chrome, `$CHROME` or `--chrome`; through the page's `cadViewer`) to a PNG of the view only (the tree closed, unless `--state` opens it; `?deterministic`): `-o <png>`, `--size <w>x<h>` (default 1200x800), `--view <name>`, `--state "<query>"` (more of the view, as in a link: `"cut=x:10&hide=as1/plate_1&ao=0"`), `--json <file|->` (the page's state, the view's link and its status line), `--theme dark|light|auto` (dark by default; auto is headless Chrome's own preference, light), `--background <#rrggbb>` (the view's background instead of the theme's: the pictures above are on `#ffffff`, trimmed), `--heal` or `--no-heal` (Heal B-reps, as `heal=1` or `heal=0`; the fixes by `--state "healOff=..."`). It starts the dev server if needed and leaves it running; it prints the PNG's path, size, the model and its triangles, and the link.

## Recording and replaying

To reproduce a bug, record what you do: **Recording**, **Record** (or `?record` in the address, from the page's start), then **Download recording**: a JSON file of timed events (`t`, milliseconds from the start): pointer presses, drags and releases on the view and wheel turns, with their positions in CSS pixels from the view's top left; each pick (its pixel, the node picked and the point); selections (from the tree, a pick or the API); controls changed and buttons pressed; Mesh edge detection's values set and each Detect (its values, Selection only, and what it said); the camera after each drag, zoom or **c**; files opened (a URL with the size and SHA-256 of what it gave, or a local file's name, size and SHA-256: never its contents); calls to `cadViewer`; the status line, errors, the view's size; and the whole view at the start and at the end (camera, the planes cutting, caps, every rendering setting, the tree, the pick level, the appearance overrides (hidden, shown, opacities) and the selected nodes, faces' included whether or not the tree shows them, the meshing settings, Mesh edge detection's values, and the model with the settings it was meshed with; the address's view too, for a recording begun with the page), with the browser, the window and its pixel ratio, the tree panel's width (replay sets it, so the view is as wide as it was), and what it was recorded on (`client`, as About's **Client details** shows it: the device class detected and in use, the browser, its engine and the OS, the screen, the input, display preferences, CPU threads and memory, WebGL's version, the GPU, its limits and extensions, and the web features the viewer uses; nothing that identifies you, such as your language, time zone or the page's address). Replay meshes the model as it was meshed then (its settings set before it loads, whatever this browser's device would choose; the device remembered here is left alone; Mesh edge detection's values too, remembered in this browser as the panel remembers them), then sets the view as it was; not recorded: planes that are off, the theme, the Details and Multi-select switches, which folders are open, and the tree's expansion and scroll.

**Replay recording...** asks for the recording alone. If the model open is the one the recording was made with (the same SHA-256), the replay starts; else a dialog names the recorded model (name, size, SHA-256, and its URL if it came from one) and offers **Open file...** and **Open URL...** (the recorded URL filled in). A file whose hash differs isn't loaded: an error dialog shows both files' names, sizes and hashes, and the replay stops. Then it replays in the page at the recording's pace, so you can watch it: each step waits for its recorded gap after the last (pauses longer than 3 seconds are cut to 3), drags turn the camera over the drag's time with a marker where the pointer was pressed, each control is shown as it changes (its folder opened, the control flashed; the folders close again at the end), and **Stop replay** ends it. Order comes first: a step starts only once the last is done (a load meshed, Mesh again finished), so a step slower than it was makes the replay slower, never out of order. Replayed are controls, selections, loads, Mesh edge detection's values and runs (each run compared with what it said then), the camera after each drag or zoom (pointer moves themselves aren't replayed: the controls capture the pointer), and each pick at its recorded pixel through the view's own picking, compared with what was picked then. It reports divergences: a pick landing elsewhere, a file not given, a control gone, a view of another size at a pick, an end state that differs (the page's **Replay recording...** counts them in the status line and lists them in a dialog once it's done). `cadViewer.record(on)`, `recording()` and `replay(recording, { files, urls, openModel, realtime, maxPause, signal })` do the same from scripts (`openModel(model)` opening each recorded model, as the dialogs do; as fast as the viewer allows unless `realtime`, as are `kerne-gui replay`'s).

**`kerne-gui replay <recording.json>`** replays headlessly at the recorded window's size and pixel ratio, finds local files below the content root by name and size, writes the view at the end (`-o`, `--json` for the report and state, `--theme` as for `shot`), prints the divergences, and exits 3 if there were any. Timing-dependent behaviour (a click while a model is still meshing) replays only approximately, as each step waits for the viewer; the timestamps say when things happened.

## What it does with files

**STEP files**: a STEP file is parsed in a worker, so the page stays responsive. Its assembly appears at once and its parts as they are meshed, by a pool of workers (one less than the cores, at most 8; at most 3 on phones and tablets, as **Device** says); the view zooms to the first part, and to the whole when the last is done, unless it has been moved meanwhile. Opening another file while one is meshing stops the meshing. Parts are drawn with their B-rep edges (in glTF and three.js files, ours written with or without extras, their `edges`); parts without any get edges detected from their triangles, where faces meet at more than 10 degrees (or the angle **Mesh edge detection...** last set).

**Units and axes**: the world is millimetres with Z up. STEP files load as they are (most CAD systems model with Z up, some with Y); glTF and three.js JSON files (metres and Y up at their root, ours included) are turned and scaled to it by their importers; 3MF files are Z up already (the build platform's) and scaled from their unit. The page draws only when something changes, at most 30 frames a second.

**Phones and tablets**: on a narrow screen the tree and the controls start closed (each opens over the view); the page doesn't scroll, bounce or offer its long-press menu over the model; meshing uses at most three workers. iOS (Safari's engine, whichever browser) is supported as far as it goes, and has no full screen on iPhone.

## Building and deploying

```sh
npm run build -w @ncotb/kerne-gui   # writes packages/kerne-gui/dist/ (about 17 MB, most of it the backends' modules)
```

`packages/kerne-gui/dist/` is the whole app, to copy to any web server, at any path (its URLs are relative: the browser check serves it from `/kerne/` by a plain static server). The server needs nothing special beyond content types: JavaScript for `.js` and `.mjs` (module scripts refuse anything else) and `application/wasm` for `.wasm`. A build has no `/content/`: it loads files by URL (its own server's, or another's that allows cross-origin requests) or from the device.

**GitHub Pages**: `npm run deploy-viewer` (`scripts/deploy-viewer.sh`) builds the viewer and force-pushes the build as the only commit of the `gh-pages` branch, so it is served at `https://<owner>.github.io/<repository>/`. The first deploy creates the branch; then, once, in the repository's Settings, Pages, choose to deploy from the `gh-pages` branch, its root (it can't be chosen before the branch exists). It deploys only a clean commit that is already on the remote (so the source `licenses.md` points to is public), with the backends' modules as built on this machine (git doesn't hold them); `--dry-run` builds and commits in a temporary directory without pushing. The demo models in `test_corpus/demo/` are copied into the build's `content/demo/` (not precached by the service worker), so `https://ncotb.github.io/kerne/?model=demo/rpbp-ap242.step` loads one, as does `demo/ohmm-ap242.step` in **Load URL...**, or About's **Load demo model...**. That lists the models in `content/demo/catalog.json`: `node scripts/demo-catalog.ts` writes it (every file below `test_corpus/demo/` the viewer reads, by its extension, with its path and size in bytes; not dot files), and the deploy commits it when it changes (and pushes it). The deploy takes the demo models as committed, and refuses to run while any are added, changed or removed but not committed. **Demo models alone**: `npm run deploy-demo` (`scripts/deploy-demo.sh`) updates the catalog, commits `test_corpus/demo/` (only it) when anything there changed and pushes it, then force-pushes `gh-pages` with its `content/demo/` replaced, the app as deployed (its version unchanged, so viewers see no update badge); it refuses while the branch has other unpushed commits, and `--dry-run` builds the site in a temporary directory from the demo directory as it is, committing and pushing nothing.

**Offline**: a build is a progressive web app. Its service worker (in builds only, and only over https or on localhost) caches everything the app needs on the first visit, every backend's module included (about 17 MB in all, OCCT's 7), so the device can use it with no network afterwards, opening local files and meshing STEP. A new build is picked up at the next load when online, or, once the update badge has appeared and turned bright, at the first reload. Browsers can also install it as an app.

**Licenses**: a build bundles OCCT (LGPL-2.1 with the Open CASCADE exception, in `kerne-occt`'s module), SMLib (Apache-2.0), our own tessellator (`tess-kerne`, with Eigen's headers, MPL-2.0), three.js, Draco's and meshoptimizer's decoders, Headless Tree and N8AO; `dist/licenses.md` says what's under which license, with the license texts (the npm packages' as Vite collects them, then ours, OCCT's and SMLib's in full). Serve it with the app.

## Phones, tablets and https

`--lan` makes the server listen on every interface, and `start` prints its LAN addresses: open one on the phone or tablet (same network). On the LAN it always serves https, since over plain http a LAN address isn't a *secure context* and the browser would withhold what needs one (the service worker, so offline use; the File System Access picker; Web Crypto; cross-origin isolation). On localhost it serves plain http unless `--https` asks otherwise (localhost is a secure context anyway). A deployment to GitHub Pages (`npm run deploy-viewer`, above) is often the easier way to try a change on a phone. The certificates:

- **`--https self`** (what `--lan` takes alone): a self-signed certificate made on first use (`@vitejs/plugin-basic-ssl`). Each browser warns once and must be told to proceed (Chrome: "Advanced", then "Proceed"); Chrome still refuses to register a service worker under a certificate error.
- **`--https mkcert`**: a certificate from a local certificate authority that each device trusts; everything works, at the cost of installing the authority on each device. Once, on the computer running the server:

  ```sh
  brew install mkcert                  # or see https://github.com/FiloSottile/mkcert
  mkcert -install                      # trusts the local authority on this computer
  mkdir -p packages/kerne-gui/.cert
  mkcert -cert-file packages/kerne-gui/.cert/cert.pem -key-file packages/kerne-gui/.cert/key.pem \
    localhost 127.0.0.1 "$(hostname)" "$(ipconfig getifaddr en0)"   # the LAN address (macOS); add any others
  ```

  Then on each phone or tablet, install the authority's certificate, `rootCA.pem` in the directory `mkcert -CAROOT` prints (send it by mail, AirDrop or a USB cable). **Android**: Settings, Security, Encryption and credentials, Install a certificate, CA certificate (the menu names vary by maker). **iOS and iPadOS**: open the file to download the profile, install it in Settings, General, VPN and Device Management, then turn on full trust for it in Settings, General, About, Certificate Trust Settings. If the computer's LAN address changes, make the certificate again with the new one. The `.cert` directory is ignored by git.

## More

The [kerne README](https://github.com/ncotb/kerne#readme) has the architecture, the tools and the other packages. Notes for working on this package (its design rules, how its parts fit, its libraries' quirks, the browser checks, the backlog): [`docs/dev-notes.md`](https://github.com/ncotb/kerne/blob/main/packages/kerne-gui/docs/dev-notes.md), in the repository.

## License

AGPL-3.0-only (`LICENSE.txt`). Its source, and the WebAssembly modules' corresponding source, is kerne's repository at the release's tag (`V<version>`): https://github.com/ncotb/kerne/tree/main/packages/kerne-gui.
