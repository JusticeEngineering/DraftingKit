# DraftingKit in the browser

The preview draws four SVGs directly from a Z-up STL. The standalone HTML
contains the compressed Swift WebAssembly module, a worker, the interface,
and the selected sample STL. Open it from disk. No server or network connection
is needed. Models you choose in the page stay in browser memory.

## Build

Use a matching [Swift.org toolchain and WebAssembly SDK](https://www.swift.org/documentation/articles/wasm-getting-started.html)
with Node.js. Tested on macOS with Swift 6.3.3 and Node 24. Use the Swift.org
compiler and its bundled linker on your PATH. Point `WASM_SDK` at the directory
containing `WASI.sdk` and `swift.xctoolchain` inside the extracted bundle.

From the repository root, with the toolchain on PATH, run

```sh
export WASM_SDK="/path/to/swift-6.3.3-RELEASE_wasm.artifactbundle/swift-6.3.3-RELEASE_wasm/wasm32-unknown-wasip1"
bash Web/build.sh
```

Open **Web/dist/index.html**. The default sample is the binary cube test
fixture. Pass an optional path to package a different sample.

```sh
bash Web/build.sh /path/to/sample.stl
```

The **entire source STL is embedded** in the resulting HTML. Keep custom
builds private unless the model can be shared. Outputs under `Web/dist/`
and `.build/` are ignored by Git. To change the sample without recompiling
the engine, run `node Web/bundle.mjs /path/to/sample.stl`.

## Drawing conventions

STL has no unit metadata. **Auto** estimates units from the longest dimension
of the model. It assumes millimeters for extents of 10 or more and meters for
smaller values. Check the displayed dimensions and choose a specific unit
if needed. A manual selection applies to subsequent imports until changed.
The dimension readout and SVG width and height are in millimeters. Hover
over a view's download button to see its dimensions on paper.

| View | DraftingCore azimuth | Elevation | Default scale | Hidden lines |
| --- | ---: | ---: | ---: | --- |
| Plan | −90° | 90° | 1:10 | Off |
| Isometric | −45° | 35.264° | 1:20 | Off |
| Front | −90° | 0° | 1:10 | On |
| Right | 0° | 0° | 1:10 | Off |

The isometric view uses half the selected print scale. Visible lines are
1.05 pt and hidden lines are 0.42 pt with a 4 pt / 3 pt dash pattern.
Each edge of the image has a 2.1 pt margin. Screen previews fit the available
space. Exported drawings wider than 210 mm, taller than 150 mm, or larger
than 512 KiB include a screen-only stylesheet that fits the drawing to the
browser window and keeps the strokes readable. Physical dimensions, vector
coordinates, and print line weights stay intact.

Click any view to enlarge it. Use the arrow keys to cycle and Escape to close.
Open or drop an ASCII or binary STL to redraw. **Restore sample** resets the
source and all settings.

## Implementation and limits

`Bridge.swift` and the files in `Sources/DraftingCore` compile together into
a WASI reactor. A Web Worker parses and welds the input once per drawing set.
It calls `makeLineDrawing` and the Swift SVG serializer for each projection.
The page compiles the module once, gives each job a fresh worker and terminates
superseded jobs. The WASI adapter in `worker.js` provides no filesystem access.

The worker requests 4 MiB chunks and copies each into Swift's input buffer.
The page shows file reading, mesh building and projection progress. **Cancel**
stops the worker and restores the last complete set. The same happens after
two minutes without a progress update. Memory depends on geometry, hidden
lines and browser limits. The entire mesh must fit in WebAssembly memory.
The signed wasm32 byte count cannot represent files of 2 GiB or more.

For SVGs over 512 KiB, the worker draws a 2048-pixel preview with
`OffscreenCanvas` when available. This keeps large collections of line
elements out of the page. Individual downloads and ZIP entries contain the
same complete vector drawing. Hover over the elapsed time to see the worker's
WebAssembly memory high-water mark, which excludes browser and graphics memory.

## Offline browser tests

The tests use Node, Playwright Core, an installed Chrome, and the `unzip`
command. After building, run from the repository root

```sh
npm install --prefix Web --no-save --no-package-lock playwright-core@1.66.1
node Web/test-browser.cjs
```

To compare each browser download byte for byte with a native drawing, supply
a directory containing `Plan.svg`, `Isometric.svg`, `Front.svg`, and `Right.svg`.
Optionally pass a second STL with a different width for the revision test.

```sh
node Web/test-browser.cjs /path/to/native/ /path/to/wider.stl
Web/node_modules/.bin/playwright-core install webkit firefox
BROWSER=webkit node Web/test-browser.cjs /path/to/native/
BROWSER=firefox node Web/test-browser.cjs /path/to/native/
```

The tests disable networking, compare individual downloads with ZIP entries,
open an oversized SVG to check screen visibility and print dimensions,
exercise controls and error recovery, and save downloads, screenshots and
`verification.json` under `Web/dist/<browser>/`. Only the test runner reads
native reference SVGs.

Run `node Web/test-scale.cjs` to generate temporary binary STL fixtures of
10,000, 100,000 and 350,000 triangles. The largest is 17,500,084 bytes.
The test checks cancellation, all four projections and ZIP integrity, and
reports first load, render time, WebAssembly memory and export time. The
same `BROWSER` setting applies. To use your own large files, pass their paths
as arguments. The test removes its temporary files when it exits.
