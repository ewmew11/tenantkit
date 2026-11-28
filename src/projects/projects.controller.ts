import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { Roles } from '../auth/decorators.js';
import type { Project } from '../generated/prisma/client.js';
import { TenantDb } from '../tenancy/tenant-db.js';

const projectSchema = z.object({ name: z.string().trim().min(1).max(200) });
type ProjectInput = z.infer<typeof projectSchema>;

// Note what is absent below: no query mentions tenantId. Reads are filtered
// and writes are checked by RLS, and inserts take tenant_id from the column
// default app_current_tenant().
@Controller('projects')
export class ProjectsController {
  constructor(private readonly db: TenantDb) {}

  @Get()
  list(): Promise<Project[]> {
    return this.db.tx.project.findMany({ orderBy: { createdAt: 'asc' } });
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string): Promise<Project> {
    const project = await this.db.tx.project.findUnique({ where: { id } });
    if (!project) throw new NotFoundException();
    return project;
  }

  @Post()
  @Roles(['owner'])
  create(@Body({ schema: projectSchema }) body: ProjectInput): Promise<Project> {
    return this.db.tx.project.create({ data: { name: body.name } });
  }

  @Patch(':id')
  @Roles(['owner'])
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: projectSchema }) body: ProjectInput,
  ): Promise<Project> {
    return this.db.tx.project.update({ where: { id }, data: { name: body.name } });
  }

  @Delete(':id')
  @Roles(['owner'])
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.db.tx.project.delete({ where: { id } });
  }
}
