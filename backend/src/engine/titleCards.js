const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const run = promisify(execFile);
const width = 360, height = 202;

// Locate narrow red seals beside vertical white calligraphy. Work on thumbnails
// and require a stable position across frames before doing expensive OCR.
function seal(rgb) {
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    const r = rgb[i*3];
    if (r > 98 && rgb[i*3+1] < r*.42 && rgb[i*3+2] < r*.55) mask[i] = 1;
  }
  for (let i = width*10; i < width*(height-24); i++) {
    if (!mask[i]) continue;
    const queue = [i];
    mask[i] = 0;
    let left = width, right = 0, top = height, bottom = 0;
    for (let k = 0; k < queue.length; k++) {
      const a = queue[k], x = a % width, y = Math.floor(a / width);
      left = Math.min(left,x); right = Math.max(right,x);
      top = Math.min(top,y); bottom = Math.max(bottom,y);
      for (const m of [a+1,a-1,a+width,a-width]) {
        if (mask[m]) { mask[m] = 0; queue.push(m); }
      }
    }
    const w = right-left+1, h = bottom-top+1;
    if (w < 5 || w > 17 || h < 19 || h > 95 || h <= w*2.2 ||
        queue.length < w*h*.60 || top <= 10 || bottom >= 165 || left < 32) continue;
    let white = 0;
    for (let y = top; y < bottom+30; y++) {
      for (let x = left-30; x < left; x++) {
        const m = (y*width+x)*3;
        if (rgb[m]>205 && rgb[m+1]>205 && rgb[m+2]>205) white++;
      }
    }
    if (white > 20) return { left, top, w, h };
  }
}

async function locate(video) {
  const child = spawn('ffmpeg', ['-v','error','-threads','3','-i',video,'-an','-vf',
    'fps=2,scale=360:202','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],
    {stdio:['ignore','pipe','ignore'], timeout: 600000});
  const done = new Promise(resolve => {
    child.on('error', () => resolve(false));
    child.on('close', code => resolve(code === 0));
  });
  const frameSize = width*height*3, groups = [];
  let buf = Buffer.alloc(0), frame = 0;
  for await (const chunk of child.stdout) {
    buf = Buffer.concat([buf,chunk]);
    while (buf.length >= frameSize) {
      const pos = seal(buf);
      buf = buf.subarray(frameSize);
      const at = frame++ * 500;
      if (!pos) continue;
      const prev = groups.at(-1);
      if (prev && at-prev.last <= 1000 && Math.abs(pos.left-prev.left)<5 && Math.abs(pos.top-prev.top)<5) {
        prev.last = at;
      } else groups.push({ ...pos, at, last:at });
    }
  }
  if (!await done) throw Error('Title scan failed');
  return groups.filter(g => g.last > g.at).slice(0,120);
}

async function readTitle(video, g, bin, dir) {
  // Try two and three glyph layouts. Vision reads horizontal text more reliably.
  const labels = [];
  for (const count of [2,3]) {
    const size = Math.round(g.w * (count === 2 ? 3.4 : 2.5))*5;
    const x = Math.max(0,g.left*5 - 126);
    const y = Math.min(1000-count*size, g.top*5 - 20);
    if (y < 0) continue;
    const inputs = Array.from({length:count},(_,i) => '[a'+i+']');
    const outputs = inputs.map((_,i) => '[b'+i+']');
    const filter = ['scale=1800:-2,split='+count+inputs.join(''),
      ...inputs.map((input,i) => input+'crop=120:'+size+':'+x+':'+(y+i*size)+outputs[i]),
      outputs.join('')+'hstack=inputs='+count].join(';');
    const file = path.join(dir,count+'.png');
    await run('ffmpeg',['-y','-v','error','-ss',String((g.at+230)/1000),'-i',video,
      '-filter_complex',filter,'-frames:v','1',file],{timeout:10000});
    labels.push(file);
  }
  if (!labels.length) return [];
  const { stdout } = await run(bin,['--langs=zh-Hans',...labels],{timeout:15000});
  return stdout.trimEnd().split('\n').map(line => (line.split('\t')[1] || '').replace(/\s/g,''))
    .filter(s => /^\p{Script=Han}{2,3}$/u.test(s));
}

async function cacheFile(video) {
  const file = await fs.open(video,'r');
  try {
    const { size } = await file.stat();
    const hash = crypto.createHash('sha256').update(String(size));
    for (const start of [0, Math.max(0,size-65536)]) {
      const {buffer,bytesRead} = await file.read(Buffer.alloc(65536),0,65536,start);
      hash.update(buffer.subarray(0,bytesRead));
    }
    return path.resolve(__dirname,'../../data/study-cards',hash.digest('hex')+'.json');
  } finally { await file.close(); }
}

const scans = new Map();
async function titleCards(video) {
  const file = await cacheFile(video);
  try { return JSON.parse(await fs.readFile(file,'utf8')); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (process.platform !== 'darwin') return [];
  if (scans.has(file)) return scans.get(file);
  const work = (async () => {
    const bin = require('./hardsubAligner').ensureHardsubOcrBinary();
    if (!bin) return [];
    const dir = await fs.mkdtemp(path.join(os.tmpdir(),'card-'));
    try {
      const cards = [];
      for (const g of await locate(video)) {
        const candidates = await readTitle(video,g,bin,dir);
        if (candidates.length) cards.push({at:g.at+200, side:g.left<180?'right':'left', candidates});
      }
      await fs.mkdir(path.dirname(file),{ recursive:true });
      await fs.writeFile(file,JSON.stringify(cards),{mode:0o600,flag:'wx'});
      return cards;
    } finally { await fs.rm(dir,{recursive:true,force:true}); }
  })();
  scans.set(file,work);
  try { return await work; } finally { scans.delete(file); }
}

module.exports = { titleCards, cacheFile, locate, readTitle };
