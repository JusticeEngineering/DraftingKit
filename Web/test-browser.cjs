// Run after build.sh. Optional arguments are a native SVG directory and
// a second STL (a different revision) to exercise live reprojection.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium, firefox, webkit} = require('playwright-core');

const [references, revision] = process.argv.slice(2);
const engine = process.env.BROWSER || 'chrome';
const output = path.join(__dirname, 'dist', engine);
const resources = path.join(__dirname, '..', 'Tests/DraftingCoreTests/Resources');
const names = ['Plan', 'Isometric', 'Front', 'Right'];

async function test(browser) {
  fs.mkdirSync(output, {recursive: true});
  const context = await browser.newContext({offline: true, viewport: {width: 1440, height: 918}});
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url())) errors.push('Network request: ' + request.url());
  });
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text().slice(0, 250));
  });
  const ready = async (valid = true) => {
    await page.locator('#sheet[aria-busy=false]').waitFor();
    assert.equal(await page.locator('#error').isHidden(), valid, await page.locator('#error').textContent());
    assert.equal(await page.locator('.drawing svg').count(), 4);
  };
  const download = async (button, filename, folder = output) => {
    const pending = page.waitForEvent('download');
    await button.click();
    const file = await pending;
    if (filename) assert.equal(file.suggestedFilename(), filename);
    fs.mkdirSync(folder, {recursive: true});
    const target = path.join(folder, file.suggestedFilename());
    await file.saveAs(target);
    return target;
  };
  const upload = async (file, valid) => {
    await page.locator('#upload').setInputFiles(file);
    await ready(valid);
  };
  const views = () => page.locator('.drawing svg').evaluateAll(nodes => nodes.map(n => n.outerHTML));

  await page.goto(pathToFileURL(path.join(__dirname, 'dist/index.html')).href);
  await ready();
  const original = await views();
  const report = {browser: engine, version: browser.version(), offline: true,
                  elapsed: await page.locator('#elapsed').textContent(), drawings: []};
  await page.screenshot({path: path.join(output, 'sheet.png'), fullPage: true});
  const archive = await download(page.locator('#saveAll'));
  for (const name of names) {
    const filename = name + '.svg';
    const file = await download(page.getByRole('button', {name: 'Download ' + name + ' SVG'}), filename);
    const data = fs.readFileSync(file);
    assert.match(data.toString(), /^<svg width="[\d.e+-]+mm" height="[\d.e+-]+mm"/);
    assert(data.includes('<polyline'));
    assert(data.equals(execFileSync('unzip', ['-p', archive, filename])), filename + ' ZIP mismatch');
    if (references) {
      const native = fs.readFileSync(path.join(references, filename));
      assert(data.equals(native), filename + ' native byte mismatch');
    }
    report.drawings.push({filename, bytes: data.length, polylines: data.toString().split('<polyline').length - 1,
                          nativeBytesEqual: references ? true : undefined});
  }

  await page.locator('.drawing').first().click();
  await page.keyboard.press('ArrowRight');
  assert.match(await page.locator('#detailTitle').textContent(), /Isometric/);
  await page.keyboard.press('Escape');
  assert(await page.locator('dialog').isHidden());
  await page.locator('#scale').selectOption('5');
  await ready();
  assert.deepEqual(await page.locator('.ratio').allTextContents(), ['1:5', '1:10', '1:5', '1:5']);
  assert.notDeepEqual(await views(), original);
  await page.locator('input[value=off]').check();
  await ready();
  assert.equal(await page.locator('#sheet .hidden').count(), 0);
  await page.locator('input[value=all]').check();
  await ready();
  assert((await page.locator('#sheet .hidden').count()) > 0);
  await page.locator('#units').selectOption('1');
  await ready();
  await page.locator('#reset').click();
  await ready();
  assert.deepEqual(await views(), original);

  if (revision) {
    const width = await page.locator('#width').textContent();
    await upload(revision);
    const revised = await views();
    report.revision = {width, revisedWidth: await page.locator('#width').textContent(),
      changedViews: names.filter((_, i) => revised[i] !== original[i])};
    assert.notEqual(report.revision.revisedWidth, width);
    assert(report.revision.changedViews.length > 0);
  }
  await upload(path.join(resources, 'cube-binary.stl'));
  const cube = await views();
  assert.match(await page.locator('#stats').textContent(), /^12 triangles/);
  await upload(path.join(resources, 'cube-ascii.stl'));
  assert.deepEqual(await views(), cube);
  await checkStandalone(page, upload, download);
  await page.locator('#units').selectOption('0');
  await ready();
  await upload(path.join(resources, 'cube-ascii.stl'));
  assert.deepEqual(await views(), cube);
  await page.evaluate(() => {
    const payload = new DataTransfer();
    payload.items.add(new File([new Uint8Array(84).fill(255)], 'broken.stl'));
    window.dispatchEvent(new DragEvent('drop', {dataTransfer: payload}));
  });
  await ready(false);
  assert.deepEqual(await views(), cube);
  await page.locator('#reset').click();
  await ready();
  await upload({name: 'bad.stl', mimeType: 'model/stl', buffer: Buffer.alloc(84, 255)}, false);
  assert.deepEqual(await views(), original);
  await page.locator('#reset').click();
  await ready();
  assert.deepEqual(await views(), original);
  await page.setViewportSize({width: 390, height: 820});
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({path: path.join(output, 'mobile.png'), fullPage: true});
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'verification.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(report);
}

