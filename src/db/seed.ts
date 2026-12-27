import path from "node:path";
import { pathToFileURL } from "node:url";
import type pg from "pg";
import { ensureAdminSeeded, ensureSeededUser } from "../modules/auth/auth.service.js";
import { loadConfig } from "../shared/config.js";
import { createPool } from "../shared/db.js";

export interface DemoAccountSpec {
  name: string;
  email: string;
  role: "customer" | "restaurant" | "rider";
  lat: number;
  lng: number;
  capacity?: number;
}

export const DEMO_ACCOUNTS: readonly DemoAccountSpec[] = [
  {
    name: "Demo Customer",
    email: "customer@tomato.local",
    role: "customer",
    lat: 12.978,
    lng: 77.602,
  },
  {
    name: "Indiranagar Kitchen",
    email: "restaurant1@tomato.local",
    role: "restaurant",
    lat: 12.9716,
    lng: 77.5946,
  },
  {
    name: "Koramangala Kitchen",
    email: "restaurant2@tomato.local",
    role: "restaurant",
    lat: 12.9352,
    lng: 77.6245,
  },
  {
    name: "Demo Rider 1",
    email: "rider1@tomato.local",
    role: "rider",
    lat: 12.9725,
    lng: 77.5955,
    capacity: 2,
  },
  {
    name: "Demo Rider 2",
    email: "rider2@tomato.local",
    role: "rider",
    lat: 12.974,
    lng: 77.598,
    capacity: 2,
  },
  {
    name: "Demo Rider 3",
    email: "rider3@tomato.local",
    role: "rider",
    lat: 12.937,
    lng: 77.626,
    capacity: 2,
  },
];

export interface SeedOptions {
  demoPassword: string | undefined;
  adminEmail: string | undefined;
  adminPassword: string | undefined;
}

export interface SeedSummary {
  created: number;
  skipped: number;
  adminEnsured: boolean;
}

export async function runSeed(pool: pg.Pool, options: SeedOptions): Promise<SeedSummary> {
  if (!options.demoPassword || options.demoPassword.length < 8) {
    throw new Error("SEED_DEMO_PASSWORD must be set and at least 8 characters long");
  }
  if ((options.adminEmail && !options.adminPassword) || (!options.adminEmail && options.adminPassword)) {
    throw new Error("Both ADMIN_EMAIL and ADMIN_PASSWORD must be set together");
  }

  let created = 0;
  let skipped = 0;

  for (const account of DEMO_ACCOUNTS) {
    const didCreate = await ensureSeededUser(pool, {
      name: account.name,
      email: account.email,
      password: options.demoPassword,
      role: account.role,
      lat: account.lat,
      lng: account.lng,
      capacity: account.capacity,
    });
    if (didCreate) {
      created += 1;
    } else {
      skipped += 1;
    }
  }

  let adminEnsured = false;
  if (options.adminEmail && options.adminPassword) {
    await ensureAdminSeeded(pool, options.adminEmail, options.adminPassword);
    adminEnsured = true;
  }

  return { created, skipped, adminEnsured };
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const config = loadConfig();
  if (!config.ADMIN_EMAIL || !config.ADMIN_PASSWORD) {
    console.error("ADMIN_EMAIL and ADMIN_PASSWORD must be set to run seed");
    process.exit(1);
  }
  const pool = createPool(config.DATABASE_URL);
  runSeed(pool, {
    demoPassword: config.SEED_DEMO_PASSWORD,
    adminEmail: config.ADMIN_EMAIL,
    adminPassword: config.ADMIN_PASSWORD,
  })
    .then(async (summary) => {
      console.log(
        `Seed complete: created=${summary.created}, skipped=${summary.skipped}, adminEnsured=${summary.adminEnsured}`,
      );
      await pool.end();
    })
    .catch(async (err: unknown) => {
      const message = err instanceof Error ? err.message : "Seed failed";
      console.error(message);
      await pool.end();
      process.exit(1);
    });
}
