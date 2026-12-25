// Optional offline scale checks. Produce real binary geometry in a temporary
// directory, or pass paths to local models. No test geometry is committed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {execFileSync} = require('node:child_process');
const {chromium, webkit, firefox} = require('playwright-core');

function torus(dir, rows, columns) {
  const count = 2 * rows * columns;
  const file = path.join(dir, count + '.stl');
  const bytes = Buffer.alloc(84 + 50 * count);
  bytes.writeUInt32LE(count, 80);
  let offset = 84;
  function vertex(i, j) {
    const a = 2 * Math.PI * (i % rows) / rows;
    const b = 2 * Math.PI * (j % columns) / columns;
    const r = 1 + 0.4 * Math.cos(b);
    return [r * Math.cos(a), r * Math.sin(a), 0.4 * Math.sin(b)];
  }
  function triangle(a, b, c) {
    offset += 12;
    for (const v of [a, b, c]) for (const x of v) {
      bytes.writeFloatLE(x, offset);
      offset += 4;
    }
    offset += 2;
  }
  for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) {
    const a = vertex(i, j), b = vertex(i + 1, j);
    const c = vertex(i + 1, j + 1), d = vertex(i, j + 1);
    triangle(a, b, c);
    triangle(a, c, d);
  }
  fs.writeFileSync(file, bytes);
  return file;
}

async function check(browser, dir, files) {
  const page = await browser.newPage({offline: true});
  page.setDefaultTimeout(150000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const ready = async () => {
    await page.locator('#sheet[aria-busy=false]').waitFor();
    assert(await page.locator('#error').isHidden(), await page.locator('#error').textContent());
    assert.equal(await page.locator('.drawing').count(), 4);
    assert(await page.locator('#saveAll').isEnabled());
  };
  const start = Date.now();
  await page.goto(pathToFileURL(path.join(__dirname, 'dist/index.html')).href);
  await ready();
  console.log('First load (ms)', Date.now() - start);
  const input = page.locator('#upload');
  const original = await page.locator('#filename').textContent();
  const synthetic = !files.length;
  if (synthetic) files = [torus(dir, 100, 50), torus(dir, 250, 200), torus(dir, 500, 350)];
  await input.setInputFiles(files.at(-1));
  await page.locator('#cancel').click();
  await ready();
  assert.equal(await page.locator('#filename').textContent(), original);

  for (const file of files) {
    const started = Date.now();
    await input.setInputFiles(file);
    await ready();
    assert.equal(await page.locator('#filename').textContent(), path.basename(file));
    const stats = await page.locator('#stats').textContent();
    if (synthetic) {
      assert.equal(parseInt(stats.replaceAll(',', '')), Number(path.basename(file, '.stl')));
    }
    await page.evaluate(() => Promise.all([...document.querySelectorAll('.drawing img')].map(i => i.decode())));
    const finished = Date.now();
    const pending = page.waitForEvent('download');
    await page.locator('#saveAll').click();
    const zip = path.join(dir, 'views.zip');
    await (await pending).saveAs(zip);
    const saved = Date.now();
    execFileSync('unzip', ['-tq', zip]);
    const entries = execFileSync('unzip', ['-Z1', zip], {encoding: 'utf8'}).trim().split('\n');
    assert.deepEqual(entries, ['Plan.svg', 'Isometric.svg', 'Front.svg', 'Right.svg']);
    console.log(stats, {
      input: fs.statSync(file).size, renderMs: finished - started, exportMs: saved - finished,
      wasm: await page.locator('#elapsed').getAttribute('title'), zip: fs.statSync(zip).size
    });
  }
  assert.deepEqual(errors, []);
}

async function run() {
  const name = process.env.BROWSER || 'chrome';
  const driver = {chrome: chromium, chromium, webkit, firefox}[name];
  const browser = await driver.launch(name === 'chrome' ? {channel: 'chrome'} : {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drafting-scale-'));
  try {
    await check(browser, dir, process.argv.slice(2));
  } finally {
    await browser.close();
    fs.rmSync(dir, {recursive: true, force: true});
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
