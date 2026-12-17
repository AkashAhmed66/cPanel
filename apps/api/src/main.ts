import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { ErrorFilter } from './common/error.filter';
import { parseEnv } from './config/env';
import { PRISMA } from './infra/tokens';
import { seedRoles } from './infra/prisma.repos';

async function bootstrap() {
  const env = parseEnv(process.env);
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api');
  app.use(cookieParser());
  app.useGlobalFilters(new ErrorFilter());
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('Panel API').setVersion('0.1').build()));
  await seedRoles(app.get(PRISMA));
  await app.listen(env.PORT);
}
bootstrap();
