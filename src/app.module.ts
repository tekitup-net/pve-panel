// The two applications of the panel, as NestJS sees them. Each is its own server (main.ts): the one of the persons
// holds no route of the administration at all.
//
// The whole API is here, but three plain Fastify routes that main.ts puts on the same server: the console (a WebSocket),
// /api/brand and /healthz.
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { config } from './config.js';
import { AdminRoutesModule } from './admin/admin.module.js';
import { AuthModule } from './auth/auth.module.js';
import { SessionGuard } from './common/session.guard.js';
import { PortsModule } from './ports/ports.module.js';
import { RunnersModule } from './runners/runners.module.js';
import { SitesModule } from './sites/sites.module.js';
import { TicketsAdminModule, TicketsModule } from './tickets/tickets.module.js';
import { VmsModule } from './vms/vms.module.js';

// Every route of a module asks for a session, unless its method says @Public().
const closed = { provide: APP_GUARD, useClass: SessionGuard };

@Module({
  imports: [
    AuthModule.for('customer'),
    VmsModule,
    RunnersModule,
    // A service that is not set up has no route, and the pages do not show it.
    ...(config.sites.domain ? [SitesModule] : []),
    ...(config.ports.host ? [PortsModule] : []),
    TicketsModule,
  ],
  providers: [closed],
})
export class CustomerModule {}

@Module({ imports: [AuthModule.for('admin'), AdminRoutesModule, TicketsAdminModule], providers: [closed] })
export class AdminModule {}
