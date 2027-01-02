import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { RouteConfig, RouteSchema } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../common/session.guard.js';
import type { SignedIn } from '../common/types.js';
import { FORGES, RunnersService } from './runners.service.js';
import type { NewRunner, RunnerList } from './runners.types.js';

const fromVm = { rateLimit: { max: 30, timeWindow: '1 minute' } };

@Controller('api')
export class RunnersController {
  constructor(private readonly runners: RunnersService) {}

  @Get('runners')
  list(@Req() req: SignedIn): RunnerList {
    return this.runners.list(req.account);
  }

  @Post('runners')
  @RouteConfig({ rateLimit: { max: 10, timeWindow: '1 minute' } })
  @RouteSchema({
    body: {
      type: 'object',
      required: ['forge', 'url', 'token'],
      additionalProperties: false,
      properties: {
        forge: { type: 'string', enum: Object.keys(FORGES) },
        url: { type: 'string', maxLength: 400 },
        token: { type: 'string', maxLength: 400 },
        uuid: { type: 'string', maxLength: 40 },
        labels: { type: 'string', maxLength: 400 },
      },
    },
  })
  ask(@Req() req: SignedIn, @Body() sent: NewRunner): { id: number } {
    return this.runners.ask(req, sent);
  }

  @Delete('runners/:id')
  @HttpCode(202)
  remove(@Req() req: SignedIn, @Param('id') id: string) {
    return this.runners.remove(req, Number(id));
  }

  // ---- what the VM of a runner asks, without a session ----

  // Plain lines, for a shell without a JSON reader. The token is given until the runner says how it went.
  @Public()
  @Get('runner/config')
  @RouteConfig(fromVm)
  config(@Req() req: FastifyRequest, @Res() reply: FastifyReply): void {
    const row = this.runners.at(req.ip);
    if (!row?.token) {
      reply.code(404).type('text/plain').send('no runner is waiting at this address\n');
      return;
    }
    reply.type('text/plain').send(`FORGE=${row.forge}\nURL=${row.url}\nTOKEN=${row.token}\nNAME=tekitup-${row.id}\nUUID=${row.uuid ?? ''}\nLABELS=${row.labels ?? ''}\n`);
  }

  @Public()
  @Post('runner/state')
  @HttpCode(204)
  @RouteConfig(fromVm)
  @RouteSchema({
    body: {
      type: 'object',
      required: ['state'],
      additionalProperties: false,
      properties: { state: { type: 'string', enum: ['online', 'failed'] }, error: { type: 'string', maxLength: 300 } },
    },
  })
  say(@Req() req: FastifyRequest, @Body() sent: { state: 'online' | 'failed'; error?: string }): void {
    this.runners.say(req.ip, sent);
  }
}
