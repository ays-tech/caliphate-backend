import { Module } from '@nestjs/common';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { StorageModule } from './storage/storage.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { ScholarsModule } from './scholars/scholars.module';
import { BooksModule } from './books/books.module';
import { EventsModule } from './events/events.module';
import { PushModule } from './push/push.module';
import { SettingsModule } from './settings/settings.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [
    // Single global throttler — in v5 every named throttler applies to every
    // route, so stricter auth limits are set per-route via @Throttle({ default })
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 60 }]),
    PrismaModule,
    StorageModule,
    AuthModule,
    UsersModule,
    ScholarsModule,
    BooksModule,
    EventsModule,
    PushModule,
    SettingsModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
