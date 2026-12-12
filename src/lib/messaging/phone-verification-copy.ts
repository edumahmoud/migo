/** Describe the configured channel without assuming an OTP was delivered. */
export function phoneVerificationHintKey(channel: unknown, smsProvider: unknown): string {
  switch (channel) {
    case 'telegram': return 'otp.verificationHintTelegram';
    case 'authevo': return 'otp.verificationHintWhatsApp';
    case 'sms': return smsProvider === 'stub' ? 'otp.verificationHintSmsStub' : 'otp.verificationHintSms';
    default: return 'otp.verificationHintDefault';
  }
}

/** The action names the configured route, not a delivery outcome. */
export function phoneUpdateButtonKey(channel: unknown): string {
  switch (channel) {
    case 'telegram': return 'settings.updatePhoneTelegram';
    case 'authevo': return 'settings.updatePhoneWhatsApp';
    case 'sms': return 'settings.updatePhoneSms';
    default: return 'settings.updatePhoneAuto';
  }
}
