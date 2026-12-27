import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runSeed } from "../src/db/seed.js";
import { ensureAdminSeeded } from "../src/modules/auth/auth.service.js";
import { verifyToken } from "../src/shared/jwt.js";
import { REDIS_KEYS } from "../src/shared/redis.js";
import {
  createTestContext,
  resetDatabaseAndRedis,
  TEST_JWT_SECRET,
  type TestContext,
} from "./helpers.js";

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext({ enableEval: true });
});

beforeEach(async () => {
  await resetDatabaseAndRedis(ctx.pool, ctx.redis);
});

afterAll(async () => {
  await ctx.cleanup();
});

describe("Auth, roles, admin user management, seeding, and eval actors", () => {
  it("forces POST /api/auth/register to create customers only and ignores role escalation attempts", async () => {
    for (const attemptedRole of ["admin", "restaurant", "rider"] as const) {
      const reg = await request(ctx.app).post("/api/auth/register").send({
        name: `Attempt ${attemptedRole}`,
        email: `attempt-${attemptedRole}@example.com`,
        password: "strongpassword123",
        role: attemptedRole,
        capacity: 5,
      });
      expect(reg.status).toBe(201);
      expect(reg.body.user.role).toBe("customer");
      expect(typeof reg.body.token).toBe("string");
      expect(verifyToken(reg.body.token as string, TEST_JWT_SECRET).role).toBe("customer");
    }

    const ridersCount = await ctx.pool.query<{ count: string }>("SELECT COUNT(*) FROM riders");
    expect(Number(ridersCount.rows[0]?.count)).toBe(0);

    const login = await request(ctx.app).post("/api/auth/login").send({
      email: "attempt-admin@example.com",
      password: "strongpassword123",
    });
    expect(login.status).toBe(200);
    expect(login.body.user.role).toBe("customer");

    const badPass = await request(ctx.app).post("/api/auth/login").send({
      email: "attempt-admin@example.com",
      password: "wrongpassword",
    });
    expect(badPass.status).toBe(401);
    expect(badPass.body.error).toMatchObject({ code: "INVALID_CREDENTIALS" });

    // Customer cannot read admin delays or create admin users.
    const adminDelays = await request(ctx.app)
      .get("/api/admin/delays")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(adminDelays.status).toBe(403);
    expect(adminDelays.body.error.code).toBe("FORBIDDEN");

    const escalateUser = await request(ctx.app)
      .post("/api/admin/users")
      .set("Authorization", `Bearer ${login.body.token}`)
      .send({
        name: "Escalated",
        email: "escalated@example.com",
        password: "strongpassword123",
        role: "rider",
      });
    expect(escalateUser.status).toBe(403);
    expect(escalateUser.body.error.code).toBe("FORBIDDEN");

    // Customer cannot send rider location.
    const riderLoc = await request(ctx.app)
      .post(`/api/riders/${login.body.user.id}/location`)
      .set("Authorization", `Bearer ${login.body.token}`)
      .send({ lat: 12.97, lng: 77.59 });
    expect(riderLoc.status).toBe(403);
    expect(riderLoc.body.error.code).toBe("FORBIDDEN");
  });

  it("allows only admins to create riders and restaurants via POST /api/admin/users", async () => {
    const adminEmail = "admin-users-test@example.com";
    const adminPassword = "AdminTestPassword123!";
    await ensureAdminSeeded(ctx.pool, adminEmail, adminPassword);

    const adminLogin = await request(ctx.app).post("/api/auth/login").send({
      email: adminEmail,
      password: adminPassword,
    });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.token as string;

    // Unauthenticated call returns 401.
    const unauth = await request(ctx.app).post("/api/admin/users").send({
      name: "No Auth",
      email: "noauth@example.com",
      password: "strongpassword123",
      role: "rider",
    });
    expect(unauth.status).toBe(401);

    // Admin cannot create admin or customer via this route.
    for (const disallowedRole of ["admin", "customer"]) {
      const badRole = await request(ctx.app)
        .post("/api/admin/users")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          name: "Bad Role",
          email: `bad-${disallowedRole}@example.com`,
          password: "strongpassword123",
          role: disallowedRole,
        });
      expect(badRole.status).toBe(400);
      expect(badRole.body.error.code).toBe("VALIDATION_ERROR");
    }

    const riderRes = await request(ctx.app)
      .post("/api/admin/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        name: "Created Rider",
        email: "created-rider@example.com",
        password: "strongpassword123",
        role: "rider",
        lat: 12.971,
        lng: 77.595,
        capacity: 3,
      });
    expect(riderRes.status).toBe(201);
    expect(riderRes.body.user).toMatchObject({
      email: "created-rider@example.com",
      role: "rider",
      capacity: 3,
      lat: 12.971,
      lng: 77.595,
    });

    const riderRow = await ctx.pool.query<{ capacity: number }>(
      "SELECT capacity FROM riders WHERE user_id = $1",
      [riderRes.body.user.id],
    );
    expect(riderRow.rows[0]?.capacity).toBe(3);

    // Duplicate email returns 409.
    const dupRes = await request(ctx.app)
      .post("/api/admin/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        name: "Duplicate Rider",
        email: "created-rider@example.com",
        password: "strongpassword123",
        role: "rider",
      });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe("EMAIL_EXISTS");

    const restRes = await request(ctx.app)
      .post("/api/admin/users")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        name: "Created Kitchen",
        email: "created-kitchen@example.com",
        password: "strongpassword123",
        role: "restaurant",
        lat: 12.972,
        lng: 77.596,
      });
    expect(restRes.status).toBe(201);
    expect(restRes.body.user).toMatchObject({
      email: "created-kitchen@example.com",
      role: "restaurant",
      lat: 12.972,
      lng: 77.596,
    });

    // Newly created rider and restaurant cannot call POST /api/admin/users.
    const riderLogin = await request(ctx.app).post("/api/auth/login").send({
      email: "created-rider@example.com",
      password: "strongpassword123",
    });
    const restLogin = await request(ctx.app).post("/api/auth/login").send({
      email: "created-kitchen@example.com",
      password: "strongpassword123",
    });

    for (const nonAdminToken of [riderLogin.body.token, restLogin.body.token] as string[]) {
      const denied = await request(ctx.app)
        .post("/api/admin/users")
        .set("Authorization", `Bearer ${nonAdminToken}`)
        .send({
          name: "Denied",
          email: "denied@example.com",
          password: "strongpassword123",
          role: "restaurant",
        });
      expect(denied.status).toBe(403);
      expect(denied.body.error.code).toBe("FORBIDDEN");
    }
  });

  it("seeds idempotently across repeated runs and refuses missing SEED_DEMO_PASSWORD", async () => {
    const demoPassword = "TestOnlyDemoPassword123!";
    const adminEmail = "seed-admin@example.com";
    const adminPassword = "TestOnlyAdminPassword123!";

    await expect(
      runSeed(ctx.pool, {
        demoPassword: undefined,
        adminEmail,
        adminPassword,
      }),
    ).rejects.toThrow(/SEED_DEMO_PASSWORD/);

    const first = await runSeed(ctx.pool, { demoPassword, adminEmail, adminPassword });
    expect(first).toEqual({ created: 6, skipped: 0, adminEnsured: true });

    const second = await runSeed(ctx.pool, { demoPassword, adminEmail, adminPassword });
    expect(second).toEqual({ created: 0, skipped: 6, adminEnsured: true });

    const roleCounts = await ctx.pool.query<{ role: string; count: string }>(
      "SELECT role, COUNT(*)::text AS count FROM users GROUP BY role ORDER BY role",
    );
    expect(roleCounts.rows).toEqual([
      { role: "admin", count: "1" },
      { role: "customer", count: "1" },
      { role: "restaurant", count: "2" },
      { role: "rider", count: "3" },
    ]);

    const restCoords = await ctx.pool.query<{ lat: number | null; lng: number | null }>(
      "SELECT lat, lng FROM users WHERE role = 'restaurant'",
    );
    for (const row of restCoords.rows) {
      expect(row.lat).not.toBeNull();
      expect(row.lng).not.toBeNull();
    }

    const riders = await ctx.pool.query<{ capacity: number }>("SELECT capacity FROM riders");
    expect(riders.rows).toHaveLength(3);
    for (const rider of riders.rows) {
      expect(rider.capacity).toBe(2);
    }

    // Confirm seeded accounts can sign in with the env passwords.
    for (const [email, password, expectedRole] of [
      ["customer@tomato.local", demoPassword, "customer"],
      ["restaurant1@tomato.local", demoPassword, "restaurant"],
      ["rider1@tomato.local", demoPassword, "rider"],
      [adminEmail, adminPassword, "admin"],
    ] as const) {
      const login = await request(ctx.app).post("/api/auth/login").send({ email, password });
      expect(login.status).toBe(200);
      expect(login.body.user.role).toBe(expectedRole);
    }
  });

  it("returns exact eval actors response shape with no extra fields and puts riders online", async () => {
    const res = await request(ctx.app).post("/api/eval/actors").send({
      riders: 2,
      restaurants: 1,
      customers: 1,
      near: { lat: 12.9716, lng: 77.5946 },
      rider_capacity: 3,
    });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["customers", "restaurants", "riders"]);
    expect(res.body.riders).toHaveLength(2);
    expect(res.body.restaurants).toHaveLength(1);
    expect(res.body.customers).toHaveLength(1);

    for (const rider of res.body.riders as Array<{ id: string; token: string; capacity: number }>) {
      expect(Object.keys(rider).sort()).toEqual(["capacity", "id", "token"]);
      expect(rider.capacity).toBe(3);
      const pos = await ctx.redis.geopos(REDIS_KEYS.ridersGeo, rider.id);
      expect(pos[0]).not.toBeNull();
      const score = await ctx.redis.zscore(REDIS_KEYS.ridersLastSeen, rider.id);
      expect(score).not.toBeNull();
    }
    for (const rest of res.body.restaurants as Array<{ id: string; token: string }>) {
      expect(Object.keys(rest).sort()).toEqual(["id", "token"]);
    }
    for (const cust of res.body.customers as Array<{ id: string; token: string }>) {
      expect(Object.keys(cust).sort()).toEqual(["id", "token"]);
    }
  });

  it("returns 404 for /api/eval/actors when ENABLE_EVAL=false", async () => {
    const disabledCtx = await createTestContext({ enableEval: false });
    try {
      const res = await request(disabledCtx.app).post("/api/eval/actors").send({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.97, lng: 77.59 },
        rider_capacity: 2,
      });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    } finally {
      await disabledCtx.cleanup();
    }
  });
});
