import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Post,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { OnlinePaymentsService } from './online-payments.service';
import { ProviderRefundService } from './provider-refund.service';

/**
 * `POST /webhooks/bog` — Bank of Georgia's server callback (`callback_url`), sent for
 * payments and refunds alike. Public and tokenless, like `/webhooks/flitt`: the body
 * only says which order to look at, and its state is re-read from the bank with the
 * gym's own credentials. Replies `200` once handled, `400` for a bad signature or
 * body, `404` for an unknown order. The body is never logged: it carries the masked
 * card and the payer's name.
 */
@Controller('webhooks/bog')
export class BogWebhookController {
  private readonly logger = new Logger(BogWebhookController.name);

  constructor(
    private readonly payments: OnlinePaymentsService,
    private readonly refunds: ProviderRefundService,
  ) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.OK)
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('callback-signature') signature: string | undefined,
    @Body() payload: unknown,
  ): Promise<{ received: true }> {
    const { verdict, orderId } = await this.payments.handleBogCallback({
      rawBody: request.rawBody,
      signature,
      payload,
    });
    if (verdict === 'unknown_order') {
      throw new NotFoundException({ message: 'Not found', code: 'NOT_FOUND' });
    }
    if (verdict === 'bad_request' || !orderId) {
      throw new BadRequestException({ message: 'Invalid callback', code: 'INVALID_CALLBACK' });
    }
    try {
      await this.refunds.settleOrder(orderId);
    } catch (error) {
      // The sweep reads it again.
      this.logger.warn(
        `Refunds of order ${orderId} not settled (${error instanceof Error ? error.name : 'error'})`,
      );
    }
    return { received: true };
  }
}
