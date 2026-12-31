import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { RouteConfig, RouteSchema } from '@nestjs/platform-fastify';
import type { SignedIn } from '../common/types.js';
import { TicketsService } from './tickets.service.js';
import type {
  AdminTicket, AdminTicketThread, Answer, Category, NewMessage, NewState, NewTicket, TicketList, TicketThread,
} from './tickets.types.js';

// What a person may send. Fastify checks it before the method runs, and answers 400 itself.
const line = { type: 'string', maxLength: 120, pattern: '^[^\\r\\n]*\\S[^\\r\\n]*$' }; // one line, not blank: it goes in the subject of an email
const text = { type: 'string', maxLength: 5000, pattern: '\\S' };
const categories = ['server', 'network', 'runner', 'account', 'other'] satisfies Category[];
const few = { rateLimit: { max: 20, timeWindow: '1 minute' } };
const number = (id: string) => Number(id) || 0;

/** The panel of the persons: their own requests. */
@Controller('api/tickets')
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Get()
  list(@Req() req: SignedIn): TicketList {
    return this.tickets.list(req.account.id);
  }

  @Post()
  @RouteConfig(few)
  @RouteSchema({
    body: {
      type: 'object',
      required: ['subject', 'body'],
      additionalProperties: false,
      properties: { subject: line, body: text, category: { enum: categories }, vmid: { type: ['integer', 'null'], minimum: 100 } },
    },
  })
  open(@Req() req: SignedIn, @Body() ask: NewTicket): { id: number } {
    return this.tickets.open(req, ask);
  }

  @Get(':id')
  read(@Req() req: SignedIn, @Param('id') id: string): TicketThread {
    return this.tickets.read(req.account.id, number(id));
  }

  @Post(':id/messages')
  @RouteConfig(few)
  @RouteSchema({ body: { type: 'object', required: ['body'], additionalProperties: false, properties: { body: text } } })
  reply(@Req() req: SignedIn, @Param('id') id: string, @Body() sent: NewMessage): void {
    this.tickets.reply(req, number(id), sent.body);
  }

  @Post(':id/close')
  @HttpCode(204)
  close(@Req() req: SignedIn, @Param('id') id: string): void {
    this.tickets.close(req, number(id));
  }
}

/** The administration: the Tickets tab, everybody's requests. */
@Controller('api/admin/tickets')
export class TicketsAdminController {
  constructor(private readonly tickets: TicketsService) {}

  @Get()
  list(): AdminTicket[] {
    return this.tickets.everyones();
  }

  @Get(':id')
  read(@Param('id') id: string): AdminTicketThread {
    return this.tickets.thread(number(id));
  }

  @Post(':id/messages')
  @RouteSchema({
    body: { type: 'object', required: ['body'], additionalProperties: false, properties: { body: text, close: { type: 'boolean' } } },
  })
  answer(@Req() req: SignedIn, @Param('id') id: string, @Body() sent: Answer): void {
    this.tickets.answer(req, number(id), sent.body, !!sent.close);
  }

  @Post(':id/state')
  @HttpCode(204)
  @RouteSchema({
    body: { type: 'object', required: ['state'], additionalProperties: false, properties: { state: { enum: ['open', 'closed'] } } },
  })
  moveTo(@Req() req: SignedIn, @Param('id') id: string, @Body() sent: NewState): void {
    this.tickets.moveTo(req, number(id), sent.state);
  }
}
