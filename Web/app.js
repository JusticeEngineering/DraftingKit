'use strict';
const byId = id => document.getElementById(id);
const base64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const workerURL = URL.createObjectURL(new Blob([byId('worker').textContent], {type: 'text/javascript'}));
const sample = new File(
  [base64(byId('sample').textContent)],
  new TextDecoder().decode(base64(byId('sample').dataset.name))
);
const defaults = {units: 0, scale: 10, hidden: 'front'};
const dialog = document.querySelector('dialog');
const sheet = byId('sheet');
let modulePromise, active, current, detailIndex;

async function compileEngine() {
  const compressed = new Blob([base64(byId('wasm').textContent)]);
  const stream = compressed.stream().pipeThrough(new DecompressionStream('gzip'));
  return WebAssembly.compile(await new Response(stream).arrayBuffer());
}

function save(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function saveView(view) {
  save(view.svg, view.name + '.svg');
}

function preview(view) {
  if (view.bitmap) {
    const image = new Image();
    image.alt = '';
    image.src = view.url ||= URL.createObjectURL(view.bitmap);
    return image;
  }
  // Only the Swift serializer supplies markup. Screen line weights are set
  // by CSS on this copy. Never reserialize it to produce a download.
  const doc = new DOMParser().parseFromString(view.markup, 'image/svg+xml');
  const svg = document.importNode(doc.documentElement, true);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

function showDetail(index) {
  detailIndex = (index + 4) % 4;
  const view = current.views[detailIndex];
  byId('detailTitle').textContent = view.name + ' · 1:' + view.denominator;
  byId('detail').replaceChildren(preview(view));
  if (!dialog.open) dialog.showModal();
}

function card(view, index) {
  const item = byId('card').content.firstElementChild.cloneNode(true);
  item.querySelector('h3').textContent = view.name;
  item.querySelector('.number').textContent = '0' + (index + 1);
  item.querySelector('.ratio').textContent = '1:' + view.denominator;
  item.querySelector('.drawing').append(preview(view));
  for (const button of item.querySelectorAll('button')) {
    const download = button.classList.contains('download');
    const label = download ? 'Download ' + view.name + ' SVG' : 'Enlarge ' + view.name;
    button.title = download ? label + ' · ' + view.paperSize : label;
    button.setAttribute('aria-label', label);
    button.onclick = () => download ? saveView(view) : showDetail(index);
  }
  return item;
}

function settings() {
  return {
    units: Number(byId('units').value),
    scale: Number(byId('scale').value),
    hidden: document.querySelector('input[name=hidden]:checked').value
  };
}

function setControls({units, scale, hidden}) {
  byId('autoUnits').textContent = current && units === 0
    ? 'Auto · ' + (current.unitSize === 1 ? 'Millimeters (mm)' : 'Meters (m)')
    : 'Auto (estimate)';
  byId('unitsHint').textContent = units === 0
    ? 'Estimated units. Check dimensions below.'
    : 'Manual units apply to new files too.';
  byId('units').value = units;
  byId('scale').value = scale;
  byId('isoScale').textContent = 'Isometric exports at 1:' + (scale * 2);
  document.querySelector('input[value="' + hidden + '"]').checked = true;
}

function display(result) {
  const {source, options, triangles, size, views, elapsed} = result;
  sheet.replaceChildren(...views.map(card));
  byId('filename').textContent = source.name;
  byId('filename').title = source.name;
  byId('stats').textContent = triangles.toLocaleString() + ' triangles · Z up';
  byId('legend').hidden = options.hidden === 'off';
  for (const [i, key] of ['width', 'depth', 'height'].entries()) {
    byId(key).textContent = size[i].toLocaleString('en-US', {maximumFractionDigits: 2}) + ' mm';
  }
  byId('elapsed').textContent = elapsed < 1000 ? Math.max(1, Math.round(elapsed)) + ' ms' : (elapsed / 1000).toFixed(1) + ' s';
  byId('elapsed').title = Math.ceil(result.memory / 1048576) + ' MiB peak WebAssembly memory';
  if (dialog.open) showDetail(detailIndex);
}

function stopWorker() {
  active?.worker?.terminate();
  clearTimeout(active?.timer);
  active = null;
}

function finish(error) {
  stopWorker();
  byId('cancel').hidden = true;
  if (!current) byId('filename').textContent = 'No model selected';
  byId('title').textContent = current?.source.name.replace(/\.stl$/i, '').replace(/[-_]+/g, ' ') || 'Drawing sheet';
  setControls(current?.options || defaults);
  sheet.setAttribute('aria-busy', 'false');
  sheet.inert = false;
  byId('saveAll').disabled = !current;
  byId('status').classList.toggle('ready', Boolean(current));
  byId('status').textContent = current ? '4 SVGs ready' : 'No views';
  byId('error').hidden = !error;
  byId('error').textContent = error ? error + (current ? ' Previous drawing retained.' : '') : '';
}

async function draw(source, options = settings()) {
  stopWorker();
  const job = active = {source};
  setControls(options);
  sheet.setAttribute('aria-busy', 'true');
  sheet.inert = true;
  byId('saveAll').disabled = true;
  byId('status').classList.remove('ready');
  byId('title').textContent = source.name;
  byId('cancel').hidden = false;
  byId('error').hidden = true;
  function progress(message) {
    byId('status').textContent = message;
    clearTimeout(job.timer);
    job.timer = setTimeout(() => {
      if (active === job) finish('No progress for two minutes. Try simplifying the mesh.');
    }, 120000);
  }
  progress('Opening STL…');
  try {
    modulePromise ||= compileEngine();
    const module = await modulePromise;
    if (active !== job) return;
    job.worker = new Worker(workerURL);
    job.worker.onmessage = async ({data}) => {
      if (active !== job) return;
      if (data.offset !== undefined) {
        try {
          const end = Math.min(data.offset + 4 * 1024 * 1024, source.size);
          const bytes = await source.slice(data.offset, end).arrayBuffer();
          if (active !== job) return;
          if (bytes.byteLength !== end - data.offset) throw new Error('Incomplete file');
          progress('Reading STL · ' + Math.round(end / source.size * 100) + '%');
          job.worker.postMessage(bytes, [bytes]);
        } catch {
          if (active === job) finish('Unable to read the STL. Open the file again.');
        }
        return;
      }
      if (data.progress) return progress(data.progress);
      if (!data.error) {
        for (const view of current?.views || []) {
          if (view.url) URL.revokeObjectURL(view.url);
        }
        current = {...data, source, options};
        display(current);
      }
      finish(data.error);
    };
    job.worker.onerror = () => {
      if (active === job) finish('The browser could not run the WebAssembly worker.');
    };
    job.worker.postMessage({module, byteLength: source.size, ...options});
  } catch (error) {
    console.error(error);
    if (active === job) finish('Could not open this drawing. Check the file and use a current WebAssembly browser.');
  }
}

byId('cancel').onclick = () => finish();
byId('saveAll').onclick = () => save(zipViews(current.views), current.source.name.replace(/\.stl$/i, '') + '-views.zip');
byId('open').onclick = () => byId('upload').click();
byId('upload').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) draw(file);
};
byId('reset').onclick = () => draw(sample, defaults);
for (const field of document.querySelectorAll('select,input[type=radio]')) {
  field.onchange = () => draw(active?.source || current?.source || sample);
}
byId('closeDetail').onclick = () => dialog.close();
byId('saveOne').onclick = () => saveView(current.views[detailIndex]);
byId('prev').onclick = () => showDetail(detailIndex - 1);
byId('next').onclick = () => showDetail(detailIndex + 1);
dialog.onkeydown = event => {
  if (event.key === 'ArrowLeft') showDetail(detailIndex - 1);
  if (event.key === 'ArrowRight') showDetail(detailIndex + 1);
};
window.ondragover = event => {
  event.preventDefault();
  if (!dialog.open && event.dataTransfer.types.includes('Files')) byId('drop').hidden = false;
};
window.ondragleave = event => {
  if (!event.relatedTarget) byId('drop').hidden = true;
};
window.ondrop = event => {
  event.preventDefault();
  byId('drop').hidden = true;
  const file = event.dataTransfer.files[0];
  if (file && !dialog.open) draw(file);
};
draw(sample, defaults);
