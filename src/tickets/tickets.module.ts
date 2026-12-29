import { Module } from '@nestjs/common';
import { TicketsAdminController, TicketsController } from './tickets.controller.js';
import { TicketsService } from './tickets.service.js';

/** For the panel of the persons. */
@Module({ controllers: [TicketsController], providers: [TicketsService] })
export class TicketsModule {}

/** For the administration, which is another server: it has none of the routes of the persons. */
@Module({ controllers: [TicketsAdminController], providers: [TicketsService] })
export class TicketsAdminModule {}
