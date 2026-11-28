import { Reflector } from '@nestjs/core';
import type { Role } from '../generated/prisma/client.js';

/** Route is reachable without a bearer token (and without a tenant scope). */
export const Public = Reflector.createDecorator<true>({ transform: () => true });

/** Restricts a route to members holding one of these roles in the token's tenant. */
export const Roles = Reflector.createDecorator<Role[]>();
