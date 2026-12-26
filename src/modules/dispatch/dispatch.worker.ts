import { Queue, Worker, type Job } from "bullmq";
import type pg from "pg";
import type { Redis } from "ioredis";
import { createBullMqRedisClient } from "../../shared/redis.js";
import {
  dispatchOrder,
  expireOffer,
  runReconcileTick,
  type DispatchConfig,
  type DispatchHooks,
} from "./dispatch.service.js";

const QUEUE_NAME = "dispatch";

export type DispatchJobData =
  | { kind: "dispatch-order"; orderId: string }
  | { kind: "expire-offer"; offerId: string };

export interface DispatchRuntime {
  queue: Queue<DispatchJobData>;
  worker: Worker<DispatchJobData>;
  hooks: DispatchHooks;
  startReconciler: () => void;
  close: () => Promise<void>;
}

export function createDispatchRuntime(
  pool: pg.Pool,
  redis: Redis,
  redisUrl: string,
  config: DispatchConfig,
  onOfferCreated?: (orderId: string, expiresAt: string) => Promise<void>,
): DispatchRuntime {
  const queueConnection = createBullMqRedisClient(redisUrl);
  const workerConnection = createBullMqRedisClient(redisUrl);

  queueConnection.on("error", () => {
    // Prevent unhandled EventEmitter errors during transient disconnects.
  });
  workerConnection.on("error", () => {
    // Prevent unhandled EventEmitter errors during transient disconnects.
  });

  const queue = new Queue<DispatchJobData>(QUEUE_NAME, {
    connection: queueConnection,
    defaultJobOptions: {
      removeOnComplete: 500,
      removeOnFail: 500,
    },
  });

  const hooks: DispatchHooks = {
    scheduleDispatch: async (orderId: string, delayMs: number): Promise<void> => {
      // Do not set custom BullMQ job IDs (per TRD).
      await queue.add(
        "dispatch-order",
        { kind: "dispatch-order", orderId },
        delayMs > 0 ? { delay: delayMs } : undefined,
      );
    },
    scheduleExpire: async (offerId: string, delayMs: number): Promise<void> => {
      // Do not set custom BullMQ job IDs (per TRD).
      await queue.add(
        "expire-offer",
        { kind: "expire-offer", offerId },
        delayMs > 0 ? { delay: delayMs } : undefined,
      );
    },
    onOfferCreated,
  };

  const worker = new Worker<DispatchJobData>(
    QUEUE_NAME,
    async (job: Job<DispatchJobData>) => {
      if (job.data.kind === "dispatch-order") {
        await dispatchOrder(pool, redis, job.data.orderId, config, hooks);
      } else if (job.data.kind === "expire-offer") {
        await expireOffer(pool, job.data.offerId, hooks);
      }
    },
    {
      connection: workerConnection,
      concurrency: 10,
    },
  );

  worker.on("error", () => {
    // Reconciler covers transient worker errors.
  });

  let timer: NodeJS.Timeout | null = null;
  let reconciling = false;

  const startReconciler = (): void => {
    if (timer) {
      return;
    }
    timer = setInterval(() => {
      if (reconciling) {
        return;
      }
      reconciling = true;
      void runReconcileTick(pool, redis, hooks)
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : "Reconciler error";
          console.error("Reconciler tick failed:", msg);
        })
        .finally(() => {
          reconciling = false;
        });
    }, 5000);
    timer.unref();
  };

  const close = async (): Promise<void> => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    await worker.close();
    await queue.close();
    await Promise.allSettled([queueConnection.quit(), workerConnection.quit()]);
  };

  return { queue, worker, hooks, startReconciler, close };
}
