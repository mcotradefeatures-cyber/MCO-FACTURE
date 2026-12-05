import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';
import { validateSupabaseUrl } from './supabase-mapper.ts';

declare global {
  var _supabasePgPool: Pool | undefined;
  var _supabaseDrizzleDb: NodePgDatabase<typeof schema> | undefined;
  var _supabaseAdminClient: SupabaseClient | undefined;
}

export class DatabaseConfigError extends Error {
  readonly statusCode = 503;
  constructor(
    message = 'Base Supabase non configurée. Ajoutez SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY (ou SUPABASE_DB_URL) dans les Secrets.'
  ) {
    super(message);
    this.name = 'DatabaseConfigError';
  }
}

export type SupabaseBackendMode =
  | { kind: 'supabase-rest'; client: SupabaseClient }
  | { kind: 'supabase-pg'; db: NodePgDatabase<typeof schema> };

export function getSupabaseClient(): SupabaseClient | null {
  const rawUrl = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!rawUrl || !serviceRoleKey) {
    return null;
  }

  if (!global._supabaseAdminClient) {
    const validUrl = validateSupabaseUrl(rawUrl);
    global._supabaseAdminClient = createClient(validUrl, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }
  return global._supabaseAdminClient;
}

export function getSupabasePgPool(): Pool | null {
  const dbUrl = process.env.SUPABASE_DB_URL?.trim();
  if (!dbUrl) {
    return null;
  }

  if (!global._supabasePgPool) {
    let isLocal = false;
    try {
      const parsed = new URL(dbUrl);
      isLocal =
        parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    } catch {
      isLocal = false;
    }

    global._supabasePgPool = new Pool({
      connectionString: dbUrl,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 10,
      connectionTimeoutMillis: 25000,
    });

    global._supabasePgPool.on('error', (err) => {
      console.error('Unexpected error on idle Supabase SQL pool client:', err);
    });
  }

  return global._supabasePgPool;
}

export function getSupabasePgDb(): NodePgDatabase<typeof schema> | null {
  const pool = getSupabasePgPool();
  if (!pool) return null;
  if (!global._supabaseDrizzleDb) {
    global._supabaseDrizzleDb = drizzle(pool, { schema });
  }
  return global._supabaseDrizzleDb;
}

export function isSupabaseConfigured(): boolean {
  return Boolean(getSupabaseClient() || getSupabasePgDb());
}

export function resolveSupabaseBackend(): SupabaseBackendMode {
  const client = getSupabaseClient();
  if (client) {
    return { kind: 'supabase-rest', client };
  }
  const pgDb = getSupabasePgDb();
  if (pgDb) {
    return { kind: 'supabase-pg', db: pgDb };
  }
  throw new DatabaseConfigError();
}

let schemaReadyPromise: Promise<void> | null = null;

