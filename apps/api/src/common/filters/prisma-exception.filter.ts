import { Response } from 'express';
import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus, Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';

import { Prisma } from '@ateva/db';

/**
 * Maps Prisma known-request errors to HTTP exceptions with safe, generic
 * messages. This filter runs before the catch-all `HttpExceptionFilter` so
 * database internals (table names, constraint names, etc.) never reach the
 * client.
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter<Prisma.PrismaClientKnownRequestError> {
  private readonly logger = new Logger(PrismaExceptionFilter.name);

  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest();
    const requestId = (request.headers?.['x-request-id'] as string | undefined) || 'unknown';

    const { status, message, retryable } = this.mapError(exception);

    // Never log `exception.message` — Prisma client errors can echo the raw
    // query and its bound parameters (passwords, tokens, PII). Log only the
    // safe correlation/request ids and the Prisma error code.
    this.logger.error(
      `Prisma error (requestId=${requestId}, code=${exception.code}, status=${status})`,
    );
    if (status === HttpStatus.INTERNAL_SERVER_ERROR) {
      Sentry.captureException(exception);
    }

    if (response.headersSent) {
      response.end();
      return;
    }

    response.setHeader?.('x-request-id', requestId);
    if (retryable) {
      response.setHeader?.('Retry-After', '1');
    }

    response.status(status).json({
      statusCode: status,
      message,
      error: this.errorName(status),
      requestId,
      timestamp: new Date().toISOString(),
    });
  }

  private mapError(exception: Prisma.PrismaClientKnownRequestError): {
    status: number;
    message: string;
    retryable?: boolean;
  } {
    switch (exception.code) {
      case 'P2002':
        return { status: HttpStatus.CONFLICT, message: 'Resource already exists' };
      case 'P2003':
        return { status: HttpStatus.BAD_REQUEST, message: 'Invalid reference' };
      case 'P2025':
        return { status: HttpStatus.NOT_FOUND, message: 'Resource not found' };
      case 'P2024':
      case 'P2028':
      case 'P2034':
      case 'P2038':
        return {
          status: HttpStatus.SERVICE_UNAVAILABLE,
          message: 'The service is busy. Please try again.',
          retryable: true,
        };
      default:
        return {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'Internal server error',
        };
    }
  }

  private errorName(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return 'Bad Request';
      case HttpStatus.CONFLICT:
        return 'Conflict';
      case HttpStatus.NOT_FOUND:
        return 'Not Found';
      case HttpStatus.SERVICE_UNAVAILABLE:
        return 'Service Unavailable';
      default:
        return 'Internal Server Error';
    }
  }
}
