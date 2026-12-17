import { HttpException, NotFoundException } from '@nestjs/common';
import { AgentNotFoundError, AgentUnavailableError } from '@panel/shared';

/** Maps host-agent failures to HTTP: unreachable → 503, missing → 404. */
export async function viaAgent<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); }
  catch (e) {
    if (e instanceof AgentUnavailableError) throw new HttpException('Host agent is unavailable', 503);
    if (e instanceof AgentNotFoundError) throw new NotFoundException('Not found');
    throw e;
  }
}
