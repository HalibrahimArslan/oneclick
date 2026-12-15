import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Meta webhook yardımcıları (saf fonksiyonlar; ağ ya da veritabanı yok).
 * Instagram olayları bir "ipucu"dur: gerçek veri mevcut gelen kutusu eşitlemesiyle çekilir.
 */

/**
 * X-Hub-Signature-256 başlığını doğrular: "sha256=" + HMAC-SHA256(ham gövde, uygulama secret'ı).
 * Birden fazla uygulama olabileceği için adaylardan biri eşleşirse geçerlidir.
 * Karşılaştırma sabit sürelidir.
 */
export function verifySignature(rawBody: Buffer, header: string | undefined, secrets: string[]): boolean {
  if (!header || !header.startsWith('sha256=') || secrets.length === 0) return false;
  const given = Buffer.from(header.slice('sha256='.length), 'hex');
  if (given.length !== 32) return false;
  return secrets.some((secret) => {
    const expected = createHmac('sha256', secret).update(rawBody).digest();
    return timingSafeEqual(given, expected);
  });
}

/** Meta'nın abonelik doğrulama çağrısına yanıt: doğruysa challenge, değilse null. */
export function checkChallenge(query: Record<string, unknown>, expectedToken: string | undefined): string | null {
  if (!expectedToken) return null;
  if (query['hub.mode'] !== 'subscribe') return null;
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];
  if (typeof token !== 'string' || typeof challenge !== 'string' || challenge === '') return null;
  const a = Buffer.from(token);
  const b = Buffer.from(expectedToken);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return challenge;
}

/** Olay yükündeki benzersiz Instagram hesap kimliklerini (entry[].id) çıkarır. */
export function extractInstagramAccountIds(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const p = payload as { object?: unknown; entry?: unknown };
  if (p.object !== 'instagram' || !Array.isArray(p.entry)) return [];
  const ids = new Set<string>();
  for (const e of p.entry) {
    const id = (e as { id?: unknown } | null)?.id;
    if (typeof id === 'string' && id) ids.add(id);
  }
  return [...ids];
}
