import { describe, expect, it } from 'bun:test';
import { kashierSessionUrl, parseKashierSessionUrl } from '@/lib/payment/in-app-checkout';

describe('parseKashierSessionUrl', () => {
  it('reads the session id and mode back out of the URL we build', () => {
    expect(parseKashierSessionUrl(kashierSessionUrl('abc-123', 'test'))).toEqual({ sessionId: 'abc-123', mode: 'test' });
    expect(parseKashierSessionUrl(kashierSessionUrl('abc-123', 'live'))).toEqual({ sessionId: 'abc-123', mode: 'live' });
  });

  it('ignores anything that is not a Kashier session URL', () => {
    expect(parseKashierSessionUrl(null)).toBeNull();
    expect(parseKashierSessionUrl('')).toBeNull();
    expect(parseKashierSessionUrl('not a url')).toBeNull();
    expect(parseKashierSessionUrl('https://accept.paymob.com/unifiedcheckout/?publicKey=x')).toBeNull();
    expect(parseKashierSessionUrl('https://payments.kashier.io/other/abc')).toBeNull();
  });

  it('decodes an escaped session id', () => {
    expect(parseKashierSessionUrl('https://payments.kashier.io/session/a%2Fb?mode=test')).toEqual({ sessionId: 'a/b', mode: 'test' });
  });
});
