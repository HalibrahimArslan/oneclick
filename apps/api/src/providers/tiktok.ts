import type { AppConfig } from '../config';
import { httpRequest, ProviderError, sleep } from '../lib/http';
import { secondsFromNow, type ConnectedAccountInfo, type PlatformAppCredentials, type PublishInput, type PublishMedia, type PublishResult, type SocialProvider, type TokenSet } from './types';

const API = 'https://open.tiktokapis.com/v2';

const MB = 1024 * 1024;
/** TikTok parça sınırları: tek parça en çok 64 MB; çok parçalıda son parça 128 MB'a kadar olabilir. */
const MAX_CHUNK = 64 * MB;

/**
 * FILE_UPLOAD için dosyayı parçalara böler.
 * - 64 MB ve altı: tek parça
 * - Üstü: 64 MB'lık parçalar; parça sayısı = floor(boyut / 64 MB), son parça kalanı da alır
 */
export function planChunks(size: number): { chunkSize: number; ranges: { start: number; end: number }[] } {
  if (!Number.isFinite(size) || size <= 0) throw new Error('Video boyutu geçersiz');
  if (size <= MAX_CHUNK) return { chunkSize: size, ranges: [{ start: 0, end: size - 1 }] };
  const count = Math.floor(size / MAX_CHUNK);
  const ranges = Array.from({ length: count }, (_, i) => ({
    start: i * MAX_CHUNK,
    end: i === count - 1 ? size - 1 : (i + 1) * MAX_CHUNK - 1,
  }));
  return { chunkSize: MAX_CHUNK, ranges };
}

/**
 * TikTok Login Kit + Content Posting API (Direct Post).
 * NOT: Denetimden (audit) geçmemiş uygulamaların gönderileri yalnızca gizli (SELF_ONLY) yayınlanır.
 * Video, FILE_UPLOAD ile doğrudan yüklenir (alan adı doğrulaması gerekmez).
 * Fotoğraf gönderileri yalnızca PULL_FROM_URL destekler; medya alan adı TikTok geliştirici panelinde doğrulanmış olmalı.
 */
export class TikTokProvider implements SocialProvider {
  readonly platform = 'TIKTOK' as const;

  constructor(private readonly cfg: AppConfig) {}

  getAuthUrl({ state, redirectUri, app }: { state: string; redirectUri: string; app: PlatformAppCredentials }) {
    const u = new URL('https://www.tiktok.com/v2/auth/authorize/');
    u.searchParams.set('client_key', app.clientId);
    u.searchParams.set('scope', 'user.info.basic,video.publish');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('state', state);
    return u.toString();
  }

  private toTokenSet(d: any): TokenSet {
    return {
      accessToken: d.access_token,
      refreshToken: d.refresh_token ?? null,
      expiresAt: secondsFromNow(d.expires_in),
      refreshExpiresAt: secondsFromNow(d.refresh_expires_in),
      scopes: typeof d.scope === 'string' ? d.scope.split(',') : [],
    };
  }

  async exchangeCode({ code, redirectUri, app }: { code: string; redirectUri: string; app: PlatformAppCredentials }): Promise<ConnectedAccountInfo[]> {
    const res = await httpRequest<any>(`${API}/oauth/token/`, {
      method: 'POST',
      form: {
        client_key: app.clientId,
        client_secret: app.clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      },
    });
    if (res.data.error) throw new ProviderError(res.data.error_description ?? res.data.error, { retryable: false });
    const token = this.toTokenSet(res.data);

    const info = await httpRequest<any>(`${API}/user/info/`, {
      query: { fields: 'open_id,union_id,avatar_url,display_name' },
      headers: { authorization: `Bearer ${token.accessToken}` },
    });
    const u = info.data.data?.user ?? {};
    return [
      {
        accountType: 'TIKTOK_CREATOR',
        externalId: res.data.open_id ?? u.open_id,
        name: u.display_name ?? 'TikTok hesabı',
        username: null,
        avatarUrl: u.avatar_url ?? null,
        token,
      },
    ];
  }

  async refreshToken(token: TokenSet, app: PlatformAppCredentials): Promise<TokenSet | null> {
    if (!token.refreshToken) return null;
    const res = await httpRequest<any>(`${API}/oauth/token/`, {
      method: 'POST',
      form: {
        client_key: app.clientId,
        client_secret: app.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: token.refreshToken,
      },
    });
    if (res.data.error) {
      throw new ProviderError(res.data.error_description ?? res.data.error, { retryable: false, reauth: true });
    }
    return this.toTokenSet(res.data);
  }

  /** Composer'da gösterilmesi zorunlu: takma ad, izinli gizlilik seçenekleri, video süre sınırı. */
  async getAccountCapabilities({ accessToken }: { accessToken: string }) {
    const res = await this.call('/post/publish/creator_info/query/', accessToken, {});
    return res;
  }

