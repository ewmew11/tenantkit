import {
  type CallHandler,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  type NestInterceptor,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, lastValueFrom, type Observable } from 'rxjs';
import type { AuthRequest } from '../auth/auth.guard.js';
import { Roles } from '../auth/decorators.js';
import type { Role } from '../generated/prisma/client.js';
import { TenantDb } from './tenant-db.js';

/**
 * Wraps each authenticated request in one tenant-scoped transaction.
 *
 * The membership lookup and role check happen here rather than in a guard
 * because the membership row is itself protected by RLS and can only be read
 * once app.tenant_id is set. The role comes from the database, not the token,
 * so revoking a membership or changing a role takes effect immediately.
 */
@Injectable()
export class TenantScopeInterceptor implements NestInterceptor {
  constructor(
    private readonly db: TenantDb,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler<unknown>): Observable<unknown> {
    const claims = context.switchToHttp().getRequest<AuthRequest>().auth;
    if (!claims) return next.handle(); // @Public() route

    const allowed = this.reflector.getAllAndOverride<Role[], Role[] | undefined>(Roles, [
      context.getHandler(),
      context.getClass(),
    ]);

    return from(
      this.db.transaction(claims.tenantId, async (tx) => {
        const membership = await tx.membership.findUnique({
          where: { tenantId_userId: { tenantId: claims.tenantId, userId: claims.userId } },
          select: { role: true },
        });
        if (!membership) throw new UnauthorizedException('Not a member of this tenant');
        if (allowed && !allowed.includes(membership.role)) {
          throw new ForbiddenException(`Requires role: ${allowed.join(' or ')}`);
        }
        const scope = { ...claims, role: membership.role };
        return this.db.bind(scope, tx, () =>
          lastValueFrom(next.handle(), { defaultValue: undefined }),
        );
      }),
    );
  }
}
