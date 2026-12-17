import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { AgentClient, RedisMetricsStore, sampleOnce } from '@panel/shared';

async function main() {
  const redisUrl = process.env.REDIS_URL, agentUrl = process.env.AGENT_URL, agentToken = process.env.AGENT_TOKEN;
  if (!redisUrl || !agentUrl || !agentToken) throw new Error('REDIS_URL, AGENT_URL and AGENT_TOKEN are required');
  
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const agent = new AgentClient(agentUrl, agentToken);
  const store = new RedisMetricsStore(new Redis(redisUrl));

  const queue = new Queue('system', { connection });
  await queue.upsertJobScheduler('metrics-sample', { every: 15_000 }, { name: 'metrics.sample' });

  new Worker('system', async (job) => {
    if (job.name === 'metrics.sample') await sampleOnce(agent, store);
  }, { connection });

  console.log('worker started: sampling host metrics every 15s');
}
main().catch((e) => { console.error(e); process.exit(1); });
