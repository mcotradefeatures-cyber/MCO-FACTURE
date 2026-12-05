import type {
  CompanySettingsPayload,
  InvoiceItemPayload,
  InvoicePayload,
} from './invoices.ts';

export interface SupabaseCompanyRow {
  id: number;
  user_id: number;
  name: string;
  tagline: string;
  phone: string;
  email: string;
  website: string;
  address: string;
  nif: string;
  stat: string;
  rcs: string;
  bank_details: string;
  footer_note: string;
  invoice_prefix: string;
  default_currency: string;
  default_tax: number;
  custom_logo_data_url: string;
  updated_at: string | null;
}

export interface SupabaseInvoiceRow {
  id: number;
  user_id: number;
  number: string;
  status: string;
  date: string;
  due_date: string;
  currency: string;
  client_name: string;
  client_phone: string;
  client_email: string;
  client_address: string;
  discount: number;
  tax: number;
  notes: string;
  created_at: string | null;
  updated_at: string | null;
}

export interface SupabaseInvoiceItemRow {
  id?: number;
  invoice_id: number;
  sort_order: number;
  description: string;
  qty: number;
  price: number;
}

export function validateSupabaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('SUPABASE_URL invalide.');
  }

  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');

  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error('SUPABASE_URL doit utiliser HTTPS.');
  }
  return parsed.origin;
}

export function mapSupabaseCompanyRow(row: SupabaseCompanyRow) {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    tagline: row.tagline,
    phone: row.phone,
    email: row.email,
    website: row.website,
    address: row.address,
    nif: row.nif,
    stat: row.stat,
    rcs: row.rcs,
    bankDetails: row.bank_details,
    footerNote: row.footer_note,
    invoicePrefix: row.invoice_prefix,
    defaultCurrency: row.default_currency,
    defaultTax: Number(row.default_tax) || 0,
    customLogoDataUrl: row.custom_logo_data_url,
    updatedAt: row.updated_at ? new Date(row.updated_at) : null,
  };
}

export function mapCompanyPayloadToSupabaseRow(
  userId: number,
  data: CompanySettingsPayload,
  updatedAtIso = new Date().toISOString()
) {
  return {
    user_id: userId,
    name: data.name,
    tagline: data.tagline,
    phone: data.phone,
    email: data.email,
    website: data.website,
    address: data.address,
    nif: data.nif,
    stat: data.stat,
    rcs: data.rcs,
    bank_details: data.bankDetails,
    footer_note: data.footerNote,
    invoice_prefix: data.invoicePrefix,
    default_currency: data.defaultCurrency,
    default_tax: data.defaultTax,
    custom_logo_data_url: data.customLogoDataUrl,
    updated_at: updatedAtIso,
  };
}

export function mapSupabaseInvoiceRow(
  row: SupabaseInvoiceRow,
  items: InvoiceItemPayload[]
) {
  return {
    id: String(row.id),
    number: row.number,
    status: row.status,
    date: row.date,
    dueDate: row.due_date,
    currency: row.currency,
    clientName: row.client_name,
    clientPhone: row.client_phone,
    clientEmail: row.client_email,
    clientAddress: row.client_address,
    discount: Number(row.discount) || 0,
    tax: Number(row.tax) || 0,
    notes: row.notes,
    items,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : undefined,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

export function mapInvoicePayloadToSupabaseRow(
  userId: number | undefined,
  payload: InvoicePayload,
  timestamps: { createdAt?: string; updatedAt: string }
) {
  const base = {
    number: payload.number,
    status: payload.status,
    date: payload.date,
    due_date: payload.dueDate,
    currency: payload.currency,
    client_name: payload.clientName,
    client_phone: payload.clientPhone,
    client_email: payload.clientEmail,
    client_address: payload.clientAddress,
    discount: payload.discount,
    tax: payload.tax,
    notes: payload.notes,
    updated_at: timestamps.updatedAt,
  };

  if (typeof userId === 'number') {
    return {
      ...base,
      user_id: userId,
      created_at: timestamps.createdAt ?? timestamps.updatedAt,
    };
  }

  return base;
}
