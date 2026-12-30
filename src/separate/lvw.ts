import { stft, istft } from 'demucs-web/fft';
import type { Stem } from '../spec/common';

const FFT = 4096,
  HOP = 1024,
  BINS = 2049,
  FRAMES = 256,
  GUARD = 32;
export const STEP = (FRAMES - GUARD * 2) * HOP;
const names: Stem[] = ['vocals', 'drums', 'bass', 'other'];
export type Predict = (features: Float32Array) => Promise<Float32Array>;

// The model sees 22 neighbouring frames on each side. Discard its edges after Hann overlap-add.
export async function* chunks(left: Float32Array, right: Float32Array, predict: Predict) {
  if (!left.length || left.length !== right.length) throw new Error('Expected stereo samples');
  for (let offset = 0; offset < left.length; offset += STEP) {
    const first = offset - GUARD * HOP;
    const pair = [left, right].map((channel) => {
      const padded = new Float32Array((FRAMES - 1) * HOP + FFT);
      padded.set(channel.subarray(Math.max(0, first), first + padded.length), Math.max(0, -first));
      return stft(padded, FFT, HOP);
    });
    const input = new Float32Array(FRAMES * 1024 * 2);
    let at = 0;
    for (let t = 0; t < FRAMES; t++) {
      for (let f = 0; f < 1024; f++) {
        const i = t * BINS + f;
        const l = Math.log1p(64 * Math.hypot(pair[0].real[i], pair[0].imag[i]));
        const r = Math.log1p(64 * Math.hypot(pair[1].real[i], pair[1].imag[i]));
        input[at++] = (l + r) * 0.5;
        input[at++] = Math.abs(l - r);
      }
    }
    const masks = await predict(input);
    if (masks.length !== FRAMES * 1024 * 4) throw new Error('Invalid mask dimensions');
    const size = Math.min(STEP, left.length - offset);
    const stems = {} as Record<Stem, { left: Float32Array; right: Float32Array }>;
    const real = new Float32Array(FRAMES * BINS),
      imag = new Float32Array(real.length);
    for (const [s, name] of names.entries()) {
      const channels = pair.map((spec) => {
        for (let t = 0; t < FRAMES; t++) {
          let high = 0;
          for (let f = 0; f < BINS; f++) {
            const i = t * BINS + f;
            const m = f < 1024 ? masks[(t * 1024 + f) * 4 + s] : high / 1024;
            if (f < 1024) high += m;
            real[i] = spec.real[i] * m;
            imag[i] = spec.imag[i] * m;
          }
        }
        const audio = istft(real, imag, FRAMES, BINS, FFT, HOP);
        return audio.slice(GUARD * HOP, GUARD * HOP + size);
      });
      stems[name] = { left: channels[0], right: channels[1] };
    }
    yield { offset, stems };
  }
}
