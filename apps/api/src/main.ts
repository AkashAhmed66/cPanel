import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { ErrorFilter } from './common/error.filter';
import { parseEnv } from './config/env';
import { PRISMA } from './infra/tokens';
import { TerminalService, attachTerminal } from './terminal/terminal.service';
import { enrichOpenApi } from './common/openapi';
import { seedRoles } from './infra/prisma.repos';

async function bootstrap() {
  const env = parseEnv(process.env);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true }); // webhook signatures are computed over the exact bytes sent
  app.setGlobalPrefix('api');
  app.useBodyParser('json', { limit: '3mb' }); // zone-file imports are up to 2 MB
  app.use(cookieParser());
  app.useGlobalFilters(new ErrorFilter());
  SwaggerModule.setup('api/docs', app, enrichOpenApi(SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('Panel API').setVersion('1.0').build()), app));
  // terminal sockets: the ticket and the session cookie are checked before the connection is accepted
  attachTerminal(app.getHttpServer(), app.get(TerminalService));
  await seedRoles(app.get(PRISMA));
  await app.listen(env.PORT);
}
bootstrap();
