import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArgumentsHost, HttpStatus } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';

vi.mock('@sentry/nestjs', () => ({
  captureException: vi.fn(),
}));

import { Prisma } from '@ateva/db';

import { PrismaExceptionFilter } from './prisma-exception.filter';

describe('PrismaExceptionFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  it('does not log exception.message which may contain query parameters', () => {
    const filter = new PrismaExceptionFilter();
    const loggerSpy = vi.spyOn(filter['logger'], 'error').mockImplementation(() => {});

    const exception = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed on the fields: (`email`) VALUES (person@example.com)',
      { clientVersion: '1.0.0' },
    );
    exception.code = 'P2002';

    const response = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      headersSent: false,
    } as never;
    const request = { headers: { 'x-request-id': 'req-1' } } as never;
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
    } as never;

    filter.catch(exception, host as ArgumentsHost);

    const logLine = loggerSpy.mock.calls[0][0] as string;
    expect(logLine).not.toContain('person@example.com');
    expect(logLine).not.toContain('VALUES');
    expect(logLine).toContain('code=P2002');
    expect(logLine).toContain('requestId=req-1');
    expect(logLine).toContain(`status=${HttpStatus.CONFLICT}`);
  });

  it.each([
    ['P2002', HttpStatus.CONFLICT, 'Conflict', false],
    ['P2025', HttpStatus.NOT_FOUND, 'Not Found', false],
    ['P2003', HttpStatus.BAD_REQUEST, 'Bad Request', false],
    ['P2024', HttpStatus.SERVICE_UNAVAILABLE, 'Service Unavailable', true],
    ['P2028', HttpStatus.SERVICE_UNAVAILABLE, 'Service Unavailable', true],
    ['P2034', HttpStatus.SERVICE_UNAVAILABLE, 'Service Unavailable', true],
  ])(
    'maps Prisma %s to HTTP %s without leaking message',
    (code, expectedStatus, expectedError, retryable) => {
      const filter = new PrismaExceptionFilter();
      vi.spyOn(filter['logger'], 'error').mockImplementation(() => {});

      const exception = new Prisma.PrismaClientKnownRequestError('raw SQL leak', {
        clientVersion: '1.0.0',
      });
      exception.code = code;

      const response = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
        setHeader: vi.fn(),
        headersSent: false,
      } as never;
      const host = {
        switchToHttp: () => ({
          getResponse: () => response,
          getRequest: () => ({ headers: { 'x-request-id': 'req-map' } }),
        }),
      } as never;

      filter.catch(exception, host as ArgumentsHost);

      expect((response as { status: ReturnType<typeof vi.fn> }).status).toHaveBeenCalledWith(
        expectedStatus,
      );
      expect((response as { json: ReturnType<typeof vi.fn> }).json).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: expectedStatus, error: expectedError }),
      );
      if (retryable) {
        expect(
          (response as { setHeader: ReturnType<typeof vi.fn> }).setHeader,
        ).toHaveBeenCalledWith('Retry-After', '1');
      }
      expect(Sentry.captureException).not.toHaveBeenCalled();
    },
  );

  it('captures unknown Prisma error codes in Sentry and returns 500', () => {
    const filter = new PrismaExceptionFilter();
    vi.spyOn(filter['logger'], 'error').mockImplementation(() => {});

    const exception = new Prisma.PrismaClientKnownRequestError('unexpected prisma failure', {
      clientVersion: '1.0.0',
    });
    exception.code = 'P9999';

    const response = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      setHeader: vi.fn(),
      headersSent: false,
    } as never;
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ headers: { 'x-request-id': 'req-unknown' } }),
      }),
    } as never;

    filter.catch(exception, host as ArgumentsHost);

    expect((response as { status: ReturnType<typeof vi.fn> }).status).toHaveBeenCalledWith(
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    expect(Sentry.captureException).toHaveBeenCalledWith(exception);
  });
});
