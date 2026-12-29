import { createVerify } from 'node:crypto';

/**
 * Bank of Georgia's callback key, published at
 * https://api.bog.ge/docs/en/payments/standard-process/callback — one key for every
 * merchant, so it proves the bank sent the body, not which gym it is about.
 */
export const BOG_CALLBACK_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu4RUyAw3+CdkS3ZNILQh
zHI9Hemo+vKB9U2BSabppkKjzjjkf+0Sm76hSMiu/HFtYhqWOESryoCDJoqffY0Q
1VNt25aTxbj068QNUtnxQ7KQVLA+pG0smf+EBWlS1vBEAFbIas9d8c9b9sSEkTrr
TYQ90WIM8bGB6S/KLVoT1a7SnzabjoLc5Qf/SLDG5fu8dH8zckyeYKdRKSBJKvhx
tcBuHV4f7qsynQT+f2UYbESX/TLHwT5qFWZDHZ0YUOUIvb8n7JujVSGZO9/+ll/g
4ZIWhC1MlJgPObDwRkRd8NFOopgxMcMsDIZIoLbWKhHVq67hdbwpAq9K9WMmEhPn
PwIDAQAB
-----END PUBLIC KEY-----`;

/** `Callback-Signature`: base64 SHA256withRSA over the exact bytes received. */
export function verifyBogSignature(
  rawBody: Buffer,
  signature: string,
  publicKey: string = BOG_CALLBACK_PUBLIC_KEY,
): boolean {
  try {
    return createVerify('RSA-SHA256').update(rawBody).verify(publicKey, signature, 'base64');
  } catch {
    return false;
  }
}