export async function ensureSchemaReady(): Promise<void> {
  const pool = getSupabasePgPool();
  if (!pool) {
    return;
  }

  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      const check = await pool.query<{
        users_tbl: string | null;
        company_tbl: string | null;
        invoices_tbl: string | null;
        items_tbl: string | null;
      }>(
        `SELECT
          to_regclass('public.users') AS users_tbl,
          to_regclass('public.company_settings') AS company_tbl,
          to_regclass('public.invoices') AS invoices_tbl,
          to_regclass('public.invoice_items') AS items_tbl`
      );

      const row = check.rows[0];
      if (
        row?.users_tbl &&
        row?.company_tbl &&
        row?.invoices_tbl &&
        row?.items_tbl
      ) {
        return;
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS "public"."users" (
          "id" serial PRIMARY KEY NOT NULL,
          "uid" text NOT NULL UNIQUE,
          "email" text NOT NULL,
          "display_name" text DEFAULT '',
          "created_at" timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS "public"."company_settings" (
          "id" serial PRIMARY KEY NOT NULL,
          "user_id" integer NOT NULL UNIQUE REFERENCES "public"."users"("id") ON DELETE cascade,
          "name" text DEFAULT 'MCO GROUPE' NOT NULL,
          "tagline" text DEFAULT 'PRODUITS LOCAUX • LOGICIELS • MARKETING' NOT NULL,
          "phone" text DEFAULT '+261 34 00 000 00' NOT NULL,
          "email" text DEFAULT 'contact@mcogroupe.mg' NOT NULL,
          "website" text DEFAULT 'www.mcogroupe.mg' NOT NULL,
          "address" text DEFAULT 'Antananarivo, Madagascar' NOT NULL,
          "nif" text DEFAULT '' NOT NULL,
          "stat" text DEFAULT '' NOT NULL,
          "rcs" text DEFAULT '' NOT NULL,
          "bank_details" text DEFAULT '' NOT NULL,
          "footer_note" text DEFAULT 'MCO GROUPE — Produits locaux • Logiciels • Marketing' NOT NULL,
          "invoice_prefix" text DEFAULT 'FAC' NOT NULL,
          "default_currency" text DEFAULT 'Ar' NOT NULL,
          "default_tax" double precision DEFAULT 0 NOT NULL,
          "custom_logo_data_url" text DEFAULT '' NOT NULL,
          "updated_at" timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS "public"."invoices" (
          "id" serial PRIMARY KEY NOT NULL,
          "user_id" integer NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
          "number" text NOT NULL,
          "status" text DEFAULT 'Payée' NOT NULL,
          "date" text NOT NULL,
          "due_date" text DEFAULT '' NOT NULL,
          "currency" text DEFAULT 'Ar' NOT NULL,
          "client_name" text DEFAULT '' NOT NULL,
          "client_phone" text DEFAULT '' NOT NULL,
          "client_email" text DEFAULT '' NOT NULL,
          "client_address" text DEFAULT '' NOT NULL,
          "discount" double precision DEFAULT 0 NOT NULL,
          "tax" double precision DEFAULT 0 NOT NULL,
          "notes" text DEFAULT '' NOT NULL,
          "created_at" timestamptz DEFAULT now(),
          "updated_at" timestamptz DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS "public"."invoice_items" (
          "id" serial PRIMARY KEY NOT NULL,
          "invoice_id" integer NOT NULL REFERENCES "public"."invoices"("id") ON DELETE cascade,
          "sort_order" integer DEFAULT 0 NOT NULL,
          "description" text DEFAULT '' NOT NULL,
          "qty" double precision DEFAULT 1 NOT NULL,
          "price" double precision DEFAULT 0 NOT NULL
        );
        CREATE INDEX IF NOT EXISTS "idx_invoices_updated_at" ON "public"."invoices" ("updated_at" DESC, "id" DESC);
        CREATE INDEX IF NOT EXISTS "idx_invoice_items_invoice_id" ON "public"."invoice_items" ("invoice_id", "sort_order", "id");
        ALTER TABLE "public"."users" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE "public"."company_settings" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE "public"."invoices" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE "public"."invoice_items" ENABLE ROW LEVEL SECURITY;
      `);
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }

  return schemaReadyPromise;
}

export class DatabaseSchemaError extends Error {
  readonly statusCode = 503;
  readonly code = 'SCHEMA_MISSING';
  constructor(
    message = 'Tables Supabase manquantes : exécutez le script supabase/schema.sql dans votre SQL Editor Supabase.'
  ) {
    super(message);
    this.name = 'DatabaseSchemaError';
  }
}

let hasWarnedMissingSchema = false;

export function isMissingTableError(err: unknown): boolean {
  if (err instanceof DatabaseSchemaError) return true;
  if (!err || typeof err !== 'object') return false;
  const code = 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  const msg = 'message' in err ? String((err as { message?: unknown }).message || '') : '';
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('Could not find the table') ||
    msg.includes('does not exist')
  );
}

export function formatSupabaseErrorMessage(
  err: unknown,
  fallback: string
): string {
  if (err instanceof DatabaseConfigError || err instanceof DatabaseSchemaError) {
    return err.message;
  }
  if (isMissingTableError(err)) {
    return new DatabaseSchemaError().message;
  }
  return fallback;
}

export function rethrowSupabaseError(
  err: unknown,
  context: string,
  fallback: string
): never {
  if (
    err instanceof DatabaseConfigError ||
    err instanceof DatabaseSchemaError ||
    (err instanceof Error &&
      'statusCode' in err &&
      typeof (err as { statusCode?: unknown }).statusCode === 'number')
  ) {
    throw err;
  }
  if (isMissingTableError(err)) {
    if (!hasWarnedMissingSchema) {
      hasWarnedMissingSchema = true;
      console.warn(`[Supabase] ${new DatabaseSchemaError().message}`);
    }
    throw new DatabaseSchemaError();
  }
  console.error(`Supabase query failed in ${context}:`, err);
  throw new Error(fallback, { cause: err });
}
