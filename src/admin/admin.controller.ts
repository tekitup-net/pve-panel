// What the administration reads across the services: who has which address of the gateway, what happened, which
// version runs.
import { Controller, Delete, Get, HttpCode, NotFoundException, Param, Query, Req } from '@nestjs/common';
import { audit, all, one } from '../db.js';
import { config } from '../config.js';
import { versionInfo, updateStatus } from '../version.js';
import type { SignedIn } from '../common/types.js';
import type { AboutInfo, AuditLine, GatewayList } from './admin.types.js';

@Controller('api/admin')
export class AdminController {
  // TekitUp: who has which website name and which port of the gateway (src/sites, src/ports).
  // An abuse report gives the address of the gateway, not the person: this list does.
  @Get('gateway')
  gateway(): GatewayList {
    return {
      domain: config.sites.domain,
      host: config.ports.host,
      sites: all('SELECT s.name, s.vmid, u.email FROM sites s JOIN users u ON u.id = s.user_id ORDER BY s.name'),
      ports: all('SELECT p.port, p.target, p.vmid, u.email FROM ports p JOIN users u ON u.id = p.user_id ORDER BY p.port'),
    };
  }

  @Delete('sites/:name')
  @HttpCode(204)
  removeSite(@Req() req: SignedIn, @Param('name') name: string): void {
    const gone = one<{ vmid: number }>('DELETE FROM sites WHERE name = ? RETURNING vmid', name);
    if (!gone) throw new NotFoundException('Name not found');
    audit(req, gone.vmid, 'admin_site_removed', { name });
  }

  @Delete('ports/:port')
  @HttpCode(204)
  removePort(@Req() req: SignedIn, @Param('port') port: string): void {
    const gone = one<{ vmid: number; target: number }>('DELETE FROM ports WHERE port = ? RETURNING vmid, target', Number(port) || 0);
    if (!gone) throw new NotFoundException('Port not found');
    audit(req, gone.vmid, 'admin_port_removed', { port: Number(port), target: gone.target });
  }

  @Get('about')
  async about(@Query('refresh') refresh?: string): Promise<AboutInfo> {
    return {
      ...versionInfo,
      uptimeSeconds: Math.round(process.uptime()),
      update: await updateStatus({ force: refresh === '1' }),
    };
  }

  @Get('audit')
  activity(@Query('limit') limit?: string): AuditLine[] {
    return all<AuditLine>(`
      SELECT a.id, a.vmid, a.action, a.detail, a.ip, a.created_at AS createdAt, u.email
      FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.id DESC LIMIT ?
    `, Math.min(Number(limit) || 200, 500));
  }
}
