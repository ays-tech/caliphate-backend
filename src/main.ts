import { NestFactory } from '@nestjs/core';
import { ValidationPipe, ValidationError, BadRequestException, Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { join } from 'path';
import * as express from 'express';

// Nested DTO errors live in `children` with no top-level constraints
const flattenErrors = (errors: ValidationError[]): string[] =>
  errors.flatMap((e) => [
    ...Object.values(e.constraints || {}),
    ...flattenErrors(e.children || []),
  ]);

const REQUIRED_ENV_PROD = ['DATABASE_URL', 'JWT_SECRET', 'API_URL', 'FRONTEND_URL'];

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const isProd = process.env.NODE_ENV === 'production';

  // ── Env validation ────────────────────────────────────────────────────
  if (isProd) {
    const missing = REQUIRED_ENV_PROD.filter((k) => !process.env[k]);
    if (missing.length) throw new Error(`Missing required env vars: ${missing.join(', ')}`);
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableShutdownHooks();

  // ── Proxy ─────────────────────────────────────────────────────────────
  // Behind nginx / a load balancer, req.ip must come from X-Forwarded-For or
  // every client shares one rate-limit bucket.
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) {
    app.getHttpAdapter().getInstance().set('trust proxy', Number(trustProxy) || trustProxy);
  }

  // ── CORS origins ──────────────────────────────────────────────────────
  const frontendUrls = (process.env.FRONTEND_URL || 'http://localhost:3000')
    .split(',')
    .map((u) => u.trim().replace(/\/$/, ''))
    .filter(Boolean);
  const allowedOrigins = isProd
    ? frontendUrls
    : [...new Set([...frontendUrls, 'http://localhost:3000', 'http://localhost:3001'])];

  // Open CORS for static file routes — must come before enableCors()
  const openCors = (_req: any, res: any, next: any) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    if (_req.method === 'OPTIONS') { res.status(204).end(); return; }
    next();
  };

  // /media/ — legacy seeded images
  app.use('/media',   openCors);
  app.use('/media',   express.static(join(process.cwd(), 'media'),   { maxAge: '7d', etag: true }));

  // /uploads/ — all admin-uploaded files
  app.use('/uploads', openCors);
  app.use('/uploads', express.static(join(process.cwd(), 'uploads'), { maxAge: '7d', etag: true }));

  // robots.txt for the API host. The public site (www) has its own robots and
  // sitemap; here crawlers may fetch cover, scholar and site (logo, hero) images (they appear on
  // site pages) but not raw API responses or book files.
  app.use('/robots.txt', (_req: express.Request, res: express.Response) => {
    res.type('text/plain').setHeader('Cache-Control', 'public, max-age=86400');
    res.send([
      'User-agent: *',
      'Allow: /uploads/covers/',
      'Allow: /uploads/scholars/',
      'Allow: /uploads/site/',
      'Allow: /media/',
      'Disallow: /',
      '',
    ].join('\n'));
  });

  // API CORS — restricted to frontend
  app.enableCors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      logger.warn(`CORS blocked: ${origin}`);
      return callback(null, false);
    },
    methods:              ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders:       ['Content-Type', 'Authorization'],
    credentials:          true,
    optionsSuccessStatus: 204,
  });

  app.setGlobalPrefix('api');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist:            true,
      forbidNonWhitelisted: false,
      transform:            true,
      transformOptions:     { enableImplicitConversion: true },
      exceptionFactory: (errors) => new BadRequestException(flattenErrors(errors)),
    }),
  );

  const port = process.env.PORT || 3001;
  await app.listen(port);
  logger.log(`API listening on :${port} (${isProd ? 'production' : 'development'}) · CORS: ${allowedOrigins.join(', ')}`);
}
bootstrap();
