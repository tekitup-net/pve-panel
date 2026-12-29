// The two applications of the panel, as NestJS sees them. Each is its own server (main.ts): the one of the persons
// holds no route of the administration at all.
//
// A part of the API moves here from src/routes/ one module at a time; what has not moved yet is registered on the same
// server in main.ts, as before.
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { SessionGuard } from './common/session.guard.js';
import { TicketsAdminModule, TicketsModule } from './tickets/tickets.module.js';

// Every route of a module asks for a session, without having to say so.
const closed = { provide: APP_GUARD, useClass: SessionGuard };

@Module({ imports: [TicketsModule], providers: [closed] })
export class CustomerModule {}

@Module({ imports: [TicketsAdminModule], providers: [closed] })
export class AdminModule {}
