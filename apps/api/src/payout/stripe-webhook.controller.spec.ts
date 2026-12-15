import { createHash } from 'crypto';
import { describe, expect, it, vi } from 'vitest';

import { encryptPayoutDestination, hmacPayoutDestination } from '../common/utils/payout-encryption';
import { StripeWebhookController } from './stripe-webhook.controller';

function makeController(options: { depositDuplicate?: boolean } = {}) {
  const stripe = {
    isEnabled: () => true,
    verifyWebhookSignature: vi.fn(),
    getRefundDetails: vi.fn().mockResolvedValue({
      paymentIntentId: 'pi_money',
      amountMinor: 1000,
      currency: 'usd',
    }),
    handleCheckoutComplete: vi.fn().mockResolvedValue({
      advertiserId: 'adv-1',
      amountMinor: 1000n,
      currency: 'USD',
      paymentIntentId: 'pi_money',
      stripeCustomerId: null,
      paid: true,
    }),
  };
  const p2002 = Object.assign(new Error('duplicate'), { code: 'P2002' });
  const advertiserLedgerCreate = options.depositDuplicate
    ? vi.fn().mockRejectedValue(p2002)
    : vi.fn().mockResolvedValue({ id: 'deposit-1' });
  const prisma = {
    advertiser: {
      findUnique: vi.fn().mockResolvedValue({ id: 'adv-1', user: { status: 'active' } }),
      updateMany: vi.fn(),
    },
    advertiserLedger: {
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: advertiserLedgerCreate,
      upsert: vi.fn().mockResolvedValue({ id: 'catchup-1' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    platformLedger: {
      create: options.depositDuplicate
        ? vi.fn().mockRejectedValue(p2002)
        : vi.fn().mockResolvedValue({ id: 'cash-1' }),
      findMany: vi
        .fn()
        .mockResolvedValue([{ id: 'cash-refund-1', amountMinor: 1000n, currency: 'USD' }]),
      upsert: vi.fn().mockResolvedValue({ id: 'cash-orphan-1' }),
    },
    webhookEvent: {
      create: vi.fn().mockResolvedValue({ id: 'wh-1' }),
      findUnique: vi.fn().mockResolvedValue({
        provider: 'stripe',
        eventId: 'evt',
        processingStatus: 'pending',
        processedAt: null,
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    campaign: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn() },
    payoutAccount: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    $executeRaw: vi.fn().mockResolvedValue(0),
    // The real handleRefund (and the Round 27 Fix 1 parent-restoration loop)
    // wrap each reversal in `$transaction`. Surface a pass-through mock so
    // tests exercise the prisma row-create/update calls inside the tx.
    $transaction: vi.fn().mockImplementation(async (cb: (tx: unknown) => unknown) => cb(prisma)),
  };
  const audit = {
    log: vi.fn().mockResolvedValue(undefined),
    logStrict: vi.fn().mockResolvedValue(undefined),
  };
  const referral = { processReferralRewards: vi.fn().mockResolvedValue(undefined) };
  // StripeWebhookController now depends on PayoutService for
  // handlePayoutFailed's markPayoutFailed delegation. Tests that don't
  // exercise the payout-failed path pass a stub here; the integration
  // test (`src/integration/stripe-webhook.spec.ts`) wires the real
  // PayoutService through the Nest container.
  const payout = { markPayoutFailed: vi.fn().mockResolvedValue(undefined) };
  const controller = new StripeWebhookController(
    stripe as never,
    prisma as never,
    audit as never,
    { on: vi.fn() } as never,
    referral as never,
    payout as never,
  );
  return { controller: controller as any, prisma, stripe, audit };
}

describe('StripeWebhookController money reconciliation', () => {
  it('returns a non-2xx error when synchronous reconciliation fails', async () => {
    const event = { id: 'evt_fail_ack', type: 'checkout.session.completed', data: { object: {} } };
    const stripe = {
      isEnabled: () => true,
      verifyWebhookSignature: () => event,
    };
    const prisma = {
      webhookEvent: {
        create: vi.fn(),
        findUnique: vi.fn().mockResolvedValue({
          provider: 'stripe',
          eventId: event.id,
          processingStatus: 'pending',
          processedAt: null,
        }),
        updateMany: vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 1 }),
      },
    };
    const controller = new StripeWebhookController(
      stripe as never,
      prisma as never,
      { log: vi.fn() } as never,
      { on: vi.fn() } as never,
      { processReferralRewards: vi.fn().mockResolvedValue(undefined) } as never,
      { markPayoutFailed: vi.fn().mockResolvedValue(undefined) } as never,
    ) as any;
    controller.processEvent = vi.fn().mockRejectedValue(new Error('ledger unavailable'));

    await expect(
      controller.handleWebhook({
        headers: { 'stripe-signature': 'signed' },
        rawBody: Buffer.from(JSON.stringify(event)),
      }),
    ).rejects.toMatchObject({ status: 500 });
    expect(prisma.webhookEvent.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { processingStatus: 'pending' } }),
    );
  });

  it('records a full refund without reversing the original deposit credit', async () => {
    const { controller, prisma } = makeController();
    prisma.advertiserLedger.findMany
      .mockResolvedValueOnce([
        {
          id: 'deposit-1',
          advertiserId: 'adv-1',
          campaignId: null,
          amountMinor: 1000n,
          currency: 'USD',
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'deposit-1',
          advertiserId: 'adv-1',
          campaignId: null,
          amountMinor: 1000n,
          currency: 'USD',
        },
      ]);

    await controller.handleRefund({
      id: 'evt_refund',
      data: { object: { id: 're_full' } },
    });

    expect(prisma.advertiserLedger.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { idempotencyKey: 'stripe_refund_pi_money_re_full_deposit-1' },
        create: expect.objectContaining({ entryType: 'refund', amountMinor: 1000n }),
      }),
    );
    expect(prisma.advertiserLedger.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'deposit-1' }) }),
    );
  });

  it('prevents double parent-deposit restore when a concurrent delivery already retired the dispute hold', async () => {
    const { controller, prisma } = makeController();
    prisma.advertiserLedger.findMany
      .mockResolvedValueOnce([
        {
          id: 'deposit-1',
          advertiserId: 'adv-1',
          campaignId: null,
          amountMinor: 0n,
          currency: 'USD',
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'hold-1',
          amountMinor: 1000n,
          advertiserId: 'adv-1',
          campaignId: null,
          currency: 'USD',
        },
      ])
      .mockResolvedValueOnce([]);
    prisma.advertiserLedger.updateMany.mockResolvedValueOnce({ count: 0 });

    await controller.handleRefund({
      id: 'evt_refund_concurrent',
      data: { object: { id: 're_conc' } },
    });

    expect(prisma.advertiserLedger.updateMany).toHaveBeenCalledTimes(1);
  });

  it('does not acknowledge a money event when its audit record cannot be persisted', async () => {
    const { controller, prisma, audit } = makeController();
    audit.logStrict.mockRejectedValueOnce(new Error('audit database unavailable'));
    prisma.advertiserLedger.findMany
      .mockResolvedValueOnce([
        {
          id: 'deposit-1',
          advertiserId: 'adv-1',
          campaignId: null,
          amountMinor: 1000n,
          currency: 'USD',
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'deposit-1',
          advertiserId: 'adv-1',
          campaignId: null,
          amountMinor: 1000n,
          currency: 'USD',
        },
      ]);

    await expect(
      controller.handleRefund({ id: 'evt_audit_fail', data: { object: { id: 're_audit' } } }),
    ).rejects.toThrow('audit database unavailable');
    expect(prisma.webhookEvent.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ processingStatus: 'processed' }) }),
    );
  });

  it('reconciles a refund that arrived before its deposit', async () => {
    const { controller, prisma } = makeController();

    await controller.handlePaymentSuccess({
      id: 'evt_deposit_after_refund',
      data: { object: { id: 'cs_after_refund' } },
    });

    expect(prisma.platformLedger.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ referenceId: 'pi_money' }) }),
    );
    expect(prisma.advertiserLedger.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { idempotencyKey: 'stripe_refund_catchup_cash-refund-1' },
        create: expect.objectContaining({ amountMinor: 1000n, status: 'confirmed' }),
      }),
    );
  });

  it('does not double-subtract normal-order refunds on duplicate checkout delivery', async () => {
    const { controller, prisma } = makeController({ depositDuplicate: true });

    await controller.handlePaymentSuccess({
      id: 'evt_duplicate_deposit',
      data: { object: { id: 'cs_duplicate' } },
    });

    expect(prisma.platformLedger.findMany).not.toHaveBeenCalled();
    expect(prisma.advertiserLedger.upsert).not.toHaveBeenCalled();
  });

  it('credits nothing for a checkout that completed before its payment cleared', async () => {
    const { controller, prisma, stripe } = makeController();
    stripe.handleCheckoutComplete.mockResolvedValueOnce({
      advertiserId: 'adv-1',
      amountMinor: 1000n,
      currency: 'USD',
      paymentIntentId: 'pi_money',
      stripeCustomerId: null,
      paid: false,
    });

    await controller.handlePaymentSuccess({
      id: 'evt_unpaid',
      data: { object: { id: 'cs_unpaid' } },
    });

    expect(prisma.advertiserLedger.create).not.toHaveBeenCalled();
    expect(prisma.platformLedger.create).not.toHaveBeenCalled();
    expect(prisma.platformLedger.upsert).not.toHaveBeenCalled();
    expect(prisma.webhookEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          processingStatus: 'processed',
          error: 'checkout_not_paid',
        }),
      }),
    );
  });

  it('records cash for refund review without crediting an erased advertiser', async () => {
    const { controller, prisma, audit } = makeController();
    prisma.advertiser.findUnique.mockResolvedValue({
      id: 'adv-1',
      user: { status: 'deleted' },
    });

    await controller.handlePaymentSuccess({
      id: 'evt_erased_owner',
      data: { object: { id: 'cs_erased_owner' } },
    });

    expect(prisma.advertiserLedger.create).not.toHaveBeenCalled();
    expect(prisma.advertiser.updateMany).not.toHaveBeenCalled();
    expect(prisma.platformLedger.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          idempotencyKey: 'stripe_deposit_plat_pi_money',
          bucket: 'cash',
        }),
      }),
    );
    expect(audit.logStrict).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'stripe_deposit_refund_required' }),
    );
  });

  it('persists only a minimized payload plus a raw hash, never the full event', async () => {
    const event = {
      id: 'evt_min_1',
      type: 'checkout.session.completed',
      created: 1_700_000_000,
      livemode: false,
      api_version: '2023-10-16',
      data: { object: { id: 'cs_min_1', status: 'complete', amount_total: 2000 } },
    };
    const rawBody = JSON.stringify(event);
    const { controller, prisma, stripe } = makeController();
    stripe.verifyWebhookSignature = vi.fn().mockReturnValue(event);
    const expectedHash = createHash('sha256').update(rawBody).digest('hex');

    await controller.handleWebhook({
      headers: { 'stripe-signature': 'signed' },
      rawBody: Buffer.from(rawBody),
    });

    expect(prisma.webhookEvent.create).toHaveBeenCalledTimes(1);
    const createCall = prisma.webhookEvent.create.mock.calls[0][0];
    const stored = createCall.data.payload;
    expect(stored).toEqual({
      id: 'evt_min_1',
      type: 'checkout.session.completed',
      created: 1_700_000_000,
      livemode: false,
      api_version: '2023-10-16',
      dataObjectId: 'cs_min_1',
      dataObjectStatus: 'complete',
      rawHash: expectedHash,
    });
    // The full event JSON must NOT be persisted — no nested `data` envelope
    // and none of the original event's arbitrary fields survive.
    expect(stored).not.toHaveProperty('data');
    expect(stored).not.toHaveProperty('amount_total');
  });

  it('retains an unsupported event type for review instead of marking it processed', async () => {
    const event = {
      id: 'evt_unsupported_1',
      type: 'customer.created',
      created: 1_700_000_000,
      livemode: false,
      api_version: '2023-10-16',
      data: { object: { id: 'cus_unsupported_1' } },
    };
    const { controller, prisma, stripe } = makeController();
    stripe.verifyWebhookSignature = vi.fn().mockReturnValue(event);

    await controller.handleWebhook({
      headers: { 'stripe-signature': 'signed' },
      rawBody: Buffer.from(JSON.stringify(event)),
    });

    const statuses = prisma.webhookEvent.updateMany.mock.calls.map(
      (c) => c[0].data.processingStatus,
    );
    // Unsupported types are retained (pending_review) for operator triage and
    // must never be silently auto-marked `processed`.
    expect(statuses).not.toContain('processed');
    expect(statuses).toContain('pending_review');
  });
  describe('processEvent dispatch coverage (switch arms)', () => {
    it('dispatches checkout.session.completed to handlePaymentSuccess', async () => {
      const { controller } = makeController();
      await expect(
        controller.processEvent({
          id: 'evt_disp_cs',
          type: 'checkout.session.completed',
          data: { object: { id: 'cs_disp' } },
        }),
      ).resolves.toBeUndefined();
    });

    it('dispatches checkout.session.async_payment_succeeded to handlePaymentSuccess', async () => {
      const { controller } = makeController();
      await expect(
        controller.processEvent({
          id: 'evt_disp_async',
          type: 'checkout.session.async_payment_succeeded',
          data: { object: { id: 'cs_disp_async' } },
        }),
      ).resolves.toBeUndefined();
    });

    it('dispatches refund.created to handleRefund', async () => {
      const { controller } = makeController();
      await expect(
        controller.processEvent({
          id: 'evt_disp_refund',
          type: 'refund.created',
          data: { object: { id: 're_disp' } },
        }),
      ).resolves.toBeUndefined();
    });

    it('dispatches charge.dispute.funds_withdrawn without further ledger action', async () => {
      const { controller, prisma } = makeController();
      await expect(
        controller.processEvent({
          id: 'evt_disp_dw',
          type: 'charge.dispute.funds_withdrawn',
        }),
      ).resolves.toBeUndefined();
      expect(prisma.webhookEvent.updateMany).toHaveBeenCalled();
    });

    it('dispatches account.updated to handleAccountUpdated and converges the event', async () => {
      const { controller, prisma, stripe, audit } = makeController();
      const binding = {
        accountId: 'pa-stripe',
        userId: 'user-stripe',
        provider: 'stripe_connect',
        currency: 'USD',
      };
      const destination = encryptPayoutDestination('acct_disp', binding);
      stripe.retrieveConnectAccountVerification = vi
        .fn()
        .mockResolvedValue({ transfersActive: true, payoutsEnabled: true, detailsSubmitted: true });
      prisma.payoutAccount.findMany.mockResolvedValue([
        { ...binding, id: binding.accountId, destination },
      ]);
      prisma.payoutAccount.updateMany.mockResolvedValue({ count: 1 });
      await expect(
        controller.processEvent({
          id: 'evt_disp_acct',
          type: 'account.updated',
          data: { object: { id: 'acct_disp' } },
        }),
      ).resolves.toBeUndefined();
      expect(prisma.payoutAccount.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            destinationHmac: hmacPayoutDestination('acct_disp'),
            verificationRejectedAt: null,
            isFrozen: false,
          }),
        }),
      );
      expect(prisma.payoutAccount.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: binding.accountId }),
          data: { isVerified: true },
        }),
      );
      // The audit row is mandatory and must be written INSIDE the same
      // transaction as the isVerified flip, so a failed log rolls the
      // verification back. Pin the transaction-client second argument: passing
      // only the payload would silently accept a non-atomic `logStrict` call.
      expect(audit.logStrict).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'stripe_connect_auto_verified',
          beforeSnap: { accountRef: expect.any(String) },
        }),
        expect.objectContaining({ payoutAccount: expect.anything() }),
      );
      expect(JSON.stringify(audit.logStrict.mock.calls)).not.toContain('acct_disp');
    });

    it('does not auto-verify when the encrypted destination does not match the event account', async () => {
      const { controller, prisma, stripe, audit } = makeController();
      const binding = {
        accountId: 'pa-stripe',
        userId: 'user-stripe',
        provider: 'stripe_connect',
        currency: 'USD',
      };
      prisma.payoutAccount.findMany.mockResolvedValue([
        {
          ...binding,
          id: binding.accountId,
          destination: encryptPayoutDestination('acct_other', binding),
        },
      ]);
      stripe.retrieveConnectAccountVerification = vi
        .fn()
        .mockResolvedValue({ transfersActive: true, payoutsEnabled: true, detailsSubmitted: true });

      await controller.processEvent({
        id: 'evt_wrong_account',
        type: 'account.updated',
        data: { object: { id: 'acct_disp' } },
      });

      expect(prisma.payoutAccount.updateMany).not.toHaveBeenCalled();
      expect(audit.logStrict).not.toHaveBeenCalled();
      expect(prisma.webhookEvent.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ error: 'payout_account_not_found' }),
        }),
      );
    });
  });
});

