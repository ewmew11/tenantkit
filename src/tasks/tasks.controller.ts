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
import type { Task } from '../generated/prisma/client.js';
import { TenantDb } from '../tenancy/tenant-db.js';

const createTaskSchema = z.object({ title: z.string().trim().min(1).max(500) });
const updateTaskSchema = z
  .object({ title: z.string().trim().min(1).max(500), done: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field');

@Controller()
export class TasksController {
  constructor(private readonly db: TenantDb) {}

  @Get('projects/:projectId/tasks')
  async list(@Param('projectId', ParseUUIDPipe) projectId: string): Promise<Task[]> {
    await this.requireProject(projectId);
    return this.db.tx.task.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } });
  }

  @Post('projects/:projectId/tasks')
  async create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body({ schema: createTaskSchema }) body: z.infer<typeof createTaskSchema>,
  ): Promise<Task> {
    // Gives a clean 404. The composite foreign key (project_id, tenant_id)
    // would reject a foreign project anyway.
    await this.requireProject(projectId);
    return this.db.tx.task.create({ data: { projectId, title: body.title } });
  }

  @Patch('tasks/:id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: updateTaskSchema }) body: z.infer<typeof updateTaskSchema>,
  ): Promise<Task> {
    return this.db.tx.task.update({ where: { id }, data: body });
  }

  @Delete('tasks/:id')
  @Roles(['owner'])
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.db.tx.task.delete({ where: { id } });
  }

  private async requireProject(id: string): Promise<void> {
    const found = await this.db.tx.project.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw new NotFoundException('Project not found');
  }
}
