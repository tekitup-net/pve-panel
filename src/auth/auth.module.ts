import { type DynamicModule, Module } from '@nestjs/common';
import type { Scope } from '../config.js';
import { oidcEnabledFor } from '../oidc.js';
import { AccountController } from './account.controller.js';
import { AuthController, InviteController } from './auth.controller.js';
import { AuthService, SCOPE } from './auth.service.js';
import { OidcController } from './oidc.controller.js';

@Module({})
export class AuthModule {
  /**
   * The sign-in of one of the two applications. An invitation is accepted on the panel of the persons only, and the
   * routes of single sign-on only exist where it is on.
   */
  static for(scope: Scope): DynamicModule {
    return {
      module: AuthModule,
      controllers: [
        AuthController,
        AccountController,
        ...(scope === 'customer' ? [InviteController] : []),
        ...(oidcEnabledFor(scope) ? [OidcController] : []),
      ],
      providers: [AuthService, { provide: SCOPE, useValue: scope }],
    };
  }
}
