-- Schema PostgreSQL / Supabase pour MCO GROUPE — Facturation A4
-- Exécutez ce script une seule fois dans Supabase Dashboard -> SQL Editor (si vous n'utilisez pas SUPABASE_DB_URL).

CREATE TABLE IF NOT EXISTS public.users (
  id serial PRIMARY KEY NOT NULL,
  uid text NOT NULL UNIQUE,
  email text NOT NULL,
  display_name text DEFAULT '',
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.company_settings (
  id serial PRIMARY KEY NOT NULL,
  user_id integer NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  name text DEFAULT 'MCO GROUPE' NOT NULL,
  tagline text DEFAULT 'PRODUITS LOCAUX • LOGICIELS • MARKETING' NOT NULL,
  phone text DEFAULT '+261 34 00 000 00' NOT NULL,
  email text DEFAULT 'contact@mcogroupe.mg' NOT NULL,
  website text DEFAULT 'www.mcogroupe.mg' NOT NULL,
  address text DEFAULT 'Antananarivo, Madagascar' NOT NULL,
  nif text DEFAULT '' NOT NULL,
  stat text DEFAULT '' NOT NULL,
  rcs text DEFAULT '' NOT NULL,
  bank_details text DEFAULT '' NOT NULL,
  footer_note text DEFAULT 'MCO GROUPE — Produits locaux • Logiciels • Marketing' NOT NULL,
  invoice_prefix text DEFAULT 'FAC' NOT NULL,
  default_currency text DEFAULT 'Ar' NOT NULL,
  default_tax double precision DEFAULT 0 NOT NULL,
  custom_logo_data_url text DEFAULT '' NOT NULL,
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.invoices (
  id serial PRIMARY KEY NOT NULL,
  user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  number text NOT NULL,
  status text DEFAULT 'Payée' NOT NULL,
  date text NOT NULL,
  due_date text DEFAULT '' NOT NULL,
  currency text DEFAULT 'Ar' NOT NULL,
  client_name text DEFAULT '' NOT NULL,
  client_phone text DEFAULT '' NOT NULL,
  client_email text DEFAULT '' NOT NULL,
  client_address text DEFAULT '' NOT NULL,
  discount double precision DEFAULT 0 NOT NULL,
  tax double precision DEFAULT 0 NOT NULL,
  notes text DEFAULT '' NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.invoice_items (
  id serial PRIMARY KEY NOT NULL,
  invoice_id integer NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  sort_order integer DEFAULT 0 NOT NULL,
  description text DEFAULT '' NOT NULL,
  qty double precision DEFAULT 1 NOT NULL,
  price double precision DEFAULT 0 NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invoices_updated_at ON public.invoices (updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice_id ON public.invoice_items (invoice_id, sort_order, id);

-- Sécurité : activer Row Level Security (accès réservé au serveur via service_role)
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_items ENABLE ROW LEVEL SECURITY;
