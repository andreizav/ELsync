import { Controller, Get } from '@nestjs/common';
import type { HealthResponse } from '@elsync/shared';
import { Public } from '../auth/decorators.js';
import { HealthService } from './health.service.js';

/** `GET /api/v1/health` — единственный эндпоинт без guard (§8.1). */
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @Public()
  getHealth(): Promise<HealthResponse> {
    return this.health.check();
  }
}
