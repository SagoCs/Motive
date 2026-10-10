const { app, BrowserWindow } = require('electron');
const { readFileSync, writeFileSync, mkdirSync } = require('fs');
const { join, dirname } = require('path');

const ROOT = join(__dirname, '..');
const SVG = readFileSync(join(ROOT, 'design', 'logos', 'spark-orbit.svg'), 'utf8');
const SIZES = [256, 128, 96, 64, 48, 32, 24, 16];
const TILE = '#05070f';

const page = `<!doctype html><html><body><script>
  const svg = ${JSON.stringify(SVG)};
  const svgBlob = new Blob([svg], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(svgBlob);
  window.render = async () => {
    const img = new Image();
    const loaded = new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    img.src = url;
    await loaded;
    const out = [];
    for (const size of ${JSON.stringify(SIZES)}) {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = ${JSON.stringify(TILE)};
      const radius = size * 0.22;
      ctx.beginPath();
      ctx.roundRect(0, 0, size, size, radius);
      ctx.fill();
      const box = size * 0.74;
      const w = box;
      const h = (img.height / img.width) * box;
      if (h > box) {
        const scaled = box / h;
        ctx.drawImage(img, (size - w * scaled) / 2, (size - h * scaled) / 2, w * scaled, h * scaled);
      } else {
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      }
      out.push({ size, png: canvas.toDataURL('image/png').split(',')[1] });
    }
    return out;
  };
</script></body></html>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
  const frames = await win.webContents.executeJavaScript('window.render()', true);
  await win.destroy();

  const pngs = new Map();
  for (const { size, png } of frames) {
    pngs.set(size, Buffer.from(png, 'base64'));
  }

  const outDir = join(ROOT, 'dist');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'icon.png'), pngs.get(256));

  const used = SIZES.filter((s) => pngs.has(s));
  const headerSize = 6 + used.length * 16;
  let offset = headerSize;
  const entries = [];
  for (const size of used) {
    const data = pngs.get(size);
    entries.push({ size, data, offset });
    offset += data.length;
  }
  const ico = Buffer.alloc(offset);
  ico.writeUInt16LE(0, 0);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(used.length, 4);
  let at = 6;
  for (const { size, data, offset: off } of entries) {
    ico.writeUInt8(size >= 256 ? 0 : size, at);
    ico.writeUInt8(size >= 256 ? 0 : size, at + 1);
    ico.writeUInt8(0, at + 2);
    ico.writeUInt8(0, at + 3);
    ico.writeUInt16LE(1, at + 4);
    ico.writeUInt16LE(32, at + 6);
    ico.writeUInt32LE(data.length, at + 8);
    ico.writeUInt32LE(off, at + 12);
    at += 16;
  }
  for (const { data, offset: off } of entries) {
    data.copy(ico, off);
  }
  writeFileSync(join(outDir, 'icon.ico'), ico);
  console.log('icon.ico written:', used.join('/'), 'bytes:', ico.length);
  app.quit();
});
