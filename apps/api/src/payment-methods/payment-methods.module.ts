import { Module } from '@nestjs/common';
import { PaymentMethodsController } from './payment-methods.controller';
import { PaymentMethodsService } from './payment-methods.service';

/**
 * A gym's own payment methods (Settings → Payment methods). The tenant-scoped
 * Prisma client and tenant context come from the app-wide `TenantModule`; the
 * POS sale path checks a sale's method with the exported `resolveSaleMethod`
 * function, so no other module needs this one's providers.
 */
@Module({
  controllers: [PaymentMethodsController],
  providers: [PaymentMethodsService],
  exports: [PaymentMethodsService],
})
export class PaymentMethodsModule {}
