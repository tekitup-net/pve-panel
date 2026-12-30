import { Module } from '@nestjs/common';
import { PortsController } from './ports.controller.js';
import { PortsService } from './ports.service.js';

/** For the panel of the persons, when PORTS_HOST is set: without it the service has no route at all. */
@Module({ controllers: [PortsController], providers: [PortsService] })
export class PortsModule {}
