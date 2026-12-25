// The Swift reactor only needs entropy, a clock and empty args/environment.
// No preopened directories, filesystem, network or process capabilities.
function browserWASI(memory) {
  const view = () => new DataView(memory().buffer);
  const empty = (count, size) => {
    view().setUint32(count, 0, true);
    view().setUint32(size, 0, true);
    return 0;
  };
  const badFD = () => 8; // WASI EBADF
  return {
    args_sizes_get: empty, environ_sizes_get: empty,
    args_get: () => 0, environ_get: () => 0,
    random_get(start, length) {
      const bytes = new Uint8Array(memory().buffer, start, length);
      for (let i = 0; i < length; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
      return 0;
    },
    clock_res_get(_, result) {
      view().setBigUint64(result, 1000000n, true);
      return 0;
    },
    clock_time_get(id, _, result) {
      const ns = id === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.floor(performance.now() * 1e6));
      view().setBigUint64(result, ns, true);
      return 0;
    },
    fd_close: badFD, fd_fdstat_get: badFD, fd_prestat_get: badFD,
    fd_prestat_dir_name: badFD, fd_read: badFD, fd_seek: badFD,
    fd_write: badFD, path_open: badFD, poll_oneoff: () => 52,
    proc_exit(code) { throw new Error('Swift exited with code ' + code); }
  };
}

// Compute the ZIP checksum here while the original Swift bytes are available.
// Downloads can then reuse immutable Blobs without decoding or copying the SVG.
const crcTable = Uint32Array.from({length: 256}, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});

function crc32(parts) {
  let crc = -1;
  for (const bytes of parts) {
    for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
  }
  return ~crc;
}

// Keep physical dimensions, print line weights and vector coordinates intact.
// A standalone browser otherwise opens a large sheet on its top-left corner.
const screenStyle = new TextEncoder().encode(`  <style>
    @media screen {
      svg:root { width: 96vw; height: 96vh; margin: 2vh 2vw; display: block; }
      svg:root polyline { vector-effect: non-scaling-stroke; stroke-width: 1.25px; stroke-linecap: round; }
      svg:root .hidden polyline { stroke-width: 0.75px; stroke-dasharray: 4px 3px; }
    }
  </style>
`);
const denseThreshold = 512 * 1024;

function exportView(bytes, text) {
  const [, width, height] = text.match(/^<svg width="([^"]+)mm" height="([^"]+)mm"/);
  const paperSize = [width, height].map(v => Number(v).toFixed(1)).join(' × ') + ' mm';
  const parts = [bytes];
  if (width > 210 || height > 150 || bytes.length > denseThreshold) {
    // Split at the ASCII header so even large drawings need no re-encoding.
    const start = bytes.indexOf(10) + 1;
    parts.splice(0, 1, bytes.subarray(0, start), screenStyle, bytes.subarray(start));
  }
  return {svg: new Blob(parts, {type: 'image/svg+xml'}), checksum: crc32(parts), paperSize};
}

// Dense views can have hundreds of thousands of polylines. Draw only the
// screen copy in batches off the UI thread, keeping every vertex in the SVG.
async function makePreview(svg, text) {
  if (svg.size <= denseThreshold) return {markup: text};
  if (typeof OffscreenCanvas === 'undefined') return {bitmap: svg};
  const [, w, h] = text.match(/viewBox="0 0 (\S+) ([^"]+)"/);
  const scale = 2048 / Math.max(w, h);
  const canvas = new OffscreenCanvas(Math.ceil(w * scale), Math.ceil(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx || !canvas.convertToBlob) return {bitmap: svg};
  ctx.scale(scale, scale);
  ctx.lineCap = ctx.lineJoin = 'round';
  // Input is exclusively DraftingCore's numeric SVG serializer.
  for (const group of text.matchAll(/<g class="(visible|hidden)"[^>]*>([\s\S]*?)<\/g>/g)) {
    const hidden = group[1] === 'hidden';
    ctx.strokeStyle = hidden ? '#788c99' : '#102c40';
    ctx.lineWidth = (hidden ? 1.25 : 2.5) / scale;
    ctx.setLineDash(hidden ? [8 / scale, 6 / scale] : []);
    let batch = [];
    for (const line of group[2].matchAll(/<polyline points="([^"]+)"/g)) {
      batch.push('M' + line[1]);
      if (batch.length === 1024) {
        ctx.stroke(new Path2D(batch.join('')));
        batch = [];
      }
    }
    if (batch.length) ctx.stroke(new Path2D(batch.join('')));
  }
  const bitmap = await canvas.convertToBlob();
  canvas.width = canvas.height = 1;
  return {bitmap};
}

// Ask for a single transferable chunk at a time. A file:// page and its
// blob worker can have distinct opaque origins in WebKit.
function readChunk(offset) {
  return new Promise(resolve => {
    self.onmessage = ({data}) => resolve(data);
    postMessage({offset});
  });
}

self.onmessage = async ({data: {module, byteLength, units, scale, hidden}}) => {
  try {
    // Both reserve and parseMesh take a signed wasm32 Int.
    if (byteLength > 0x7fffffff) {
      postMessage({error: 'This file exceeds the 2 GiB address range of the STL reader.'});
      return;
    }
    const {exports: engine} = await WebAssembly.instantiate(module, {
      wasi_snapshot_preview1: browserWASI(() => engine.memory)
    });
    engine._initialize();
    const start = performance.now();
    const address = engine.reserve(byteLength);
    const input = new Uint8Array(engine.memory.buffer, address, byteLength);
    let offset = 0;
    while (offset < byteLength) {
      const bytes = await readChunk(offset);
      input.set(new Uint8Array(bytes), offset);
      offset += bytes.byteLength;
    }
    self.onmessage = null;
    postMessage({progress: 'Building mesh…'});
    const triangles = engine.parseMesh(byteLength);
    if (!triangles) {
      postMessage({error: 'No usable triangles found. Choose a valid ASCII or binary STL.'});
      return;
    }
    // STL carries no units. Auto is a displayed estimate for parts and
    // furniture. Always honor a manual unit choice, including on reimport.
    const extent = [0, 1, 2].map(i => engine.extent(i));
    const unitSize = units || (Math.max(...extent) >= 10 ? 1 : 1000);
    const size = extent.map(length => length * unitSize);
    const views = [];
    for (const [index, name] of ['Plan', 'Isometric', 'Front', 'Right'].entries()) {
      postMessage({progress: (index + 1) + ' of 4 · ' + name});
      const denominator = name === 'Isometric' ? scale * 2 : scale;
      const dashed = hidden === 'all' || (hidden === 'front' && name === 'Front');
      const length = engine.renderView(index, unitSize, denominator, Number(dashed));
      if (!length) {
        postMessage({error: 'Could not project the ' + name + ' view. Try a solid Z-up model.'});
        return;
      }
      const output = new Uint8Array(engine.memory.buffer, engine.outputAddress(), length);
      const text = new TextDecoder().decode(output);
      const file = exportView(output, text);
      const preview = await makePreview(file.svg, text);
      views.push({name, denominator, ...file, ...preview});
    }
    postMessage({triangles, unitSize, size, views, memory: engine.memory.buffer.byteLength, elapsed: performance.now() - start});
  } catch (error) {
    console.error(error);
    postMessage({error: 'This model could not be drawn. Try a smaller STL or simplify its geometry.'});
  }
};
