// server/db.mjs — Neon Postgres pool + schema guard.
import pg from 'pg';
import 'dotenv/config';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10, // parallel endpoint batches need more than 5 slots or they re-serialize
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
    -- ops-curated visibility: rows only reach the customer dashboard once pushed.
    -- backfill runs exactly once, when the column is first created
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='submissions' AND column_name='visible') THEN
        ALTER TABLE submissions ADD COLUMN visible boolean NOT NULL DEFAULT false;
        UPDATE submissions SET visible=true WHERE status IN ('live','link_posted','pending_review','submitted','email-confirmed','already-listed');
      END IF;
    END $$;
    ALTER TABLE sites ADD COLUMN IF NOT EXISTS audit jsonb;
    ALTER TABLE sites ADD COLUMN IF NOT EXISTS monitor_until timestamptz;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS audit_report jsonb;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS monitor_until timestamptz;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS kit_gaps jsonb;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS days int NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid boolean NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS paused boolean NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS monitor_addon boolean NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS report_addon boolean NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS product_count int;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS whitelabel boolean NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS checkout_session_id text;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS stripe_customer text;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS stripe_subscription text;
    ALTER TABLE submissions ADD COLUMN IF NOT EXISTS run_after timestamptz;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS password_hash text;
    ALTER TABLE sites ADD COLUMN IF NOT EXISTS competitors jsonb;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS report_to text;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS ops_notes text;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS pace_per_day int;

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
    ALTER TABLE geo_checks ADD COLUMN IF NOT EXISTS competitors jsonb;
    CREATE TABLE IF NOT EXISTS alerts (
      id bigserial PRIMARY KEY,
      order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
      level text NOT NULL DEFAULT 'info', message text,
      created_at timestamptz NOT NULL DEFAULT now());

    CREATE TABLE IF NOT EXISTS pageviews (
      day date NOT NULL, path text NOT NULL, ref text NOT NULL DEFAULT '',
      hits int NOT NULL DEFAULT 0, PRIMARY KEY (day, path, ref));
    CREATE TABLE IF NOT EXISTS order_emails (
      order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
      kind text NOT NULL, sent_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (order_id, kind));
    CREATE TABLE IF NOT EXISTS leads (
      id bigserial PRIMARY KEY,
      email text NOT NULL, url text NOT NULL,
      score smallint, auth_score smallint, converted boolean DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS leads_email_idx ON leads(email);
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS public_id text;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS audit jsonb;
    CREATE UNIQUE INDEX IF NOT EXISTS leads_public_id_idx ON leads(public_id);

    -- content engine: customer sites on autopilot
    CREATE TABLE IF NOT EXISTS content_sites (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      customer_id uuid REFERENCES customers(id) ON DELETE CASCADE,
      domain text NOT NULL, niche text, kit jsonb,
      wp_url text, wp_user text, wp_app_password text,
      webhook_url text,
      cadence jsonb NOT NULL DEFAULT '[1,2,3,4,5]',
      autopilot boolean NOT NULL DEFAULT false,
      review_mode text NOT NULL DEFAULT 'draft',
      status text NOT NULL DEFAULT 'active',
      created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS content_sites_customer_idx ON content_sites(customer_id);
    ALTER TABLE content_sites ADD COLUMN IF NOT EXISTS order_id uuid;
    ALTER TABLE content_sites ADD COLUMN IF NOT EXISTS static_dir text;
    ALTER TABLE content_sites ADD COLUMN IF NOT EXISTS static_base text;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS billing_interval text NOT NULL DEFAULT 'month';
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS is_agency boolean NOT NULL DEFAULT false;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS referral_code text UNIQUE;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS name text;
    ALTER TABLE customers ADD COLUMN IF NOT EXISTS phone text;

    CREATE TABLE IF NOT EXISTS content_articles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid REFERENCES content_sites(id) ON DELETE CASCADE,
      keyword text NOT NULL, title text, slug text,
      body_html text, meta jsonb, schema_json jsonb,
      status text NOT NULL DEFAULT 'planned',
      wp_post_id bigint, scheduled_for date,
      published_at timestamptz, error text,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(site_id, keyword));
    CREATE INDEX IF NOT EXISTS content_articles_site_idx ON content_articles(site_id);
    CREATE INDEX IF NOT EXISTS content_articles_due_idx ON content_articles(status, scheduled_for);
    ALTER TABLE content_articles ADD COLUMN IF NOT EXISTS refreshed_at timestamptz;
    ALTER TABLE content_articles ADD COLUMN IF NOT EXISTS link text;
    ALTER TABLE content_sites ADD COLUMN IF NOT EXISTS platform text NOT NULL DEFAULT 'wordpress';
    ALTER TABLE content_sites ADD COLUMN IF NOT EXISTS access_enc text;
    ALTER TABLE content_sites ADD COLUMN IF NOT EXISTS consent_at timestamptz;
    ALTER TABLE content_sites ADD COLUMN IF NOT EXISTS access_status text NOT NULL DEFAULT 'connected';

    CREATE TABLE IF NOT EXISTS visibility_checks (
      id bigserial PRIMARY KEY,
      site_id uuid REFERENCES content_sites(id) ON DELETE CASCADE,
      score int, grade text, checks jsonb,
      probe_answer text, citations jsonb,
      created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS visibility_site_idx ON visibility_checks(site_id);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id bigserial PRIMARY KEY,
      thread text NOT NULL,                -- 'o:<publicId>' order dash, 'c:<customerId>' account
      sender text NOT NULL,                -- 'customer' | 'ops'
      body text NOT NULL,
      read_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS chat_thread_idx ON chat_messages(thread, created_at);
    -- ops flags: auto_push, push_digest_at — single-row key/value
    CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text);
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS sub_canceled boolean;
    -- admin-gated on-page runs: {status,instructions,before,after,...} on the site row
    ALTER TABLE sites ADD COLUMN IF NOT EXISTS onpage jsonb;
    -- autopilot is ops-gated: articles only generate after admin presses start
    ALTER TABLE content_sites ADD COLUMN IF NOT EXISTS ops_gate boolean NOT NULL DEFAULT false;
    ALTER TABLE content_sites ADD COLUMN IF NOT EXISTS ops_brief text;
  `);
}