  private async call(path: string, accessToken: string, json: unknown) {
    const res = await httpRequest<any>(`${API}${path}`, {
      method: 'POST',
      json,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const err = res.data?.error;
    if (err && err.code && err.code !== 'ok') {
      const retryable = ['rate_limit_exceeded', 'internal_error'].includes(err.code);
      const reauth = ['access_token_invalid', 'scope_not_authorized'].includes(err.code);
      throw new ProviderError(err.message || err.code, { retryable, reauth, code: `tiktok_${err.code}`, body: res.data });
    }
    return res.data.data ?? {};
  }

  /** Videoyu Content-Range başlığıyla parça parça PUT eder (TikTok FILE_UPLOAD). */
  private async uploadVideo(uploadUrl: string, video: PublishMedia): Promise<void> {
    const bytes = await video.read();
    const { ranges } = planChunks(bytes.length);
    for (const r of ranges) {
      await httpRequest(uploadUrl, {
        method: 'PUT',
        headers: {
          'content-type': video.mime,
          'content-range': `bytes ${r.start}-${r.end}/${bytes.length}`,
        },
        body: new Uint8Array(bytes.subarray(r.start, r.end + 1)),
        timeoutMs: 5 * 60_000,
      });
    }
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const at = input.accessToken;
    const o = input.options;
    const state = { ...input.state };

    if (!o.privacyLevel) {
      throw new ProviderError('TikTok görünürlük seçimi eksik', { retryable: false, code: 'tiktok_privacy_required' });
    }

    const video = input.media.find((m) => m.mime.startsWith('video/'));

    if (!state.publishId) {
      const creator = await this.call('/post/publish/creator_info/query/', at, {});
      const allowed: string[] = creator.privacy_level_options ?? [];
      if (allowed.length && !allowed.includes(o.privacyLevel)) {
        throw new ProviderError(
          `Bu hesap "${o.privacyLevel}" görünürlüğüne izin vermiyor. İzin verilenler: ${allowed.join(', ')}`,
          { retryable: false, code: 'tiktok_privacy_not_allowed' },
        );
      }

      const common = {
        privacy_level: o.privacyLevel,
        disable_comment: Boolean(o.disableComment),
        brand_content_toggle: Boolean(o.brandContentToggle),
        brand_organic_toggle: Boolean(o.brandOrganicToggle),
      };
      let data: any;
      if (video) {
        const size = (await video.read()).length;
        const { chunkSize, ranges } = planChunks(size);
        data = await this.call('/post/publish/video/init/', at, {
          post_info: {
            ...common,
            title: input.text.slice(0, 2200),
            disable_duet: Boolean(o.disableDuet),
            disable_stitch: Boolean(o.disableStitch),
          },
          source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunkSize, total_chunk_count: ranges.length },
        });
        if (!data.upload_url) {
          throw new ProviderError('TikTok yükleme adresi dönmedi', { retryable: false, code: 'tiktok_no_upload_url', body: data });
        }
        state.uploadUrl = data.upload_url;
        state.uploadDone = false;
      } else {
        const firstLine = input.text.split('\n')[0] ?? '';
        data = await this.call('/post/publish/content/init/', at, {
          post_info: { ...common, title: firstLine.slice(0, 90), description: input.text.slice(0, 4000), auto_add_music: true },
          source_info: {
            source: 'PULL_FROM_URL',
            photo_cover_index: 0,
            photo_images: input.media.map((m) => m.url),
          },
          post_mode: 'DIRECT_POST',
          media_type: 'PHOTO',
        });
      }
      state.publishId = data.publish_id;
      await input.saveState(state);
    }

    // Video baytlarını yükle; yeniden denemede yalnızca tamamlanmamışsa tekrarlanır
    if (video && state.uploadUrl && !state.uploadDone) {
      await this.uploadVideo(state.uploadUrl, video);
      state.uploadDone = true;
      await input.saveState(state);
    }

    // Yayın durumunu bekle
    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline) {
      const s = await this.call('/post/publish/status/fetch/', at, { publish_id: state.publishId });
      if (s.status === 'PUBLISH_COMPLETE') {
        const ids: string[] = s.publicaly_available_post_id ?? s.publicly_available_post_id ?? [];
        const postId = ids[0] ? String(ids[0]) : state.publishId;
        return {
          externalPostId: postId,
          // Gizli gönderilerin herkese açık bağlantısı olmaz
          permalink: ids[0] ? `https://www.tiktok.com/video/${ids[0]}` : null,
          raw: s,
        };
      }
      if (s.status === 'FAILED') {
        throw new ProviderError(`TikTok yayını başarısız: ${s.fail_reason ?? 'bilinmeyen neden'}`, {
          retryable: false,
          code: `tiktok_${s.fail_reason ?? 'failed'}`,
        });
      }
      await sleep(5000);
    }
    throw new ProviderError('TikTok yayını hâlâ işleniyor', { retryable: true, code: 'tiktok_processing' });
  }
}
