import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller.js';
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';
import { ServersController } from './servers.controller.js';
import { ServersService } from './servers.service.js';
import { SettingsController } from './settings.controller.js';

/**
 * The routes of the administration, which is its own server: the panel of the persons has none of them. Every one
 * asks for the session of an admin, through the guard of that server.
 */
@Module({
  controllers: [CustomersController, ServersController, SettingsController, AdminController],
  providers: [CustomersService, ServersService],
})
export class AdminRoutesModule {}
