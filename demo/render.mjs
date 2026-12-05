// Deterministic frame renderer for demo/index.html
// Usage: node render.mjs [outFile] [--frames N] [--start F]
import { chromium } from 'playwright';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outFile = process.argv[2] && !process.argv[2].startsWith('--')
  ? process.argv[2] : path.join(here, 'aster-demo.mp4');
const FPS = 30, DUR = 120, TOTAL = FPS * DUR; // 3600 frames
const W = 1920, H = 1080;
const FFMPEG = '/opt/homebrew/bin/ffmpeg';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H } });
await page.goto('file://' + path.join(here, 'index.html'));
await page.waitForFunction('typeof window.renderAt === "function"');

const ff = spawn(FFMPEG, [
  '-y',
  '-f', 'image2pipe',
  '-vcodec', 'mjpeg',
  '-r', String(FPS),
  '-i', '-',
  '-c:v', 'libx264',
  '-pix_fmt', 'yuv420p',
  '-crf', '18',
  '-r', String(FPS),
  '-movflags', '+faststart',
  outFile
]);
ff.stderr.on('data', () => {});

let ffError = null;
ff.on('error', e => { ffError = e; });

function writeFrame(buf) {
  return new Promise((resolve, reject) => {
    if (!ff.stdin.write(buf)) ff.stdin.once('drain', resolve);
    else resolve();
    ff.stdin.once('error', reject);
  });
}

const t0 = Date.now();
for (let i = 0; i < TOTAL; i++) {
  const t = i / FPS;
  await page.evaluate(tt => window.renderAt(tt), t);
  const shot = await page.screenshot({ type: 'jpeg', quality: 90 });
  await writeFrame(shot);
  if (i % 300 === 0) {
    const el = (Date.now() - t0) / 1000;
    console.log(`frame ${i}/${TOTAL} (${(i / el * 1).toFixed(1)} fps render)`);
  }
  if (ffError) throw ffError;
}

ff.stdin.end();
await new Promise((resolve, reject) => {
  ff.on('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg exit ' + code)));
});
await browser.close();
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${outFile}`);
