import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';

const CODES: Record<number, string> = { 413: 'TOO_LARGE', 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 429: 'RATE_LIMITED', 503: 'SERVICE_UNAVAILABLE' };

@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    // body-parser and friends throw http-errors (not Nest exceptions): honour their 4xx status instead of reporting a 500
    const clientStatus = !(exception instanceof HttpException) && typeof (exception as any)?.status === 'number' && (exception as any).status >= 400 && (exception as any).status < 500 ? (exception as any).status : null;
    const status = exception instanceof HttpException ? exception.getStatus() : clientStatus ?? HttpStatus.INTERNAL_SERVER_ERROR;
    let message = clientStatus ? (clientStatus === 413 ? 'The request is too large' : 'Bad request') : 'Internal server error';
    if (exception instanceof HttpException) {
      const r = exception.getResponse();
      message = typeof r === 'string' ? r : ((r as any).message ?? exception.message);
      if (Array.isArray(message)) message = message.join('; ');
    }
    res.status(status).json({ error: { code: CODES[status] ?? 'ERROR', message } });
  }
}
