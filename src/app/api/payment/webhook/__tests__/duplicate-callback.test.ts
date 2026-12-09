import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
/**
 * A gateway retries a callback it thinks we missed. The same transaction must
 * be handled once: the second delivery is answered as a duplicate before any
 * money code runs, so it cannot mark an order twice, book a second ledger row
 * or take a second refund.
 */
import { describe, it, expect, mock, beforeEach } from 'bun:test';

const seenEventKeys = new Set<string>();
let orderUpdates = 0;
let eventsInserts = 0;

const mockHandleWebhook = mock(async () => ({
  success: true,
  provider: 'paymob',
  orderId: 'order-1',
  paymentReference: 'ref-1',
  providerTransactionId: 'txn-777',
  amount: 300,
  currency: 'EGP',
  status: 'failed' as const,
  paidAt: '2026-12-08T00:00:00Z',
  metadata: {},
}));

mock.module('@/lib/payment', () => ({
  PaymentService: { handleWebhook: mockHandleWebhook },
  isPaymentError: (err: unknown) => err instanceof Error && 'code' in err,
}));

mock.module('@/lib/payment/logger', () => ({ logPaymentEvent: () => {} }));

function chain(table: string) {
  const api: Record<string, unknown> = {
    select: () => api,
    eq: () => api,
    is: () => api,
    in: () => api,
    order: () => api,
    range: () => api,
    limit: () => api,
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => ({ data: null, error: null }),
    update: () => {
      if (table === 'orders') orderUpdates += 1;
      return { eq: () => ({ eq: async () => ({ data: null, error: null }) }), then: (r: (v: unknown) => void) => r({ data: null, error: null }) };
    },
    insert: (row: { event_key?: string }) => {
      if (table === 'payment_webhook_events') {
        eventsInserts += 1;
        const key = String(row.event_key ?? '');
        if (seenEventKeys.has(key)) {
          return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key value' } });
        }
        seenEventKeys.add(key);
        return Promise.resolve({ data: null, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
    then: (r: (v: unknown) => void) => r({ data: [], error: null }),
  };
  return api;
}

mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient(({ supabaseServer: { from: (t: string) => chain(t), rpc: async () => ({ data: { success: true }, error: null }) } })));

const { POST } = await import('@/app/api/payment/webhook/route');

function request(body: string) {
  const url = new URL('http://localhost/api/payment/webhook?provider=paymob&gateway_id=gw-1');
  const headers = new Headers();
  headers.set('Content-Type', 'application/json');
  return {
    nextUrl: { searchParams: url.searchParams, origin: 'http://localhost' },
    headers,
    text: async () => body,
    json: async () => JSON.parse(body),
  } as unknown as import('next/server').NextRequest;
}

const BODY = JSON.stringify({ type: 'TRANSACTION', obj: { id: 777, success: false, order: { id: 55 } } });

beforeEach(() => {
  seenEventKeys.clear();
  orderUpdates = 0;
  eventsInserts = 0;
  mockHandleWebhook.mockClear();
});

describe('a gateway callback delivered twice', () => {
  it('answers duplicate the second time and touches nothing', async () => {
    const first = await POST(request(BODY));
    const firstJson = (await first.json()) as { ok?: boolean; duplicate?: boolean };
    expect(firstJson.duplicate).toBeUndefined();
    const updatesAfterFirst = orderUpdates;

    const second = await POST(request(BODY));
    const secondJson = (await second.json()) as { ok?: boolean; duplicate?: boolean };
    expect(secondJson).toEqual({ ok: true, duplicate: true });

    // The repeat changed nothing: no second order update, no second booking.
    expect(orderUpdates).toBe(updatesAfterFirst);
    expect(eventsInserts).toBe(2);
    expect(seenEventKeys.size).toBe(1);
  });

  it('keys the event on the verified transaction id, so a differently shaped replay still matches', async () => {
    await POST(request(BODY));
    const replayWithOtherBody = await POST(
      request(JSON.stringify({ type: 'TRANSACTION', obj: { id: 777, success: true, order: { id: 55 }, extra: 'retry' } })),
    );
    expect(await replayWithOtherBody.json()).toEqual({ ok: true, duplicate: true });
    expect(seenEventKeys.size).toBe(1);
  });

  it('a different transaction is not treated as a duplicate', async () => {
    await POST(request(BODY));
    mockHandleWebhook.mockImplementationOnce(async () => ({
      success: true, provider: 'paymob', orderId: 'order-2', paymentReference: 'ref-2',
      providerTransactionId: 'txn-888', amount: 100, currency: 'EGP', status: 'failed' as const,
      paidAt: '2026-12-08T00:00:00Z', metadata: {},
    }));
    const other = await POST(request(JSON.stringify({ type: 'TRANSACTION', obj: { id: 888, success: false } })));
    const json = (await other.json()) as { duplicate?: boolean };
    expect(json.duplicate).toBeUndefined();
    expect(seenEventKeys.size).toBe(2);
  });
});
