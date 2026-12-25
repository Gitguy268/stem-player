declare module 'demucs-web' {
  export const CONSTANTS: { SAMPLE_RATE: number; DEFAULT_MODEL_URL: string };
  export class DemucsProcessor {
    constructor(options: {
      ort: unknown;
      sessionOptions?: Record<string, unknown>;
      onProgress?: (p: { progress: number } | number) => void;
    });
    loadModel(source: ArrayBuffer | string): Promise<unknown>;
    separate(
      left: Float32Array,
      right: Float32Array,
    ): Promise<Record<string, { left: Float32Array; right: Float32Array }>>;
  }
}

declare module 'demucs-web/fft' {
  export function stft(signal: Float32Array, fft: number, hop: number): { real: Float32Array; imag: Float32Array };
  export function istft(
    real: Float32Array,
    imag: Float32Array,
    frames: number,
    bins: number,
    fft: number,
    hop: number,
  ): Float32Array;
}
