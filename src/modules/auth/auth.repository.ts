import type pg from "pg";
import type { UserRole } from "../../shared/types.js";

export interface UserRow {
  id: string;
  role: UserRole;
  name: string;
  email: string | null;
  password_hash: string | null;
  lat: number | null;
  lng: number | null;
  created_at: Date;
}

export interface CreateUserInput {
  id: string;
  role: UserRole;
  name: string;
  email: string | null;
  passwordHash: string | null;
  lat: number | null;
  lng: number | null;
}

export async function findUserByEmail(
  db: pg.Pool | pg.PoolClient,
  email: string,
): Promise<UserRow | null> {
  const result = await db.query<UserRow>(
    `SELECT id, role, name, email, password_hash, lat, lng, created_at
     FROM users
     WHERE email = $1`,
    [email],
  );
  return result.rows[0] ?? null;
}

export async function findUserById(
  db: pg.Pool | pg.PoolClient,
  id: string,
): Promise<UserRow | null> {
  const result = await db.query<UserRow>(
    `SELECT id, role, name, email, password_hash, lat, lng, created_at
     FROM users
     WHERE id = $1`,
    [id],
  );
  return result.rows[0] ?? null;
}

export async function insertUser(db: pg.PoolClient, input: CreateUserInput): Promise<UserRow> {
  const result = await db.query<UserRow>(
    `INSERT INTO users (id, role, name, email, password_hash, lat, lng)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, role, name, email, password_hash, lat, lng, created_at`,
    [
      input.id,
      input.role,
      input.name,
      input.email,
      input.passwordHash,
      input.lat,
      input.lng,
    ],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error("Failed to insert user");
  }
  return row;
}

export async function insertRider(
  db: pg.PoolClient,
  userId: string,
  capacity: number,
): Promise<void> {
  await db.query(
    `INSERT INTO riders (user_id, capacity, load)
     VALUES ($1, $2, 0)`,
    [userId, capacity],
  );
}
