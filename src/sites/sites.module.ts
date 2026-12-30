import { Module } from '@nestjs/common';
import { SitesController } from './sites.controller.js';
import { SitesService } from './sites.service.js';

/** For the panel of the persons, when SITES_DOMAIN is set: without it the service has no route at all. */
@Module({ controllers: [SitesController], providers: [SitesService] })
export class SitesModule {}
