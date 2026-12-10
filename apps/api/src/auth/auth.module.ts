import { SmsModule } from '../sms/sms.module';
import { Module } from '@nestjs/common';
import { AppleOAuthService } from './apple-oauth.service';
import { PasswordController } from './password.controller';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { EmailService } from './email.service';
import { GoogleOAuthService } from './google-oauth.service';
import { TokenService } from './token.service';

/**
 * Auth: serves email/password registration + verification, password login,
 * password reset, Google + Apple OAuth login, and refresh-token rotation.
 *
 * Depends on the globally-provided `PrismaService` and `RedisService`, so it
 * imports SmsModule for phone reset delivery and registers {@link AuthService} plus the
 * {@link TokenService} (session issuance), {@link EmailService} (Resend
 * delivery), and the {@link GoogleOAuthService} / {@link AppleOAuthService}
 * (OAuth ID-token verification) it composes.
 */
@Module({
  imports: [SmsModule],
  controllers: [AuthController, PasswordController],
  providers: [AuthService, TokenService, EmailService, GoogleOAuthService, AppleOAuthService],
  exports: [AuthService, TokenService, EmailService],
})
export class AuthModule {}
