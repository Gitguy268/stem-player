import * as ort from 'onnxruntime-web';
import { chunks, type Predict } from './lvw';
import { DemucsProcessor, CONSTANTS } from 'demucs-web';
import wasmUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm?url';
import mjsUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs?url';

export type ToWorker = { lvw?: boolean; server?: string; left: Float32Array; right: Float32Array };
export type FromWorker =
  | { t: 'download'; loaded: number; total: number }
  | { t: 'cached' }
  | { t: 'prepare' }
  | { t: 'ready' }
  | { t: 'provider'; name: string }
  | { t: 'progress'; value: number }
  | { t: 'done'; result: Record<string, { left: Float32Array; right: Float32Array }> }
  | { t: 'error'; message: string };

const post = (m: FromWorker, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

const MODEL_NAME = 'htdemucs_embedded.onnx';

/** The model is saved once in private browser storage. */
async function modelBuffer(): Promise<ArrayBuffer> {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('models', { create: true });
  try {
    const f = await (await dir.getFileHandle(MODEL_NAME)).getFile();
    if (f.size > 100e6) {
      post({ t: 'cached' });
      return await f.arrayBuffer();
    }
  } catch {
    /* not there yet */
  }
  const res = await fetch(CONSTANTS.DEFAULT_MODEL_URL);
  if (!res.ok || !res.body) throw new Error(`Model download failed (${res.status})`);
  const total = Number(res.headers.get('content-length') ?? 0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    post({ t: 'download', loaded, total });
  }
  const out = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  try {
    const h = await dir.getFileHandle(MODEL_NAME, { create: true });
    const w = await h.createWritable();
    await w.write(out);
    await w.close();
  } catch (e) {
    console.warn('Model could not be cached', e);
  }
  return out.buffer;
}

const lvwHash = '2568560a9a7a80000b213abdc3e0236e134e9c4571c7cadb985788b86d61d031';
const lvwUrl =
  'https://huggingface.co/Lucasgitguy-co/LvW-Stems/resolve/28f5c09a028692230ed783438f9815082534c291/lvw-stems-fp16.onnx';

async function localModel() {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
  if (!(await gpu?.requestAdapter())?.features.has('shader-f16'))
    throw new Error('LvW-Stems requires WebGPU with fp16');
  const response = await fetch(lvwUrl, { cache: 'force-cache' });
  if (!response.ok) throw new Error('LvW-Stems download failed');
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') !== lvwHash)
    throw new Error('Invalid LvW-Stems model');
  return ort.InferenceSession.create(bytes, {
    executionProviders: ['webgpu'],
    extra: { session: { disable_cpu_ep_fallback: '1' } },
  });
}

async function lvwSplit({ left, right, server }: ToWorker) {
  post({ t: 'prepare' });
  let session: ort.InferenceSession | undefined;
  let remote = false;
  const predict: Predict = async (features) => {
    if (!remote) {
      try {
        if (!session) {
          session = await localModel();
          post({ t: 'provider', name: 'webgpu' });
        }
        const { masks } = await session.run({ features: new ort.Tensor('float32', features, [1, 256, 1024, 2]) });
        if (!(masks.data instanceof Float32Array) || !masks.data.every(Number.isFinite))
          throw new Error('Invalid model output');
        return masks.data;
      } catch (err) {
        if (!server) throw err;
        remote = true;
        post({ t: 'provider', name: 'server' });
      }
    }
    const res = await fetch(server!, {
      method: 'POST',
      mode: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: features.buffer as ArrayBuffer,
    });
    if (!res.ok || res.headers.get('content-length') !== '4194304') throw new Error('LvW-Stems server unavailable');
    const data = new Float32Array(await res.arrayBuffer());
    if (!data.every((v) => v >= 0 && v <= 1)) throw new Error('Invalid server masks');
    return data;
  };
  const result: Record<string, { left: Float32Array; right: Float32Array }> = {};
  for await (const { offset, stems } of chunks(left, right, predict)) {
    for (const [name, part] of Object.entries(stems)) {
      const pair = (result[name] ??= { left: new Float32Array(left.length), right: new Float32Array(left.length) });
      pair.left.set(part.left, offset);
      pair.right.set(part.right, offset);
    }
    post({ t: 'progress', value: (offset + stems.vocals.left.length) / left.length });
  }
  return result;
}

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  try {
    ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
    // Threads need cross-origin isolation. WebGPU does not, so this only slows the fallback.
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
    if (e.data.lvw) {
      const result = await lvwSplit(e.data);
      post(
        { t: 'done', result },
        Object.values(result).flatMap((p) => [p.left.buffer, p.right.buffer]),
      );
      return;
    }
    const hasGpu =
      !!(navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu &&
      !!(await (navigator as never as { gpu: { requestAdapter(): Promise<unknown> } }).gpu.requestAdapter());
    const provider = hasGpu ? 'webgpu' : 'wasm';
    post({ t: 'provider', name: provider });
    const proc = new DemucsProcessor({
      ort,
      sessionOptions: { executionProviders: hasGpu ? ['webgpu', 'wasm'] : ['wasm'] },
      onProgress: (p: { progress: number } | number) =>
        post({ t: 'progress', value: typeof p === 'number' ? p : p.progress }),
    });
    const buffer = await modelBuffer();
    post({ t: 'prepare' });
    await proc.loadModel(buffer);
    post({ t: 'ready' });
    const result = await proc.separate(e.data.left, e.data.right);
    const transfer: Transferable[] = [];
    for (const k of Object.keys(result)) transfer.push(result[k].left.buffer, result[k].right.buffer);
    post({ t: 'done', result }, transfer);
  } catch (err) {
    post({ t: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
