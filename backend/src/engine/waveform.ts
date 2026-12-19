import { spawn } from 'node:child_process';

// Read mono PCM incrementally. Keep only one peak per 100 ms and never
// buffer the complete soundtrack in the Node process.
export function readWaveform(file: string): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-nostdin','-v','error','-i',file,'-map','0:a:0',
      '-vn','-ac','1','-ar','8000','-f','u8','pipe:1'],
      {stdio:['ignore','pipe','ignore'],timeout:180000});
    const peaks: number[] = [];
    let count = 0, peak = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      for (const byte of chunk) {
        peak = Math.max(peak, Math.abs(byte - 128));
        if (++count === 800) {
          peaks.push(peak);
          count = peak = 0;
        }
      }
    });
    child.on('error', reject);
    child.on('close', code => {
      if (count) peaks.push(peak);
      if (code || code === null || !peaks.length) reject(new Error('Cannot read the source audio'));
      else resolve(peaks);
    });
  });
}
