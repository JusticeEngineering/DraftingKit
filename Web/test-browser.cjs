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
  const page = await browser.newPage({offline: true, viewport: {width: 1440, height: 918}});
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
  const download = async (button, filename) => {
    const pending = page.waitForEvent('download');
    await button.click();
    const file = await pending;
    if (filename) assert.equal(file.suggestedFilename(), filename);
    const target = path.join(output, file.suggestedFilename());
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
