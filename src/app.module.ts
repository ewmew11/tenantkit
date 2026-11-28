import { type DynamicModule, Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { AuthController } from './auth/auth.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { TokenService } from './auth/token.service.js';
import { PrismaErrorFilter } from './common/prisma-error.filter.js';
import { APP_CONFIG, type AppConfig } from './config.js';
import { PrismaService } from './prisma.service.js';
import { ProjectsController } from './projects/projects.controller.js';
import { TasksController } from './tasks/tasks.controller.js';
import { TenantDb } from './tenancy/tenant-db.js';
import { TenantScopeInterceptor } from './tenancy/tenant-scope.interceptor.js';

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [AuthController, ProjectsController, TasksController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        PrismaService,
        TenantDb,
        TokenService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_INTERCEPTOR, useClass: TenantScopeInterceptor },
        { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
        { provide: APP_FILTER, useClass: PrismaErrorFilter },
      ],
    };
  }
}
