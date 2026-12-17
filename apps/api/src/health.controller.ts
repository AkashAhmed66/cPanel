import { Controller, Get } from '@nestjs/common';
import { Public } from './rbac/decorators';
@Public() @Controller('health')
export class HealthController { @Get() health() { return { status: 'ok' }; } }
