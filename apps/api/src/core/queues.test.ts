import { describe, expect, it } from 'vitest';
import { MAINTENANCE_JOB_OPTIONS } from './queues';

describe('bakım kuyruğu iş seçenekleri', () => {
  // Her dakika çalışan zamanlayıcı işleri (sweeper vb.) bitmiş kayıt bırakır.
  // Sınırlanmazsa Redis'te sonsuza kadar birikir (ücretsiz katmanlarda bellek dolar).
  it('tamamlanan işleri sayıyla sınırlar', () => {
    const o = MAINTENANCE_JOB_OPTIONS.removeOnComplete;
    expect(typeof o).toBe('object');
    expect((o as { count: number }).count).toBeGreaterThan(0);
    expect((o as { count: number }).count).toBeLessThanOrEqual(100);
  });

  it('başarısız işleri hata ayıklama için saklar ama sınırlar', () => {
    const o = MAINTENANCE_JOB_OPTIONS.removeOnFail;
    expect(typeof o).toBe('object');
    expect((o as { count: number }).count).toBeGreaterThan(0);
    expect((o as { count: number }).count).toBeLessThanOrEqual(1000);
  });
});
