import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ExecutionContext } from '@nestjs/common';

import { CacheControlInterceptor } from './cache-control.interceptor';

function runInterceptor(url: string, existingHeader?: string) {
  const headers = new Map<string, string>();
  if (existingHeader !== undefined) {
    headers.set('Cache-Control', existingHeader);
  }
  const setHeader = vi.fn((key: string, value: string) => {
    headers.set(key, value);
  });
  const getHeader = vi.fn((key: string) => headers.get(key));
  const ctx = {
    switchToHttp: () => ({
      getRequest: () => ({ url }),
      getResponse: () => ({ getHeader, setHeader }),
    }),
  } as unknown as ExecutionContext;

  const interceptor = new CacheControlInterceptor();
  interceptor.intercept(ctx, { handle: () => of({ ok: true }) }).subscribe();
  return { setHeader, headers };
}

describe('CacheControlInterceptor', () => {
  it.each(['/health', '/api/v1/health', '/api/v1/health?ready=1', '/docs', '/api/v1/docs/json'])(
    'applies short public cache header to health and docs path %s',
    (url) => {
      const { setHeader } = runInterceptor(url);
      expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'public, max-age=5');
    },
  );

  it.each(['/auth/.well-known/jwks.json', '/api/v1/auth/.well-known/jwks.json'])(
    'caches JWKS endpoint %s publicly for 5 minutes',
    (url) => {
      const { setHeader } = runInterceptor(url);
      expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'public, max-age=300');
    },
  );

  it('defaults other endpoints to no-store without falsely matching /healthiness', () => {
    expect(runInterceptor('/api/v1/developer/summary').setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'no-store',
    );
    expect(runInterceptor('/healthiness').setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'no-store',
    );
  });

  it('preserves an explicit route-level Cache-Control header', () => {
    const { setHeader, headers } = runInterceptor('/api/v1/auth/config', 'public, max-age=60');
    expect(setHeader).not.toHaveBeenCalled();
    expect(headers.get('Cache-Control')).toBe('public, max-age=60');
  });
});
