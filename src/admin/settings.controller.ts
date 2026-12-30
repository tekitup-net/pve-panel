// What an admin sets for the whole panel: how it sends email, its colours, a message for every person.
import { Body, Controller, Delete, Get, HttpCode, Post, Put, Req } from '@nestjs/common';
import { RouteConfig, RouteSchema } from '@nestjs/platform-fastify';
import { audit } from '../db.js';
import { SCHEMES, currentNotice, currentScheme, setNotice, setScheme } from '../appearance.js';
import {
  emailSettings, saveEmailSettings, deleteEmailSettings, mailNotice, sendMail, testMessage,
} from '../mail.js';
import type { SignedIn } from '../common/types.js';
import type { Appearance, EmailChange, EmailSettings, Notice, NoticeChange } from './settings.types.js';

@Controller('api/admin/settings')
export class SettingsController {
  @Get('email')
  email(): EmailSettings {
    return emailSettings();
  }

  @Put('email')
  @RouteSchema({
    body: {
      type: 'object',
      required: ['host', 'port', 'security', 'fromAddress', 'panelUrl'],
      additionalProperties: false,
      properties: {
        host: { type: 'string', minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9.-]+$' },
        port: { type: 'integer', minimum: 1, maximum: 65535 },
        security: { type: 'string', enum: ['tls', 'starttls', 'none'] },
        username: { type: 'string', maxLength: 254 },
        password: { type: 'string', maxLength: 500 },
        fromName: { type: 'string', maxLength: 80 },
        fromAddress: { type: 'string', format: 'email', maxLength: 254 },
        panelUrl: { type: 'string', maxLength: 300, pattern: '^https?://[^\\s/]+' },
      },
    },
  })
  saveEmail(@Req() req: SignedIn, @Body() sent: EmailChange): EmailSettings {
    saveEmailSettings(sent);
    audit(req, null, 'admin_email_settings', { host: sent.host, port: sent.port, security: sent.security });
    return emailSettings();
  }

  @Delete('email')
  @HttpCode(204)
  removeEmail(@Req() req: SignedIn): void {
    deleteEmailSettings();
    audit(req, null, 'admin_email_settings_removed');
  }

  @Post('email/test')
  @HttpCode(200)
  @RouteConfig({ rateLimit: { max: 10, timeWindow: '10 minutes' } })
  @RouteSchema({ body: { type: 'object', required: ['to'], properties: { to: { type: 'string', format: 'email', maxLength: 254 } } } })
  async testEmail(@Req() req: SignedIn, @Body() sent: { to: string }) {
    await sendMail({ to: sent.to, ...testMessage(sent.to) });
    audit(req, null, 'admin_email_test', { to: sent.to });
    return { sent: true };
  }

  // The colour scheme, for everyone.
  @Get('appearance')
  appearance(): Appearance {
    return { scheme: currentScheme(), schemes: SCHEMES };
  }

  @Put('appearance')
  @RouteSchema({ body: { type: 'object', required: ['scheme'], additionalProperties: false, properties: { scheme: { type: 'string', maxLength: 30 } } } })
  saveAppearance(@Req() req: SignedIn, @Body() sent: { scheme: string }): Appearance {
    const scheme = setScheme(sent.scheme);
    audit(req, null, 'admin_appearance', { scheme });
    return { scheme, schemes: SCHEMES };
  }

  // TekitUp: a message for every customer.
  @Get('notice')
  notice(): Notice {
    return { text: currentNotice() };
  }

  @Put('notice')
  @RouteSchema({ body: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', maxLength: 500 }, email: { type: 'boolean' } } } })
  saveNotice(@Req() req: SignedIn, @Body() sent: NoticeChange): Notice {
    // By email too, for who does not open the panel: only when asked, and never an empty message. Before the
    // message is kept: email that is not set up refuses the whole change.
    const emailed = sent.email && sent.text.trim()
      ? mailNotice(sent.text.trim(), (ok, failed) => req.log[failed ? 'warn' : 'info']({ sent: ok, failed }, 'notice emails'))
      : undefined;
    const text = setNotice(sent.text);
    audit(req, null, 'admin_notice', { text, emailed });
    return { text, emailed };
  }
}
