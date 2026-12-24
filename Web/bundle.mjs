import {readFileSync, writeFileSync} from 'node:fs';
import {basename} from 'node:path';
import {gzipSync} from 'node:zlib';

const source = process.argv[2] || 'Tests/DraftingCoreTests/Resources/cube-binary.stl';
const sample = readFileSync(source);
const output = 'Web/dist/index.html';
const text = name => readFileSync('Web/' + name, 'utf8');
const parts = {
  style: text('style.css'),
  app: text('app.js'),
  worker: text('worker.js'),
  zip: text('zip.js'),
  sample: sample.toString('base64'),
  filename: Buffer.from(basename(source)).toString('base64'),
  wasm: gzipSync(readFileSync('.build/web/Drafting.wasm'), {level: 9}).toString('base64')
};
const html = text('index.html').replace(/@@(\w+)@@/g, (_, key) => {
  if (!(key in parts)) throw new Error('Unknown bundle part ' + key);
  return parts[key];
});
writeFileSync(output, html);
console.log(output, 'includes', basename(source), 'and the WebAssembly engine. Keep private models local.');
