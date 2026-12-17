import { expect, test } from 'vitest';
import { chunks, STEP } from '../src/separate/lvw';

test('overlap-add preserves the stereo signal at a join and a partial final block', async () => {
  const length = STEP + 13;
  const left = Float32Array.from({ length }, (_, i) => Math.sin(i * 0.05));
  const right = Float32Array.from({ length }, (_, i) => Math.cos(i * 0.17));
  let received = 0;
  for await (const { offset, stems } of chunks(left, right, async (x) => {
    expect(x.length).toBe(256 * 1024 * 2);
    return new Float32Array(256 * 1024 * 4).fill(0.25);
  })) {
    expect(offset).toBe(received);
    const n = stems.vocals.left.length;
    for (const [side, input] of [
      ['left', left],
      ['right', right],
    ] as const) {
      let peak = 0;
      for (let i = 0; i < n; i++) {
        const sum = stems.vocals[side][i] + stems.bass[side][i] + stems.drums[side][i] + stems.other[side][i];
        peak = Math.max(peak, Math.abs(sum - input[offset + i]));
      }
      expect(peak).toBeLessThan(1e-5);
    }
    received += n;
  }
  expect(received).toBe(length);
}, 30000);
