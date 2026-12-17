import { readFile } from 'node:fs/promises';
import * as ort from 'onnxruntime-web';

let session,
  busy = false;

export async function separate(req, res, port) {
  const host = req.headers.host;
  if (!['localhost:' + port, '127.0.0.1:' + port].includes(host) || req.headers.origin !== 'http://' + host)
    return res.writeHead(403).end();
  if (
    req.method !== 'POST' ||
    req.headers['content-type'] !== 'application/octet-stream' ||
    req.headers['content-length'] !== '2097152'
  )
    return res.writeHead(400).end();
  if (busy) return res.writeHead(503).end();
  busy = true;
  try {
    const features = new Float32Array(524288);
    const bytes = new Uint8Array(features.buffer);
    let at = 0;
    for await (const chunk of req) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    if (at !== bytes.length || !features.every((v) => v >= 0 && v < 32)) return res.writeHead(400).end();
    session ??= await ort.InferenceSession.create(await readFile(process.env.LVW_MODEL), {
      executionProviders: ['wasm'],
    });
    const { masks } = await session.run({ features: new ort.Tensor('float32', features, [1, 256, 1024, 2]) });
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': masks.data.byteLength,
      'Cache-Control': 'no-store',
    });
    res.end(Buffer.from(masks.data.buffer, masks.data.byteOffset, masks.data.byteLength));
  } catch {
    res.writeHead(500).end();
  } finally {
    busy = false;
  }
}
