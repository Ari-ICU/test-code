import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import { sanitizeErrorMessage } from './path-safety';

@Catch()
export class SafeExceptionFilter implements ExceptionFilter {
  catch(exception: any, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse();

    if (res?.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }

    const isHttp = exception instanceof HttpException;
    const status = isHttp ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    let rawMessage = 'Internal server error';
    if (isHttp) {
      const resp = exception.getResponse();
      if (typeof resp === 'string') {
        rawMessage = resp;
      } else if (resp && typeof resp === 'object' && (resp as any).message) {
        const msg = (resp as any).message;
        rawMessage = Array.isArray(msg) ? msg.join('; ') : String(msg);
      } else {
        rawMessage = exception.message || rawMessage;
      }
    } else if (status < 500 && exception?.message) {
      rawMessage = String(exception.message);
    }

    const safeMessage =
      status >= 500
        ? 'An internal server error occurred'
        : sanitizeErrorMessage(rawMessage, 'Request failed');

    res.status(status).json({
      statusCode: status,
      error: HttpStatus[status] || 'Error',
      message: safeMessage
    });
  }
}
