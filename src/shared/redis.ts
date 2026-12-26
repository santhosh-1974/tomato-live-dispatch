import { Redis } from "ioredis";

export const REDIS_KEYS = {
  ridersGeo: "riders:geo",
  ridersLastSeen: "riders:lastseen",
  orderChannel: (orderId: string): string => `order:${orderId}`,
  orderMeta: (orderId: string): string => `order:meta:${orderId}`,
  riderOrders: (riderId: string): string => `rider:orders:${riderId}`,
  rateLimit: (bucket: string, actor: string, windowSlot: number): string =>
    `rl:${bucket}:${actor}:${windowSlot}`,
} as const;

export function createRedisClient(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    commandTimeout: 2000,
    enableReadyCheck: true,
    enableOfflineQueue: false,
    retryStrategy: (times: number) => Math.min(times * 200, 3000),
  });
}

export function createBullMqRedisClient(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    retryStrategy: (times: number) => Math.min(times * 200, 3000),
  });
}

export async function checkRedis(redis: Redis): Promise<boolean> {
  try {
    if (redis.status === "wait") {
      await redis.connect();
    }
    const pong = await redis.ping();
    return pong === "PONG";
  } catch {
    return false;
  }
}
