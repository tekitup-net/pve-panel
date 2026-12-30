import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import { RouteSchema } from '@nestjs/platform-fastify';
import type { SignedIn } from '../common/types.js';
import type { TaskStarted } from '../vms/detail.types.js';
import type { AdminServer, Assigned, TaskState } from './admin.types.js';
import { ServersService } from './servers.service.js';

@Controller('api/admin')
export class ServersController {
  constructor(private readonly servers: ServersService) {}

  @Get('vms')
  list(): Promise<AdminServer[]> {
    return this.servers.list();
  }

  @Put('vms/:vmid')
  @RouteSchema({
    body: {
      type: 'object',
      required: ['userId'],
      properties: { userId: { type: 'integer' }, label: { type: 'string', maxLength: 80 } },
    },
  })
  assign(@Req() req: SignedIn, @Param('vmid') vmid: string, @Body() sent: { userId: number; label?: string }): Promise<Assigned> {
    return this.servers.assign(req, Number(vmid), sent);
  }

  @Delete('vms/:vmid')
  @HttpCode(204)
  unassign(@Req() req: SignedIn, @Param('vmid') vmid: string): void {
    this.servers.unassign(req, Number(vmid));
  }

  @Put('vms/:vmid/suspended')
  @RouteSchema({
    body: { type: 'object', required: ['suspended'], additionalProperties: false, properties: { suspended: { type: 'boolean' } } },
  })
  suspend(@Req() req: SignedIn, @Param('vmid') vmid: string, @Body() sent: { suspended: boolean }) {
    return this.servers.suspend(req, Number(vmid), sent.suspended);
  }

  @Post('vms/:vmid/power/:action')
  @HttpCode(200)
  power(@Req() req: SignedIn, @Param('vmid') vmid: string, @Param('action') action: string): Promise<TaskStarted> {
    return this.servers.power(req, Number(vmid), action);
  }

  @Delete('vms/:vmid/server')
  @HttpCode(202)
  remove(@Req() req: SignedIn, @Param('vmid') vmid: string) {
    return this.servers.remove(req, Number(vmid));
  }

  @Get('tasks/:upid')
  task(@Param('upid') upid: string): Promise<TaskState> {
    return this.servers.task(upid);
  }
}
