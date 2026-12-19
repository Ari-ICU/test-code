const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const run = require('node:util').promisify(require('node:child_process').execFile);

// Only accept fixed-size luma samples. Construct our own uncompressed 24-bit
// BMP so the native reader never has to parse an uploaded file or URL.
function bitmap(luma) {
  const w = 480, h = 96;
  const out = Buffer.alloc(54 + w*h*3);
  out.write('BM');
  out.writeUInt32LE(out.length,2);
  out.writeUInt32LE(54,10);
  out.writeUInt32LE(40,14);
  out.writeInt32LE(w,18);
  out.writeInt32LE(h,22);
  out.writeUInt16LE(1,26);
  out.writeUInt16LE(24,28);
  for (let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const i=54+((h-1-y)*w+x)*3;
    out[i]=out[i+1]=out[i+2]=luma[y*w+x];
  }
  return out;
}

async function readSelection(strips, bin) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'studio-reading-'));
  try {
    const files = [];
    for (const strip of strips) {
      const file = path.join(dir,files.length+'.bmp');
      await fs.writeFile(file, bitmap(Buffer.from(strip,'base64')), {mode:0o600});
      files.push(file);
    }
    const {stdout} = await run(bin,['--langs=zh-Hans,zh-Hant',...files],{timeout:15000});
    const labels = stdout.split('\n').map(line =>
      (line.split('\t')[1] || '').replace(/[^\p{Script=Han}]/gu,'').slice(0,16));
    return [...new Set(labels.filter(Boolean))];
  } finally {
    await fs.rm(dir,{recursive:true,force:true});
  }
}
module.exports = {bitmap,readSelection};
