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

self.onmessage = async ({data: {module, bytes, units, scale, hidden}}) => {
  try {
    const {exports: engine} = await WebAssembly.instantiate(module, {
      wasi_snapshot_preview1: browserWASI(() => engine.memory)
    });
    engine._initialize();
    const start = performance.now();
    const address = engine.reserve(bytes.length);
    new Uint8Array(engine.memory.buffer, address, bytes.length).set(bytes);
    const triangles = engine.parseMesh(bytes.length);
    if (!triangles) {
      postMessage({error: 'No usable triangles found. Choose a valid ASCII or binary STL.'});
      return;
    }
    const size = [0, 1, 2].map(i => engine.extent(i) * units);
    const views = [];
    for (const [index, name] of ['Plan', 'Isometric', 'Front', 'Right'].entries()) {
      const denominator = name === 'Isometric' ? scale * 2 : scale;
      const dashed = hidden === 'all' || (hidden === 'front' && name === 'Front');
      const length = engine.renderView(index, units, denominator, Number(dashed));
      if (!length) {
        postMessage({error: 'Could not project the ' + name + ' view. Try a solid Z-up model.'});
        return;
      }
      const output = new Uint8Array(engine.memory.buffer, engine.outputAddress(), length);
      views.push({name, denominator, svg: new TextDecoder().decode(output)});
    }
    postMessage({triangles, size, views, elapsed: performance.now() - start});
  } catch (error) {
    console.error(error);
    postMessage({error: 'This model could not be drawn. Try a smaller STL or simplify its geometry.'});
  }
};
