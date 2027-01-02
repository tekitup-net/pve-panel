// The routes of the servers, for the panel of the persons. Each asks for a session (the guard of the application),
// and each checks in its service that the server belongs to who asks, or is shared with them.
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { RouteConfig, RouteSchema } from '@nestjs/platform-fastify';
import { db } from '../db.js';
import type { SignedIn } from '../common/types.js';
import type { ServerDetail, ServerEvent, ServerLink, Snapshot, TaskStarted, TaskState, UsagePoint } from './detail.types.js';
import { RequestsService, SIZE, SYSTEMS, type System } from './requests.service.js';
import { ServersService } from './servers.service.js';
import { SharingService } from './sharing.service.js';
import { SnapshotsService } from './snapshots.service.js';
import type { Account, NewServer, Quota, Server, Size } from './vms.types.js';

const SYSTEM_BODY = {
  type: 'object',
  required: ['system'],
  additionalProperties: false,
  properties: { system: { type: 'string', enum: Object.keys(SYSTEMS) }, sshKeys: { type: 'string', maxLength: 8000 } },
};
const NEW_SERVER_BODY = {
  ...SYSTEM_BODY,
  required: ['system', ...Object.keys(SIZE)],
  properties: { ...SYSTEM_BODY.properties, ...SIZE },
};

@Controller('api')
export class VmsController {
  constructor(
    private readonly servers: ServersService,
    private readonly requests: RequestsService,
    private readonly sharing: SharingService,
    private readonly snapshots: SnapshotsService,
  ) {}

  // ---- The account, and all its servers ---------------------------------------
  @Get('vms')
  list(@Req() req: SignedIn): Promise<Server[]> {
    return this.servers.list(req.account);
  }

  @Get('account')
  account(@Req() req: SignedIn): Promise<Account> {
    return this.servers.account(req.account);
  }

  // TekitUp: the language the person reads the panel in, kept for the emails we send them.
  @Put('language')
  @HttpCode(204)
  @RouteSchema({ body: { type: 'object', required: ['lang'], additionalProperties: false, properties: { lang: { enum: ['en', 'fr'] } } } })
  language(@Req() req: SignedIn, @Body() sent: { lang: string }): void {
    db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(sent.lang, req.account.id);
  }

  @Post('rules')
  @HttpCode(200)
  acceptRules(@Req() req: SignedIn) {
    return this.servers.acceptRules(req);
  }

  @Get('quota')
  quota(@Req() req: SignedIn): Promise<Quota> {
    return this.servers.quota(req.account);
  }

  // ---- Requests for provision-fr-mlh1 -------------------------------------------
  @Post('system')
  @HttpCode(202)
  @RouteSchema({ body: NEW_SERVER_BODY })
  newServer(@Req() req: SignedIn, @Body() ask: NewServer) {
    return this.requests.newServer(req, ask);
  }

  @Post('vms/:vmid/system')
  @HttpCode(202)
  @RouteSchema({ body: SYSTEM_BODY })
  reinstall(@Req() req: SignedIn, @Param('vmid') vmid: string, @Body() ask: { system: System; sshKeys?: string }) {
    return this.requests.reinstall(req, vmid, ask);
  }

  @Post('vms/:vmid/resize')
  @HttpCode(200)
  @RouteConfig({ rateLimit: { max: 20, timeWindow: '1 hour' } })
  @RouteSchema({
    body: {
      type: 'object',
      additionalProperties: false,
      properties: {
        cores: { type: 'integer', minimum: 1, maximum: 128 },
        memoryMb: { type: 'integer', minimum: 512, maximum: 1024 * 1024 },
        diskGb: { type: 'integer', minimum: 1, maximum: 64 * 1024 },
      },
    },
  })
  resize(@Req() req: SignedIn, @Param('vmid') vmid: string, @Body() ask: Partial<Size>) {
    return this.requests.resize(req, vmid, ask);
  }

  @Post('vms/:vmid/rescue')
  @HttpCode(202)
  @RouteConfig({ rateLimit: { max: 10, timeWindow: '10 minutes' } })
  @RouteSchema({ body: { type: 'object', additionalProperties: false, required: ['on'], properties: { on: { type: 'boolean' } } } })
  rescue(@Req() req: SignedIn, @Param('vmid') vmid: string, @Body() ask: { on: boolean }) {
    return this.requests.rescue(req, vmid, ask.on);
  }

  @Delete('vms/:vmid')
  @HttpCode(202)
  @RouteConfig({ rateLimit: { max: 10, timeWindow: '10 minutes' } })
  remove(@Req() req: SignedIn, @Param('vmid') vmid: string) {
    return this.requests.remove(req, vmid);
  }

