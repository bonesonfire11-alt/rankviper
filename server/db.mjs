// server/db.mjs — Neon Postgres pool + schema guard.
import pg from 'pg';
import 'dotenv/config';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30000,
});

export async function q(text, params) {
  const res = await pool.query(text, params);
  return res.rows;
}

export async function one(text, params) {
  const rows = await q(text, params);
  return rows[0] || null;
}

// Server-side schema init (idempotent — matches the MCP-applied schema).
export async function initSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS customers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text NOT NULL, name text,
      created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS sites (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      customer_id uuid REFERENCES customers(id) ON DELETE CASCADE,
      url text NOT NULL, name text,
      country text NOT NULL DEFAULT 'us',
      segments text[] NOT NULL DEFAULT '{}',
      kit jsonb,
      created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      public_id text UNIQUE NOT NULL,
      customer_id uuid REFERENCES customers(id),
      site_id uuid REFERENCES sites(id),
      sku text NOT NULL, amount_cents int,
      status text NOT NULL DEFAULT 'pending_payment',
      checkout_url text, directories_count int NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      started_at timestamptz, finished_at timestamptz);
    CREATE TABLE IF NOT EXISTS submissions (
      id bigserial PRIMARY KEY,
      order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
      dir_name text NOT NULL, domain text,
      status text NOT NULL DEFAULT 'queued',
      note text, account_email text, filled jsonb,
      shot_path text, final_url text,
      attempts int NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(order_id, dir_name));
    CREATE INDEX IF NOT EXISTS submissions_order_idx ON submissions(order_id);
    CREATE INDEX IF NOT EXISTS orders_status_idx ON orders(status);
    CREATE INDEX IF NOT EXISTS orders_public_idx ON orders(public_id);
    ALTER TABLE submissions ADD COLUMN IF NOT EXISTS variant jsonb;
    ALTER TABLE submissions ADD COLUMN IF NOT EXISTS live text;
    ALTER TABLE submissions ADD COLUMN IF NOT EXISTS dofollow boolean;
    ALTER TABLE submissions ADD COLUMN IF NOT EXISTS check_url text;
    ALTER TABLE submissions ADD COLUMN IF NOT EXISTS live_at timestamptz;
    ALTER TABLE submissions ADD COLUMN IF NOT EXISTS last_checked timestamptz;
    ALTER TABLE sites ADD COLUMN IF NOT EXISTS audit jsonb;
    ALTER TABLE sites ADD COLUMN IF NOT EXISTS monitor_until timestamptz;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS audit_report jsonb;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS monitor_until timestamptz;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS kit_gaps jsonb;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS days int NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid boolean NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS paused boolean NOT NULL DEFAULT false;
    ALTER TABLE submissions ADD COLUMN IF NOT EXISTS run_after timestamptz;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS password_hash text;

    CREATE TABLE IF NOT EXISTS sessions (
      id bigserial PRIMARY KEY,
      token_hash text UNIQUE NOT NULL,
      customer_id uuid REFERENCES customers(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_customer_idx ON sessions(customer_id);

    CREATE TABLE IF NOT EXISTS claim_tokens (
      id bigserial PRIMARY KEY,
      token_hash text UNIQUE NOT NULL,
      customer_id uuid REFERENCES customers(id) ON DELETE CASCADE,
      password_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL);
    CREATE TABLE IF NOT EXISTS geo_checks (
      id bigserial PRIMARY KEY,
      order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
      day int NOT NULL DEFAULT 0, provider text,
      named int NOT NULL DEFAULT 0, total int NOT NULL DEFAULT 0,
      answers jsonb, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS alerts (
      id bigserial PRIMARY KEY,
      order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
      level text NOT NULL DEFAULT 'info', message text,
      created_at timestamptz NOT NULL DEFAULT now());

    CREATE TABLE IF NOT EXISTS leads (
      id bigserial PRIMARY KEY,
      email text NOT NULL, url text NOT NULL,
      score smallint, auth_score smallint, converted boolean DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS leads_email_idx ON leads(email);
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS public_id text;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS audit jsonb;
    CREATE UNIQUE INDEX IF NOT EXISTS leads_public_id_idx ON leads(public_id);
  `);
}
