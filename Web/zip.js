// A store-only ZIP for the four fixed ASCII filenames. No server or dependencies.
function zipViews(views) {
  const files = [], directory = [];
  const encoder = new TextEncoder();
  let offset = 0;
  for (const {name, svg} of views) {
    const filename = encoder.encode(name + '.svg');
    const bytes = encoder.encode(svg);
    let crc = -1;
    for (const byte of bytes) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(12, 33, true); // 1980-01-01
    header.setUint32(14, ~crc, true);
    header.setUint32(18, bytes.length, true);
    header.setUint32(22, bytes.length, true);
    header.setUint16(26, filename.length, true);
    files.push(header, filename, bytes);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    new Uint8Array(entry.buffer, 6, 26).set(new Uint8Array(header.buffer, 4));
    entry.setUint32(42, offset, true);
    directory.push(entry, filename);
    offset += header.byteLength + filename.length + bytes.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, views.length, true);
  end.setUint16(10, views.length, true);
  end.setUint32(12, directory.reduce((n, item) => n + item.byteLength, 0), true);
  end.setUint32(16, offset, true);
  return new Blob([...files, ...directory, end], {type: 'application/zip'});
}
