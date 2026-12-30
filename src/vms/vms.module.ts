import { Module } from '@nestjs/common';
import { RequestsService } from './requests.service.js';
import { ServersService } from './servers.service.js';
import { SharingService } from './sharing.service.js';
import { SnapshotsService } from './snapshots.service.js';
import { VmsController } from './vms.controller.js';

/** The servers, for the panel of the persons. Their console is beside it, in console/console.ts. */
@Module({ controllers: [VmsController], providers: [ServersService, RequestsService, SharingService, SnapshotsService] })
export class VmsModule {}
