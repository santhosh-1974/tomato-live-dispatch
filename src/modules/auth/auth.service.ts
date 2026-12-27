import crypto from "node:crypto";
import bcrypt from "bcrypt";
import type pg from "pg";
import { withTransaction } from "../../shared/db.js";
import { AppError } from "../../shared/errors.js";
import { signToken } from "../../shared/jwt.js";
import type { UserRole } from "../../shared/types.js";
import { findUserByEmail, findUserById, insertRider, insertUser } from "./auth.repository.js";

const BCRYPT_ROUNDS = 10;

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
  lat?: number;
  lng?: number;
}

export interface CreateManagedUserInput {
  name: string;
  email: string;
  password: string;
  role: "rider" | "restaurant";
  lat?: number;
  lng?: number;
  capacity?: number;
}

export interface ManagedUserDto {
  id: string;
  name: string;
  email: string | null;
  role: "rider" | "restaurant";
  lat: number | null;
  lng: number | null;
  capacity?: number;
}

export interface SeedAccountInput {
  name: string;
  email: string;
  password: string;
  role: UserRole;
  lat: number | null;
  lng: number | null;
  capacity?: number;
}

export interface AuthResponse {
  token: string;
  user: {
    id: string;
    name: string;
    email: string | null;
    role: UserRole;
  };
}

export async function registerUser(
  pool: pg.Pool,
  jwtSecret: string,
  input: RegisterInput,
): Promise<AuthResponse> {
  const email = input.email.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
  const id = crypto.randomUUID();

  const user = await withTransaction(pool, async (client) => {
    const existing = await findUserByEmail(client, email);
    if (existing) {
      throw new AppError(409, "EMAIL_EXISTS", "An account with this email already exists");
    }

    const created = await insertUser(client, {
      id,
      role: "customer",
      name: input.name.trim(),
      email,
      passwordHash,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
    });

    return created;
  });

  const token = signToken({ id: user.id, role: user.role }, jwtSecret);
  return {
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    },
  };
}

export async function loginUser(
  pool: pg.Pool,
  jwtSecret: string,
  emailRaw: string,
  password: string,
): Promise<AuthResponse> {
  const email = emailRaw.trim().toLowerCase();
  const user = await findUserByEmail(pool, email);
  if (!user || !user.password_hash) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const token = signToken({ id: user.id, role: user.role }, jwtSecret);
  return {
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    },
  };
}

export async function createManagedUser(
  pool: pg.Pool,
  input: CreateManagedUserInput,
): Promise<ManagedUserDto> {
  const email = input.email.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
  const id = crypto.randomUUID();
  const riderCapacity = input.role === "rider" ? (input.capacity ?? 2) : undefined;

  const user = await withTransaction(pool, async (client) => {
    const existing = await findUserByEmail(client, email);
    if (existing) {
      throw new AppError(409, "EMAIL_EXISTS", "An account with this email already exists");
    }

    const created = await insertUser(client, {
      id,
      role: input.role,
      name: input.name.trim(),
      email,
      passwordHash,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
    });

    if (input.role === "rider" && riderCapacity !== undefined) {
      await insertRider(client, created.id, riderCapacity);
    }

    return created;
  });

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: input.role,
    lat: user.lat,
    lng: user.lng,
    ...(riderCapacity !== undefined ? { capacity: riderCapacity } : {}),
  };
}

export interface CurrentUserDto {
  id: string;
  name: string;
  email: string | null;
  role: UserRole;
  lat: number | null;
  lng: number | null;
}

export async function getCurrentUser(
  pool: pg.Pool,
  userId: string,
): Promise<CurrentUserDto> {
  const user = await findUserById(pool, userId);
  if (!user) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found");
  }
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    lat: user.lat,
    lng: user.lng,
  };
}

export async function ensureSeededUser(
  pool: pg.Pool,
  input: SeedAccountInput,
): Promise<boolean> {
  const email = input.email.trim().toLowerCase();
  const existing = await findUserByEmail(pool, email);
  if (existing) {
    return false;
  }

  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
  return withTransaction(pool, async (client) => {
    const inside = await findUserByEmail(client, email);
    if (inside) {
      return false;
    }
    const created = await insertUser(client, {
      id: crypto.randomUUID(),
      role: input.role,
      name: input.name.trim(),
      email,
      passwordHash,
      lat: input.lat,
      lng: input.lng,
    });
    if (input.role === "rider") {
      await insertRider(client, created.id, input.capacity ?? 2);
    }
    return true;
  });
}

export async function ensureAdminSeeded(
  pool: pg.Pool,
  adminEmail: string | undefined,
  adminPassword: string | undefined,
): Promise<void> {
  if (!adminEmail || !adminPassword) {
    return;
  }
  await ensureSeededUser(pool, {
    name: "Admin",
    email: adminEmail,
    password: adminPassword,
    role: "admin",
    lat: null,
    lng: null,
  });
}
