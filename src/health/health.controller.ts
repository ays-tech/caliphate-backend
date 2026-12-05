import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { PrismaService } from '../prisma/prisma.service';

// ── Health ──────────────────────────────────────────────────────────────
// Unauthenticated liveness + DB check for the platform healthcheck.
@Controller('health')
export class HealthController {
  constructor(private prisma: PrismaService) {}

  @Get()
  @SkipThrottle()
  async check() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({ status: 'error', database: 'unreachable' });
    }
    return { status: 'ok' };
  }
}
