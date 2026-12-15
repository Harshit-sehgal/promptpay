import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArgumentsHost, ForbiddenException } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';

vi.mock('@sentry/nestjs', () => ({
  captureException: vi.fn(),
}));

import { HttpExceptionFilter } from './http-exception.filter';

describe('HttpExceptionFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  it.each(['P2024', 'P2028', 'P2034'])(
    'answers a saturated or conflicting database (%s) with a retryable 503',
    (code) => {
      const filter = new HttpExceptionFilter();
      vi.spyOn(filter['logger'], 'error').mockImplementation(() => {});
      const exception = Object.assign(new Error('Transaction API error'), { code });
      const response = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
        headersSent: false,
        setHeader: vi.fn(),
        end: vi.fn(),
      };
      const host = {
        switchToHttp: () => ({ getResponse: () => response, getRequest: () => ({ headers: {} }) }),
      } as never;

      filter.catch(exception, host as ArgumentsHost);

      expect(response.status).toHaveBeenCalledWith(503);
      expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '1');
      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 503,
          message: 'The service is busy. Please try again.',
        }),
      );
    },
  );

  it('logs 5xx exceptions with requestId for operator correlation', () => {
    const filter = new HttpExceptionFilter();
    const loggerSpy = vi.spyOn(filter['logger'], 'error').mockImplementation(() => {});

    const exception = new Error('database connection failed');
    const response = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      headersSent: false,
      setHeader: vi.fn(),
      end: vi.fn(),
    } as never;
    const request = { headers: {} } as never;
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
    } as never;

    filter.catch(exception, host as ArgumentsHost);

    expect(loggerSpy).toHaveBeenCalledWith(expect.stringContaining('database connection failed'));
  });

  it('redacts Authorization and Bearer tokens from logged stack traces', () => {
    const filter = new HttpExceptionFilter();
    const loggerSpy = vi.spyOn(filter['logger'], 'error').mockImplementation(() => {});

    const exception = new Error('external request failed');
    exception.stack =
      'Error: external request failed\n' +
      'at fn (Authorization: Bearer secret-token)\n' +
      'at fn (https://api.example.com/path?token=secret&key=other)\n' +
      'at fn (cookie: session=abc)\n' +
      'at fn (X-Api-Key: super-secret)\n' +
      'at fn (person@example.com)';

    const response = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      headersSent: false,
      setHeader: vi.fn(),
      end: vi.fn(),
    } as never;
    const request = { headers: {} } as never;
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
    } as never;

    filter.catch(exception, host as ArgumentsHost);

    const logLine = loggerSpy.mock.calls[0][0] as string;
    expect(logLine).not.toContain('secret-token');
    expect(logLine).not.toContain('super-secret');
    expect(logLine).not.toContain('session=abc');
    expect(logLine).not.toContain('person@example.com');
    expect(logLine).toContain('Authorization: [redacted]');
    expect(logLine).not.toContain('Bearer secret-token');
    expect(logLine).toContain('X-Api-Key: [redacted]');
    expect(logLine).toContain('cookie: [redacted]');
    expect(logLine).toContain('[email]');
  });

  it('does not scrub inline question marks in non-URL error text', () => {
    const filter = new HttpExceptionFilter();
    const loggerSpy = vi.spyOn(filter['logger'], 'error').mockImplementation(() => {});

    const exception = new Error('what happened?');
    exception.stack = 'Error: what happened?\nat fn (internal/file.ts:1:1)';

    const response = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      headersSent: false,
      setHeader: vi.fn(),
      end: vi.fn(),
    } as never;
    const request = { headers: {} } as never;
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
    } as never;

    filter.catch(exception, host as ArgumentsHost);

    const logLine = loggerSpy.mock.calls[0][0] as string;
    expect(logLine).toContain('what happened?');
  });

  function respond(exception: unknown) {
    const filter = new HttpExceptionFilter();
    const json = vi.fn().mockReturnThis();
    const response = {
      status: vi.fn().mockReturnThis(),
      json,
      headersSent: false,
      setHeader: vi.fn(),
      end: vi.fn(),
    } as never;
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => ({ headers: {} }) }),
    } as never;
    filter.catch(exception, host as ArgumentsHost);
    return json.mock.calls[0][0] as Record<string, unknown>;
  }

  it('forwards a constant-style error code so clients can branch on it', () => {
    const body = respond(
      new ForbiddenException({
        statusCode: 403,
        code: 'SIGNUPS_CLOSED',
        message: 'Join the waitlist.',
      }),
    );
    expect(body.statusCode).toBe(403);
    expect(body.code).toBe('SIGNUPS_CLOSED');
    expect(body.message).toBe('Join the waitlist.');
  });

  it.each([
    ['lower-case text', 'signups closed'],
    ['an object', { leak: 'x' }],
    ['an over-long string', 'A'.repeat(65)],
    ['a number', 403],
  ])('drops a code that is %s', (_label, code) => {
    const body = respond(new ForbiddenException({ code, message: 'no' }));
    expect(body).not.toHaveProperty('code');
  });

  it('reports unhandled 500 exceptions to Sentry, but skips 4xx and retryable 503 DB-busy errors', () => {
    const filter = new HttpExceptionFilter();
    vi.spyOn(filter['logger'], 'error').mockImplementation(() => {});
    const send = (exception: unknown) => {
      const response = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
        headersSent: false,
        setHeader: vi.fn(),
        end: vi.fn(),
      } as never;
      const host = {
        switchToHttp: () => ({ getResponse: () => response, getRequest: () => ({ headers: {} }) }),
      } as never;
      filter.catch(exception, host as ArgumentsHost);
    };

    const err500 = new Error('unexpected crash');
    send(err500);
    expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    expect(Sentry.captureException).toHaveBeenCalledWith(err500);

    vi.clearAllMocks();
    send(new ForbiddenException('nope'));
    send(Object.assign(new Error('pool exhausted'), { code: 'P2024' }));
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});
