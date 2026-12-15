import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Post, Query, Req, Res, type RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../common/auth';
import { InjectContainer } from '../common/core';
import type { Container } from '../core/container';
import { checkChallenge, extractInstagramAccountIds, verifySignature } from '../core/webhooks';

/** Webhook olayından kısa süre sonra eşitlenir; art arda gelen olaylar tek işte birleşir. */
const SYNC_DELAY_MS = 3000;
export const INBOX_ACCOUNT_JOB = 'inbox-sync-account';

/**
 * Meta (Instagram) webhook uç noktaları. Oturum gerektirmez; kimlik imza ile doğrulanır.
 * Olay yükü işlenmez: yalnızca ilgili hesabın gelen kutusu eşitlemesi tetiklenir,
 * veri mevcut eşitleme koduyla çekilir (5 dakikalık yoklama yedek olarak sürer).
 */
@Controller('webhooks')
export class WebhooksController {
  constructor(@InjectContainer() private readonly c: Container) {}

  /** Meta'nın abonelik doğrulaması: doğru jeton ile hub.challenge düz metin olarak döner. */
  @Public()
  @Get('instagram')
  verify(@Query() q: Record<string, string>, @Res() res: Response) {
    const challenge = checkChallenge(q, this.c.cfg.WEBHOOK_VERIFY_TOKEN);
    if (challenge === null) throw new ForbiddenException('Doğrulama başarısız');
    res.status(200).type('text/plain').send(challenge);
  }

  @Public()
  @Post('instagram')
  @HttpCode(200)
  async receive(@Req() req: RawBodyRequest<Request>, @Body() body: unknown) {
    const raw = req.rawBody;
    if (!raw) throw new BadRequestException('Gövde okunamadı');

    const secrets = await this.c.platformApps.webhookSecrets('INSTAGRAM');
    const signature = req.header('x-hub-signature-256');
    if (!verifySignature(raw, signature, secrets)) throw new ForbiddenException('İmza geçersiz');

    const ids = extractInstagramAccountIds(body);
    if (ids.length === 0) return { ok: true, queued: 0 };

    const accounts = await this.c.prisma.socialAccount.findMany({
      where: { platform: 'INSTAGRAM', status: 'ACTIVE', externalId: { in: ids } },
      select: { id: true },
    });
    for (const a of accounts) {
      // Aynı hesap için bekleyen iş varsa yenisi eklenmez (jobId tekilleştirir)
      await this.c.queues.maintenance.add(
        INBOX_ACCOUNT_JOB,
        { accountId: a.id },
        { jobId: `inbox-account-${a.id}`, delay: SYNC_DELAY_MS, removeOnComplete: true, removeOnFail: true },
      );
    }
    return { ok: true, queued: accounts.length };
  }
}
