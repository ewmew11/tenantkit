import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

interface JsonResponse {
  status(code: number): { json(body: unknown): void };
}

/**
 * Maps "record not found" from update/delete to 404. Under RLS a row owned by
 * another tenant is indistinguishable from a missing one, which is the point:
 * the API never confirms that another tenant's id exists.
 */
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(PrismaErrorFilter.name);

  catch(error: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<JsonResponse>();
    if (error.code === 'P2025') {
      response.status(HttpStatus.NOT_FOUND).json({ statusCode: 404, message: 'Not Found' });
      return;
    }
    this.logger.error(error);
    response
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json({ statusCode: 500, message: 'Internal server error' });
  }
}
