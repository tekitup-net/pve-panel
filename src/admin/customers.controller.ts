import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { RouteConfig, RouteSchema } from '@nestjs/platform-fastify';
import type { SignedIn } from '../common/types.js';
import type { AdminUser, DeletionPlan, Student, StudentsAdded, UserCreated } from './admin.types.js';
import { CustomersService, type NewUser, type UserChange } from './customers.service.js';

const PASSWORD = { type: 'string', minLength: 12, maxLength: 200 };

@Controller('api/admin')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get('users')
  list(): Promise<AdminUser[]> {
    return this.customers.list();
  }

  @Post('users')
  @RouteSchema({
    body: {
      type: 'object',
      required: ['email'],
      properties: {
        email: { type: 'string', format: 'email', maxLength: 254 },
        password: PASSWORD,
        isAdmin: { type: 'boolean' },
        requireTotp: { type: 'boolean' },
        invite: { type: 'boolean' },
      },
    },
  })
  create(@Req() req: SignedIn, @Body() sent: NewUser): Promise<UserCreated> {
    return this.customers.create(req, sent);
  }

  @Post('users/:id/invite')
  @HttpCode(200)
  @RouteConfig({ rateLimit: { max: 20, timeWindow: '10 minutes' } })
  invite(@Req() req: SignedIn, @Param('id') id: string) {
    return this.customers.invite(req, Number(id));
  }

  @Patch('users/:id')
  @RouteSchema({
    body: {
      type: 'object',
      minProperties: 1,
      additionalProperties: false,
      properties: {
        password: PASSWORD,
        isAdmin: { type: 'boolean' },
        maxServers: { type: 'integer', minimum: 0, maximum: 1000 },
        maxRunners: { type: 'integer', minimum: 0, maximum: 20 },
        maxCores: { type: 'integer', minimum: 0, maximum: 10000 },
        maxMemoryMb: { type: 'integer', minimum: 0, maximum: 100 * 1024 * 1024 },
        maxDiskGb: { type: 'integer', minimum: 0, maximum: 1000 * 1024 },
        totpRequired: { type: 'boolean' },
        resetTotp: { type: 'boolean', const: true },
        unlinkSso: { type: 'boolean', const: true },
        removePasskeys: { type: 'boolean', const: true },
      },
    },
  })
  change(@Req() req: SignedIn, @Param('id') id: string, @Body() sent: UserChange) {
    return this.customers.change(req, Number(id), sent);
  }

  @Get('users/:id/deletion-plan')
  deletionPlan(@Param('id') id: string): DeletionPlan {
    return this.customers.deletionPlan(Number(id));
  }

  @Delete('users/:id')
  @HttpCode(202)
  remove(@Req() req: SignedIn, @Param('id') id: string, @Query('keepAssigned') keepAssigned?: string) {
    return this.customers.remove(req, Number(id), keepAssigned === 'true');
  }

  @Get('students')
  members(): Student[] {
    return this.customers.members();
  }

  @Post('students')
  @HttpCode(200)
  @RouteSchema({
    body: { type: 'object', required: ['emails'], additionalProperties: false, properties: { emails: { type: 'string', maxLength: 200_000 }, tell: { type: 'boolean' } } },
  })
  addMembers(@Req() req: SignedIn, @Body() sent: { emails: string; tell?: boolean }): StudentsAdded {
    return this.customers.addMembers(req, sent.emails, sent.tell);
  }

  @Delete('students/:email')
  @HttpCode(204)
  removeMember(@Req() req: SignedIn, @Param('email') email: string): void {
    this.customers.removeMember(req, email);
  }
}
