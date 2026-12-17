import assert from 'node:assert/strict';
import { BASE, launch, openApp, serve } from './lib.mjs';

if (!process.env.LVW_MODEL) throw new Error('Set LVW_MODEL to the local fp16 file');
const server = await serve();
const browser = await launch();
try {
  for (const look of ['tan', 'v2']) {
    const { ctx, page } = await openApp(browser, 'debug&look=' + look);
    let posts = 0;
    ctx.on('request', (req) => {
      if (req.url() === BASE + 'api/lvw-stems') posts++;
    });
    await ctx.route('**/lvw-stems-fp16.onnx', (route) => route.abort());
    await page.click('#open-manage');
    assert.equal(await page.isVisible('#lvw-server'), false);
    await page.check('#lvw');
    const file = Buffer.alloc(44 + 44100 * 2);
    file.write('RIFF');
    file.writeUInt32LE(file.length - 8, 4);
    file.write('WAVEfmt ', 8);
    file.writeUInt32LE(16, 16);
    file.writeUInt16LE(1, 20);
    file.writeUInt16LE(1, 22);
    file.writeUInt32LE(44100, 24);
    file.writeUInt32LE(88200, 28);
    file.writeUInt16LE(2, 32);
    file.writeUInt16LE(16, 34);
    file.write('data', 36);
    file.writeUInt32LE(file.length - 44, 40);
    for (let i = 0; i < 44100; i++) file.writeInt16LE(Math.round(10000 * Math.sin(i * 0.05)), 44 + 2 * i);
    const add = () => page.setInputFiles('#file-input', { name: 'Probe.wav', mimeType: 'audio/wav', buffer: file });
    await add();
    await page.waitForFunction(() => document.querySelector('#split-text').textContent.includes('Could not'));
    assert.equal(posts, 0);
    await page.check('#lvw-server');
    await add();
    await page.waitForFunction(() => window.__sp.lib.custom.some((m) => m.title === 'Probe'), null, { timeout: 60000 });
    assert.equal(posts, 1);
    console.log(look, 'passed');
    await ctx.close();
  }
} finally {
  await browser.close();
  server.kill();
}
