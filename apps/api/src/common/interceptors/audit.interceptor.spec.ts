import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AuditInterceptor, scrubBody } from './audit.interceptor';

describe('AuditInterceptor credential scrubbing', () => {
  it('redacts composed and nested credential field names', () => {
    expect(
      scrubBody({
        currentPassword: 'hunter2',
        googleIdToken: 'google-token',
        profile: {
          api_secret: 'secret',
          displayName: 'Safe value',
        },
        attempts: [{ resetPasswordToken: 'reset-token', reason: 'requested' }],
      }),
    ).toEqual({
      currentPassword: '[redacted]',
      googleIdToken: '[redacted]',
      profile: {
        api_secret: '[redacted]',
        displayName: 'Safe value',
      },
      attempts: [{ resetPasswordToken: '[redacted]', reason: 'requested' }],
    });
  });

  it('does not redact ordinary business fields that merely contain key', () => {
    expect(scrubBody({ idempotencyKey: 'business-key', publicKeyLabel: 'Laptop' })).toEqual({
      idempotencyKey: 'business-key',
      publicKeyLabel: 'Laptop',
    });
  });

  it('recursively scrubs nested arrays of objects', () => {
    expect(
      scrubBody({
        items: [[{ password: 'deep-secret' }]],
        flat: [{ apiKey: 'flat-secret' }],
      }),
    ).toEqual({
      items: [[{ password: '[redacted]' }]],
      flat: [{ apiKey: '[redacted]' }],
    });
  });
});

describe('AuditInterceptor durable success acknowledgement', () => {
  function setup() {
    const audit = {
      log: vi.fn().mockResolvedValue(undefined),
      logStrict: vi.fn().mockResolvedValue(undefined),
    };
    const reflector = {
      get: vi.fn().mockReturnValue({ action: 'sensitive_action', targetType: 'unknown' }),
    };
    const interceptor = new AuditInterceptor(audit as never, {} as never, reflector as never);
    const context = {
      getHandler: () => function handler() {},
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          url: '/sensitive',
          params: {},
          user: { id: 'actor-1', role: 'admin' },
          body: { currentPassword: 'must-not-persist' },
        }),
      }),
    };
    return { audit, interceptor, context };
  }

  it('awaits strict audit persistence before returning a success', async () => {
    const { audit, interceptor, context } = setup();
    await expect(
      lastValueFrom(interceptor.intercept(context as never, { handle: () => of({ ok: true }) })),
    ).resolves.toEqual({ ok: true });
    expect(audit.logStrict).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'sensitive_action',
        beforeSnap: { body: { currentPassword: '[redacted]' } },
      }),
    );
  });

  it('does not acknowledge success when strict audit persistence fails', async () => {
    const { audit, interceptor, context } = setup();
    audit.logStrict.mockRejectedValue(new Error('audit database unavailable'));
    await expect(
      lastValueFrom(interceptor.intercept(context as never, { handle: () => of({ ok: true }) })),
    ).rejects.toThrow('audit database unavailable');
  });

  it('audits versioned /api/v1/admin/* and /api/v1/fraud/* POST routes without @Audit metadata', async () => {
    const audit = {
      log: vi.fn().mockResolvedValue(undefined),
      logStrict: vi.fn().mockResolvedValue(undefined),
    };
    const prisma = {
      toolIntegration: {
        findUnique: vi.fn().mockResolvedValue({ slug: 'claude', isActive: true }),
      },
      fraudFlag: { findUnique: vi.fn().mockResolvedValue({ id: 'flag-1', status: 'open' }) },
    };
    const reflector = { get: vi.fn().mockReturnValue(undefined) };
    const interceptor = new AuditInterceptor(audit as never, prisma as never, reflector as never);

    const runReq = (method: string, path: string, params: Record<string, string> = {}) =>
      lastValueFrom(
        interceptor.intercept(
          {
            getHandler: () => function handler() {},
            switchToHttp: () => ({
              getRequest: () => ({
                method,
                route: { path },
                url: path,
                params,
                user: { id: 'admin-1', role: 'admin' },
                body: { reason: 'check' },
              }),
            }),
          } as never,
          { handle: () => of({ ok: true }) },
        ),
      );

    await runReq('POST', '/api/v1/admin/tools/:slug/toggle', { slug: 'claude' });
    expect(audit.logStrict).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'toggle_tool_integration',
        targetType: 'tool_integration',
        targetId: 'claude',
      }),
    );

    await runReq('POST', '/api/v1/fraud/:id/resolve', { id: 'flag-1' });
    expect(audit.logStrict).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'resolve_fraud_flag',
        targetType: 'fraud_flag',
        targetId: 'flag-1',
      }),
    );

    await runReq('POST', '/api/v1/admin/attention/policies/:id/freeze', { id: 'pol-1' });
    expect(audit.logStrict).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'admin_attention_policies_:id_freeze',
        targetType: 'attention',
        targetId: 'pol-1',
      }),
    );

    const callsBeforeGet = audit.logStrict.mock.calls.length;
    await runReq('GET', '/api/v1/admin/users');
    expect(audit.logStrict).toHaveBeenCalledTimes(callsBeforeGet);
  });
});
