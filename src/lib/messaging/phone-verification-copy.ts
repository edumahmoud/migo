/** Describe the configured channel without assuming an OTP was delivered. */
export function phoneVerificationHintKey(channel: unknown, smsProvider: unknown): string {
  switch (channel) {
    case 'telegram': return 'otp.verificationHintTelegram';
    case 'authevo': return 'otp.verificationHintWhatsApp';
    case 'sms': return smsProvider === 'stub' ? 'otp.verificationHintSmsStub' : 'otp.verificationHintSms';
    default: return 'otp.verificationHintDefault';
  }
}
