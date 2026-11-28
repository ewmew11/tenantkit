import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Public } from './decorators.js';
import { type TokenClaims, TokenService } from './token.service.js';

export interface AuthRequest {
  headers: Record<string, string | string[] | undefined>;
  auth?: TokenClaims;
}

/** Global guard: every route needs a valid bearer token unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Undefined when the route has no @Public() marker.
    const isPublic = this.reflector.getAllAndOverride<true, true | undefined>(Public, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthRequest>();
    const header = request.headers['authorization'];
    const match = typeof header === 'string' ? /^Bearer (\S+)$/.exec(header) : null;
    if (!match?.[1]) throw new UnauthorizedException('Missing bearer token');

    request.auth = await this.tokens.verify(match[1]);
    return true;
  }
}