// A valid SVG and a valid ZIP can both open on a blank corner. Exercise
// the downloaded document itself, including screen and print layout.
async function checkStandalone(page, upload, download) {
  const buffer = fs.readFileSync(path.join(resources, 'cube-binary.stl'));
  for (let i = 84; i < buffer.length; i += 50) {
    for (let j = i + 12; j < i + 48; j += 4) {
      buffer.writeFloatLE(buffer.readFloatLE(j) * 656, j);
    }
  }
  await upload({name: 'large.stl', mimeType: 'model/stl', buffer});
  assert.equal(await page.locator('#width').textContent(), '656 mm');
  const plan = page.getByRole('button', {name: 'Download Plan SVG'});
  assert.match(await plan.getAttribute('title'), /67\.1 × 67\.1 mm/);
  await page.locator('#units').selectOption('1000');
  await page.locator('#sheet[aria-busy=false]').waitFor();
  assert.equal(await page.locator('#width').textContent(), '656,000 mm');
  const file = await download(plan, 'Plan.svg', path.join(output, 'oversize'));
  const doc = await page.context().newPage();
  try {
    await doc.setViewportSize({width: 1002, height: 665});
    await doc.goto(pathToFileURL(file).href);
    const bounds = await doc.locator('svg').boundingBox();
    assert(bounds.width <= 1002 && bounds.height <= 665);
    const image = await doc.screenshot();
    const ink = await page.evaluate(async data => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] < 220 && pixels[i + 3] > 0) count++;
      }
      return count;
    }, image.toString('base64'));
    assert(ink > 1000, 'The downloaded SVG should have visible ink at normal browser zoom');
    const width = parseFloat(await doc.locator('svg').getAttribute('width'));
    assert(Math.abs(width - 65601.48) < 0.01);
    await doc.emulateMedia({media: 'print'});
    const print = await doc.locator('svg').boundingBox();
    assert(Math.abs(print.width - width * 96 / 25.4) < 1, 'Physical print scale must survive screen fitting');
  } finally {
    await doc.close();
  }
}

async function run() {
  const driver = {chrome: chromium, chromium, webkit, firefox}[engine];
  const browser = await driver.launch(engine === 'chrome' ? {channel: 'chrome'} : {});
  try {
    await test(browser);
  } finally {
    await browser.close();
  }
}
run().catch(error => {
  console.error(error.message.slice(0, 600), error.stack?.split('\n').filter(line => line.includes('.cjs')).slice(-3));
  process.exitCode = 1;
});
