import { describe, expect, it } from 'vitest';
import { planChunks } from './tiktok';

const MB = 1024 * 1024;

describe('planChunks (TikTok FILE_UPLOAD parça kuralları)', () => {
  it('küçük dosya tek parça olur', () => {
    const p = planChunks(102_123);
    expect(p.chunkSize).toBe(102_123);
    expect(p.ranges).toEqual([{ start: 0, end: 102_122 }]);
  });

  it('64 MB ve altı tek parça olur', () => {
    const p = planChunks(64 * MB);
    expect(p.ranges).toHaveLength(1);
    expect(p.ranges[0]).toEqual({ start: 0, end: 64 * MB - 1 });
  });

  it('64 MB üstü 64 MB parçalara bölünür, son parça kalanı alır', () => {
    const size = 150 * MB;
    const p = planChunks(size);
    expect(p.chunkSize).toBe(64 * MB);
    // floor(150 / 64) = 2 parça; son parça 86 MB (128 MB sınırının altında)
    expect(p.ranges).toHaveLength(2);
    expect(p.ranges[0]).toEqual({ start: 0, end: 64 * MB - 1 });
    expect(p.ranges[1]).toEqual({ start: 64 * MB, end: size - 1 });
  });

  it('parçalar boşluksuz ve çakışmasız tüm dosyayı kaplar', () => {
    const size = 300 * MB + 12345;
    const p = planChunks(size);
    expect(p.ranges[0]!.start).toBe(0);
    for (let i = 1; i < p.ranges.length; i++) {
      expect(p.ranges[i]!.start).toBe(p.ranges[i - 1]!.end + 1);
    }
    expect(p.ranges.at(-1)!.end).toBe(size - 1);
    // son parça 128 MB'ı geçmemeli
    const last = p.ranges.at(-1)!;
    expect(last.end - last.start + 1).toBeLessThanOrEqual(128 * MB);
  });

  it('boş dosyayı reddeder', () => {
    expect(() => planChunks(0)).toThrow();
  });
});