/**
 * The authenticity boundary of a money endpoint.
 *
 * Every other test in this file drives `processEvent`/the handlers directly, so
 * `verifyWebhookSignature` is a mock that never gates anything: delete the
 * signature check from `handleWebhook` and all of them still pass. These tests
 * go through the HTTP entry point instead, and assert the two properties that
 * actually matter — the request is refused, and NOTHING is recorded or moved.
 *
 * Acknowledging an unverified event with a 2xx is the specific failure A-062
 * describes: Stripe stops retrying, and an event we never authenticated is
 * treated as settled.
 */
describe('StripeWebhookController authenticity boundary', () => {
  function expectRejected(prisma: ReturnType<typeof makeController>['prisma']) {
    // No event row, no ledger entry, no campaign reactivation — a forged or
    // unsigned request must not leave a trace it could later be resumed from.
    expect(prisma.webhookEvent.create).not.toHaveBeenCalled();
    expect(prisma.webhookEvent.updateMany).not.toHaveBeenCalled();
    expect(prisma.advertiserLedger.create).not.toHaveBeenCalled();
    expect(prisma.platformLedger.create).not.toHaveBeenCalled();
  }

  it('refuses a request with no stripe-signature header, without recording anything', async () => {
    const { controller, prisma, stripe } = makeController();
    const req = { headers: {}, body: Buffer.from('{"id":"evt_forged"}') };

    await expect(controller.handleWebhook(req)).rejects.toMatchObject({
      status: 400,
      response: { received: false, reason: 'missing_signature' },
    });

    // Never even attempted — an unsigned body must not reach the verifier.
    expect(stripe.verifyWebhookSignature).not.toHaveBeenCalled();
    expectRejected(prisma);
  });

  it('refuses a forged signature with 400, not a 2xx acknowledgement', async () => {
    const { controller, prisma, stripe } = makeController();
    stripe.verifyWebhookSignature.mockImplementation(() => {
      throw new Error('No signatures found matching the expected signature for payload');
    });
    const req = {
      headers: { 'stripe-signature': 't=1,v1=forged' },
      body: Buffer.from('{"id":"evt_forged","type":"checkout.session.completed"}'),
    };

    await expect(controller.handleWebhook(req)).rejects.toMatchObject({
      status: 400,
      response: { received: false, reason: 'signature_verification_failed' },
    });

    expect(stripe.verifyWebhookSignature).toHaveBeenCalledOnce();
    expectRejected(prisma);
  });

  it('verifies against the RAW body, so a re-serialized payload cannot be substituted', async () => {
    // Stripe's HMAC is over the exact bytes received. If the controller ever
    // passed a parsed-and-restringified object, every genuine event would fail
    // verification and — worse — the bytes checked would not be the bytes read.
    const { controller, stripe } = makeController();
    const raw = Buffer.from('{"id":"evt_raw","type":"checkout.session.completed"}');
    stripe.verifyWebhookSignature.mockReturnValue({
      id: 'evt_raw',
      type: 'unsupported.event',
      data: { object: {} },
    });

    await controller.handleWebhook({
      headers: { 'stripe-signature': 't=1,v1=good' },
      rawBody: raw,
      body: { id: 'evt_raw' },
    });

    const [passedBody, passedSig] = stripe.verifyWebhookSignature.mock.calls[0];
    expect(passedBody).toBe(raw);
    expect(passedSig).toBe('t=1,v1=good');
  });

  it('fails closed with 503 when Stripe is not configured, rather than acknowledging', async () => {
    const { controller, prisma, stripe } = makeController();
    stripe.isEnabled = () => false;

    await expect(
      controller.handleWebhook({
        headers: { 'stripe-signature': 't=1,v1=whatever' },
        body: Buffer.from('{}'),
      }),
    ).rejects.toMatchObject({
      status: 503,
      response: { received: false, reason: 'stripe_not_configured' },
    });
    expectRejected(prisma);
  });

  it('refuses when the raw body is missing, instead of verifying a parsed object', async () => {
    // Raw-body middleware ordering is easy to break (a global JSON parser in
    // front of the route consumes the stream). Failing closed here is what
    // turns that misconfiguration into a loud 400 rather than silent
    // verification against the wrong bytes.
    const { controller, prisma, stripe } = makeController();

    await expect(
      controller.handleWebhook({
        headers: { 'stripe-signature': 't=1,v1=good' },
        body: { id: 'evt_parsed_object' },
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { received: false, reason: 'missing_raw_body' },
    });

    expect(stripe.verifyWebhookSignature).not.toHaveBeenCalled();
    expectRejected(prisma);
  });

  describe('payout initiation fence cleanup', () => {
    it('clears initiationPayoutId inside the transaction on payout.paid', async () => {
      const { controller, prisma } = makeController();
      (prisma as any).payoutTransaction = {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ptx-1',
          payoutRequest: {
            id: 'pr-1',
            userId: 'user-1',
            status: 'processing',
            currency: 'USD',
            requestedAmountMinor: 1000n,
            approvedAmountMinor: 1000n,
            allocations: [{ earningsEntryId: 'earn-1' }],
          },
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      };
      (prisma as any).payoutRequest = {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      };
      (prisma as any).earningsLedger = {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        aggregate: vi.fn().mockResolvedValue({ _count: { _all: 1 } }),
      };

      await controller.handlePayoutPaid({
        id: 'evt_payout_paid',
        type: 'payout.paid',
        data: { object: { id: 'po_1', arrival_date: 1_700_000_000 } },
      });

      expect(prisma.payoutAccount.updateMany).toHaveBeenCalledWith({
        where: { initiationPayoutId: 'pr-1' },
        data: { initiationPayoutId: null },
      });
    });

    it('clears initiationPayoutId when freezing payout account on payout.failed', async () => {
      const { controller, prisma } = makeController();
      (prisma as any).payoutTransaction = {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ptx-2',
          payoutRequestId: 'pr-2',
          provider: 'stripe_connect',
          providerFundingTxId: null,
          payoutRequest: {
            payoutAccountId: 'pa-2',
            requestedAmountMinor: 1000n,
            approvedAmountMinor: 1000n,
          },
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      };

      await controller.handlePayoutFailed({
        id: 'evt_payout_failed',
        type: 'payout.failed',
        data: { object: { id: 'po_2', status: 'failed' } },
      });

      expect(prisma.payoutAccount.updateMany).toHaveBeenCalledWith({
        where: { id: 'pa-2' },
        data: { isFrozen: true, initiationPayoutId: null },
      });
    });
  });
});
