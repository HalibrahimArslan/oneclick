import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkChallenge, extractInstagramAccountIds, verifySignature } from './webhooks';

const sign = (body: string, secret: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

describe('verifySignature (Meta X-Hub-Signature-256)', () => {
  const body = Buffer.from('{"object":"instagram","entry":[]}');

  it('doğru secret ile imzalanmış gövdeyi kabul eder', () => {
    expect(verifySignature(body, sign(body.toString(), 's3cret'), ['s3cret'])).toBe(true);
  });

  it('adaylardan biri eşleşiyorsa kabul eder (birden fazla uygulama)', () => {
    expect(verifySignature(body, sign(body.toString(), 'ikinci'), ['birinci', 'ikinci'])).toBe(true);
  });

  it('yanlış secret, bozuk gövde ve eksik başlığı reddeder', () => {
    expect(verifySignature(body, sign(body.toString(), 'baska'), ['s3cret'])).toBe(false);
    expect(verifySignature(Buffer.from('{"object":"x"}'), sign(body.toString(), 's3cret'), ['s3cret'])).toBe(false);
    expect(verifySignature(body, undefined, ['s3cret'])).toBe(false);
    expect(verifySignature(body, '', ['s3cret'])).toBe(false);
  });

  it('sha256= öneki olmayan ya da uzunluğu farklı imzayı reddeder', () => {
    const hex = createHmac('sha256', 's3cret').update(body).digest('hex');
    expect(verifySignature(body, hex, ['s3cret'])).toBe(false);
    expect(verifySignature(body, 'sha256=abcd', ['s3cret'])).toBe(false);
  });

  it('secret listesi boşsa reddeder', () => {
    expect(verifySignature(body, sign(body.toString(), 's3cret'), [])).toBe(false);
  });
});

describe('checkChallenge (Meta doğrulama çağrısı)', () => {
  it('subscribe + doğru token ile challenge değerini döndürür', () => {
    expect(checkChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'tok', 'hub.challenge': '12345' }, 'tok')).toBe('12345');
  });

  it('yanlış token, yanlış mod ya da eksik challenge null döndürür', () => {
    expect(checkChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'yanlis', 'hub.challenge': '1' }, 'tok')).toBeNull();
    expect(checkChallenge({ 'hub.mode': 'unsubscribe', 'hub.verify_token': 'tok', 'hub.challenge': '1' }, 'tok')).toBeNull();
    expect(checkChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'tok' }, 'tok')).toBeNull();
  });

  it('sunucuda token tanımlı değilse hiçbir çağrıyı kabul etmez', () => {
    expect(checkChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '1' }, undefined)).toBeNull();
    expect(checkChallenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'undefined', 'hub.challenge': '1' }, undefined)).toBeNull();
  });
});

describe('extractInstagramAccountIds', () => {
  it('instagram nesnesindeki benzersiz hesap kimliklerini verir', () => {
    const ids = extractInstagramAccountIds({
      object: 'instagram',
      entry: [
        { id: '17841452910210581', changes: [{ field: 'comments' }] },
        { id: '17841452910210581', messaging: [{}] },
        { id: '17841400000000000' },
      ],
    });
    expect(ids.sort()).toEqual(['17841400000000000', '17841452910210581']);
  });

  it('instagram dışı nesneleri ve bozuk yükleri yok sayar', () => {
    expect(extractInstagramAccountIds({ object: 'page', entry: [{ id: '1' }] })).toEqual([]);
    expect(extractInstagramAccountIds({ object: 'instagram' })).toEqual([]);
    expect(extractInstagramAccountIds(null)).toEqual([]);
    expect(extractInstagramAccountIds('x')).toEqual([]);
    expect(extractInstagramAccountIds({ object: 'instagram', entry: [{ id: 5 }, {}, null] })).toEqual([]);
  });
});
