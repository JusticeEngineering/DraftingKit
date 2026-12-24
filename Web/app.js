'use strict';
const byId = id => document.getElementById(id);
const base64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const workerURL = URL.createObjectURL(new Blob([byId('worker').textContent], {type: 'text/javascript'}));
const sample = new File(
  [base64(byId('sample').textContent)],
  new TextDecoder().decode(base64(byId('sample').dataset.name))
);
const defaults = {units: 1000, scale: 10, hidden: 'front'};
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
  save(new Blob([view.svg], {type: 'image/svg+xml'}), view.name + '.svg');
}

function preview(view) {
  // Only the Swift serializer supplies markup. Screen line weights are set
  // by CSS on this copy. Never reserialize it to produce a download.
  const doc = new DOMParser().parseFromString(view.svg, 'image/svg+xml');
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
    button.title = label;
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
  byId('units').value = units;
  byId('scale').value = scale;
  byId('isoScale').textContent = 'Isometric exports at 1:' + (scale * 2);
  document.querySelector('input[value="' + hidden + '"]').checked = true;
}

function display(result) {
  const {source, options, triangles, size, views, elapsed} = result;
  sheet.replaceChildren(...views.map(card));
  const title = source.name.replace(/\.stl$/i, '').replace(/[-_]+/g, ' ');
  byId('title').textContent = title || 'Drawing sheet';
  byId('filename').textContent = source.name;
  byId('filename').title = source.name;
  byId('stats').textContent = triangles.toLocaleString() + ' triangles · Z up';
  byId('legend').hidden = options.hidden === 'off';
  for (const [i, key] of ['width', 'depth', 'height'].entries()) {
    byId(key).textContent = size[i].toLocaleString('en-US', {maximumFractionDigits: 2}) + ' mm';
  }
  byId('elapsed').textContent = Math.max(1, Math.round(elapsed)) + ' ms';
  if (dialog.open) showDetail(detailIndex);
}

function finish(error) {
  active?.worker?.terminate();
  clearTimeout(active?.timer);
  active = null;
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
  active?.worker?.terminate();
  clearTimeout(active?.timer);
  const job = active = {source};
  setControls(options);
  sheet.setAttribute('aria-busy', 'true');
  sheet.inert = true;
  byId('saveAll').disabled = true;
  byId('status').classList.remove('ready');
  byId('status').textContent = 'Drawing…';
  byId('error').hidden = true;
  if (source.size > 16 * 1024 * 1024) {
    finish('Choose an STL under 16 MiB for this preview.');
    return;
  }
  job.timer = setTimeout(() => finish('Drawing timed out. Try a simpler STL.'), 60000);
  try {
    modulePromise ||= compileEngine();
    const [module, bytes] = await Promise.all([modulePromise, source.arrayBuffer()]);
    if (active !== job) return;
    job.worker = new Worker(workerURL);
    job.worker.onmessage = ({data}) => {
      if (active !== job) return;
      if (!data.error) {
        current = {...data, source, options};
        display(current);
      }
      finish(data.error);
    };
    job.worker.onerror = () => {
      if (active === job) finish('The browser could not run the WebAssembly worker.');
    };
    job.worker.postMessage({module, bytes: new Uint8Array(bytes), ...options}, [bytes]);
  } catch (error) {
    console.error(error);
    if (active === job) finish('Could not open this drawing. Check the file and use a current WebAssembly browser.');
  }
}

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