  // ---- One server -----------------------------------------------------------------
  @Get('vms/:vmid')
  detail(@Req() req: SignedIn, @Param('vmid') vmid: string): Promise<ServerDetail> {
    return this.servers.detail(req.account, vmid);
  }

  @Get('vms/:vmid/activity')
  activity(@Req() req: SignedIn, @Param('vmid') vmid: string): ServerEvent[] {
    return this.servers.activity(req.account, vmid);
  }

  @Patch('vms/:vmid')
  @RouteSchema({
    body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 40 } } },
  })
  rename(@Req() req: SignedIn, @Param('vmid') vmid: string, @Body() sent: { name: string }) {
    return this.servers.rename(req, vmid, sent.name);
  }

  @Post('vms/:vmid/power/:action')
  @HttpCode(200)
  @RouteConfig({ rateLimit: { max: 20, timeWindow: '1 minute' } })
  power(@Req() req: SignedIn, @Param('vmid') vmid: string, @Param('action') action: string): Promise<TaskStarted> {
    return this.servers.power(req, vmid, action);
  }

  @Get('vms/:vmid/rrd')
  charts(@Req() req: SignedIn, @Param('vmid') vmid: string, @Query('timeframe') timeframe?: string): Promise<UsagePoint[]> {
    return this.servers.charts(req.account, vmid, timeframe);
  }

  @Get('tasks/:upid')
  task(@Req() req: SignedIn, @Param('upid') upid: string): Promise<TaskState> {
    return this.servers.task(req.account, upid);
  }

  // ---- Sharing a server, and connecting it to another one -----------------------------
  @Post('vms/:vmid/members')
  @HttpCode(200)
  @RouteConfig({ rateLimit: { max: 20, timeWindow: '1 hour' } })
  @RouteSchema({
    body: {
      type: 'object',
      required: ['email'],
      additionalProperties: false,
      properties: { email: { type: 'string', format: 'email', maxLength: 254 } },
    },
  })
  addMember(@Req() req: SignedIn, @Param('vmid') vmid: string, @Body() sent: { email: string }) {
    return this.sharing.addMember(req, vmid, sent.email);
  }

  @Delete('vms/:vmid/members/:email')
  removeMember(@Req() req: SignedIn, @Param('vmid') vmid: string, @Param('email') email: string) {
    return this.sharing.removeMember(req, vmid, email);
  }

  @Post('vms/:vmid/links')
  @HttpCode(200)
  @RouteConfig({ rateLimit: { max: 20, timeWindow: '1 hour' } })
  @RouteSchema({
    body: {
      type: 'object',
      required: ['vmid'],
      additionalProperties: false,
      properties: { vmid: { type: 'integer', minimum: 100 } },
    },
  })
  link(@Req() req: SignedIn, @Param('vmid') vmid: string, @Body() sent: { vmid: number }): Promise<{ links: ServerLink[] }> {
    return this.sharing.link(req, vmid, sent.vmid);
  }

  @Delete('vms/:vmid/links/:other')
  unlink(@Req() req: SignedIn, @Param('vmid') vmid: string, @Param('other') other: string): Promise<{ links: ServerLink[] }> {
    return this.sharing.unlink(req, vmid, Number(other));
  }

  // ---- Snapshots ------------------------------------------------------------------------
  @Get('vms/:vmid/snapshots')
  listSnapshots(@Req() req: SignedIn, @Param('vmid') vmid: string): Promise<Snapshot[]> {
    return this.snapshots.list(req.account, vmid);
  }

  @Post('vms/:vmid/snapshots')
  @HttpCode(200)
  @RouteConfig({ rateLimit: { max: 5, timeWindow: '1 minute' } })
  @RouteSchema({
    body: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', maxLength: 40 },
        description: { type: 'string', maxLength: 200 },
        includeRam: { type: 'boolean' },
      },
    },
  })
  createSnapshot(@Req() req: SignedIn, @Param('vmid') vmid: string, @Body() ask: { name: string; description?: string; includeRam?: boolean }): Promise<TaskStarted> {
    return this.snapshots.create(req, vmid, ask);
  }

  @Post('vms/:vmid/snapshots/:name/rollback')
  @HttpCode(200)
  rollbackSnapshot(@Req() req: SignedIn, @Param('vmid') vmid: string, @Param('name') name: string): Promise<TaskStarted> {
    return this.snapshots.rollback(req, vmid, name);
  }

  @Delete('vms/:vmid/snapshots/:name')
  removeSnapshot(@Req() req: SignedIn, @Param('vmid') vmid: string, @Param('name') name: string): Promise<TaskStarted> {
    return this.snapshots.remove(req, vmid, name);
  }
}
