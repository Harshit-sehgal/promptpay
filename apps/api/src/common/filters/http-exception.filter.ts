import * as crypto from 'crypto';
import { Request, Response } from 'express';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    // Pool exhausted (P2024), transaction could not start in time (P2028) or a
    // serialization conflict (P2034): the request did not commit and is safe
    // to retry, so say so instead of a generic 500.
    const busy = isRetryableDbError(exception);
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : busy
          ? HttpStatus.SERVICE_UNAVAILABLE
          : HttpStatus.INTERNAL_SERVER_ERROR;
    const message =
      exception instanceof HttpException
        ? exception.getResponse()
        : busy
          ? 'The service is busy. Please try again.'
          : 'Internal server error';
    // Reuse the request-scoped id stamped by the requestId middleware in
    // main.ts so the filter's log line + JSON response match the
    // LoggingInterceptor's access log — operators can correlate a client's
    // `requestId` to both the access log and the 5xx stack trace. Fall back
    // to a fresh UUID if the header is somehow absent (e.g. non-HTTP RPC).
    const requestId =
      (request.headers['x-request-id'] as string | undefined) || crypto.randomUUID();

    // Log 5xx errors with a sanitized stack — these are unexpected failures
    // that need investigation. 4xx errors are client mistakes and are already
    // logged by the LoggingInterceptor (which also echoes the same requestId).
    // Stacks from external HTTP clients can echo Authorization headers, API
    // keys, or tokens, so we redact before writing to the log stream.
    if (status >= 500) {
      const raw = exception instanceof Error ? exception.stack : String(exception);
      this.logger.error(`Unhandled exception (requestId=${requestId}): ${sanitizeLogText(raw)}`);
      if (!busy) {
        Sentry.captureException(exception);
      }
    }

    // If headers were already sent (e.g. streaming response), we can't write
    // a JSON body — delegate to Express's default error handler.
    if (response.headersSent) {
      response.end();
      return;
    }

    // Always echo the requestId in the response header so the client/upstream
    // can correlate even when the body is consumed elsewhere.
    response.setHeader('x-request-id', requestId);
    if (busy) response.setHeader('Retry-After', '1');

    const errorProp =
      typeof message === 'object' && message !== null
        ? (message as { error?: string })?.error
        : undefined;

    response.status(status).json({
      statusCode: status,
      message: getExceptionMessage(message),
      error: errorProp || (status >= 500 ? 'Internal Server Error' : undefined),
      // Forward a small allowlist of structured challenge hints so clients
      // (web, CLI, VS Code) can drive multi-step auth flows without parsing
      // free-text messages. Only well-known contract fields are surfaced.
      ...getPassthroughFields(message),
      requestId,
      timestamp: new Date().toISOString(),
    });
  }
}

const RETRYABLE_DB_CODES = new Set(['P2024', 'P2028', 'P2034']);

function isRetryableDbError(exception: unknown): boolean {
  const code = (exception as { code?: unknown } | null)?.code;
  return typeof code === 'string' && RETRYABLE_DB_CODES.has(code);
}

// Fields an exception response may carry that clients rely on for flow
// control (e.g. a 2FA challenge). These are explicitly allowlisted so the
// error envelope stays stable and we never leak arbitrary server internals.
const PASSTHROUGH_FIELDS = ['twoFactorRequired'] as const;

// A machine-readable error code (e.g. SIGNUPS_CLOSED) lets clients branch
// without matching message text. Only a short constant-style string passes,
// so an exception can never smuggle arbitrary data out through `code`.
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

function getPassthroughFields(message: unknown): Record<string, unknown> {
  if (typeof message !== 'object' || message === null) return {};
  const out: Record<string, unknown> = {};
  for (const key of PASSTHROUGH_FIELDS) {
    const value = (message as Record<string, unknown>)[key];
    if (value !== undefined) out[key] = value;
  }
  const code = (message as Record<string, unknown>).code;
  if (typeof code === 'string' && ERROR_CODE_PATTERN.test(code)) out.code = code;
  return out;
}

function getExceptionMessage(message: unknown): unknown {
  if (typeof message === 'string') return message;
  const nested = (message as { message?: unknown })?.message;
  return nested ?? message;
}

/**
 * Redact tokens, cookies, and query-string secrets from free-form log text.
 * This is a last-line-of-defense scrub for stack traces and error strings
 * that may have captured request metadata from external HTTP clients.
 */
function sanitizeLogText(text: string | undefined): string {
  if (!text) return '';
  return text
    .replace(/(\bAuthorization\s*[:=]\s*)[^\n]+/gi, '$1[redacted]')
    .replace(/(\bBearer\s+)\S+/gi, '$1[redacted]')
    .replace(/(\bcookie\s*[:=]\s*)[^\n]+/gi, '$1[redacted]')
    .replace(/(\bX-Api-Key\s*[:=]\s*)[^\n]+/gi, '$1[redacted]')
    .replace(/(\?)([^\s]*)/g, '$1[redacted]')
    .replace(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g, '[email]');
}
