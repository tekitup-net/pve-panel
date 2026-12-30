import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { RouteConfig, RouteSchema } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../common/session.guard.js';
import type { SignedIn } from '../common/types.js';
import { SitesService, onlyGateway } from './sites.service.js';
import type { NewSite, SiteAdded, SiteList } from './sites.types.js';

@Controller('api')
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  @Get('sites')
  list(@Req() req: SignedIn): SiteList {
    return this.sites.list(req.account.id);
  }

  @Post('sites')
  @RouteConfig({ rateLimit: { max: 20, timeWindow: '1 minute' } }) // enough to look for a free name
  @RouteSchema({
    body: {
      type: 'object',
      required: ['name', 'vmid'],
      additionalProperties: false,
      properties: { name: { type: 'string', maxLength: 64 }, vmid: { type: 'integer', minimum: 100 } },
    },
  })
  add(@Req() req: SignedIn, @Body() ask: NewSite): Promise<SiteAdded> {
    return this.sites.add(req, ask);
  }

  @Delete('sites/:name')
  @HttpCode(204)
  remove(@Req() req: SignedIn, @Param('name') name: string): void {
    this.sites.remove(req, name);
  }

  // What the gateway asks, without a session. Only the gateway gets an answer.
  @Public()
  @Get('gateway/sites')
  @RouteConfig({ rateLimit: { max: 60, timeWindow: '1 minute' } })
  forGateway(@Req() req: FastifyRequest, @Res() reply: FastifyReply): void {
    onlyGateway(req.ip);
    reply.type('text/plain').send(this.sites.forGateway());
  }
}
