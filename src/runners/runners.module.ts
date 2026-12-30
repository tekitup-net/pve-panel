import { Module } from '@nestjs/common';
import { RunnersController } from './runners.controller.js';
import { RunnersService } from './runners.service.js';

/** For the panel of the persons. */
@Module({ controllers: [RunnersController], providers: [RunnersService] })
export class RunnersModule {}
