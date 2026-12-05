import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const supabaseDbUrl = process.env.SUPABASE_DB_URL?.trim();

if (!supabaseDbUrl) {
  throw new Error('SUPABASE_DB_URL must be set in environment variables.');
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: {
    url: supabaseDbUrl,
  },
  verbose: true,
});
