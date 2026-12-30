import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { BASE, launch, openApp, serve } from './lib.mjs';

const song = process.argv[2];
if (!song) throw new Error('Pass a stereo song at least 180 seconds long');
const server = await serve();
const browser = await launch();
try {
  const { page, ctx, problems } = await openApp(browser, 'debug&look=tan');
  let requests = 0;
  ctx.on('request', (req) => {
    if (req.url() === BASE + 'api/lvw-stems') requests++;
  });
  if (process.env.LVW_MODEL)
    await ctx.route('**/lvw-stems-fp16.onnx', (route) =>
      route.fulfill({
        path: resolve(process.env.LVW_MODEL),
        headers: { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' },
      }),
    );
  await page.route(BASE + 'benchmark', (route) => route.fulfill({ path: resolve(song) }));
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text().slice(0, 200));
  });
  const result = await page.evaluate(async () => {
    const app = window.__sp;
    const gpu = await navigator.gpu.requestAdapter();
    if (!gpu?.features.has('shader-f16')) throw new Error('WebGPU fp16 required');
    const audio = await app.ctx.decodeAudioData(await (await fetch('/benchmark')).arrayBuffer());
    const length = 44100 * 180,
      step = 192 * 1024;
    if (audio.length < length || audio.numberOfChannels !== 2 || audio.sampleRate !== 44100)
      throw new Error('Need three minutes of stereo audio');
    const run = async (shift) => {
      const channel = (i) => {
        const values = new Float32Array(length + shift);
        values.set(audio.getChannelData(i).subarray(0, length), shift);
        return values;
      };
      const input = { left: channel(0), right: channel(1) };
      const start = performance.now();
      const out = await app.split.run(input, () => {}, true, false);
      if (out.provider !== 'webgpu') throw new Error(out.provider);
      return { stems: out.stems, seconds: (performance.now() - start) / 1000 };
    };
    const { stems, seconds } = await run(0);
    const shift = 64 * 1024;
    const shifted = (await run(shift)).stems;
    const borders = {};
    let mixturePeak = 0;
    for (const name of ['vocals', 'drums', 'bass', 'other']) {
      let peak = 0;
      for (let c = 0; c < 2; c++) {
        const a = stems[name][c],
          b = shifted[name][c];
        if (a.length !== length || b.length !== length + shift) throw new Error('wrong duration');
        for (let border = step; border < length; border += step)
          for (let i = border - 2048; i < Math.min(length, border + 2048); i++)
            peak = Math.max(peak, Math.abs(a[i] - b[i + shift]));
      }
      borders[name] = peak;
    }
    for (let c = 0; c < 2; c++) {
      const target = audio.getChannelData(c);
      const [a, b, d, e] = Object.values(stems).map((pair) => pair[c]);
      for (let i = 0; i < length; i++)
        mixturePeak = Math.max(mixturePeak, Math.abs(a[i] + b[i] + d[i] + e[i] - target[i]));
    }
    return { gpu: gpu.info.vendor, seconds, rtf: seconds / 180, borders, mixturePeak };
  });
  console.log(JSON.stringify({ version: browser.version(), ...result }));
  assert.equal(requests, 0);
  assert.ok(result.rtf < 0.5 && result.mixturePeak < 1e-5 && Object.values(result.borders).every((v) => v < 1e-5));
  assert.deepEqual(problems, []);
} finally {
  await browser.close();
  server.kill();
}
