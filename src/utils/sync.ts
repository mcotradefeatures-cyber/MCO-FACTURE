import {
  CompanySettings,
  CurrencyCode,
  DEFAULT_COMPANY_SETTINGS,
  InvoiceItem,
  InvoiceRecord,
  InvoiceStatus,
} from '../types/invoice';
import { createEmptyInvoice } from './invoice';

const ALLOWED_STATUSES: ReadonlySet<InvoiceStatus> = new Set([
  'Payée',
  'En attente',
  'Brouillon',
]);

const ALLOWED_CURRENCIES: ReadonlySet<CurrencyCode> = new Set([
  'Ar',
  '€',
  '$',
  'FCFA',
]);

function toStringSafe(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function toFiniteNumber(val: unknown, fallback = 0): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeInvoiceItem(raw: unknown): InvoiceItem {
  const obj =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    description: toStringSafe(obj.description, ''),
    qty: Math.max(0, toFiniteNumber(obj.qty, 1)),
    price: Math.max(0, toFiniteNumber(obj.price, 0)),
  };
}

export function normalizeInvoiceRecord(raw: unknown): InvoiceRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const rawStatus = toStringSafe(obj.status, 'Payée') as InvoiceStatus;
  const rawCurrency = toStringSafe(obj.currency, 'Ar') as CurrencyCode;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items = rawItems.map(normalizeInvoiceItem);

  let id: string | null = null;
  if (typeof obj.id === 'string' && obj.id.trim()) {
    id = obj.id.trim();
  } else if (typeof obj.id === 'number' && Number.isFinite(obj.id)) {
    id = String(obj.id);
  }

  return {
    id,
    number: toStringSafe(obj.number, ''),
    status: ALLOWED_STATUSES.has(rawStatus) ? rawStatus : 'Payée',
    date: toStringSafe(obj.date, ''),
    dueDate: toStringSafe(obj.dueDate, ''),
    currency: ALLOWED_CURRENCIES.has(rawCurrency) ? rawCurrency : 'Ar',
    clientName: toStringSafe(obj.clientName, ''),
    clientPhone: toStringSafe(obj.clientPhone, ''),
    clientEmail: toStringSafe(obj.clientEmail, ''),
    clientAddress: toStringSafe(obj.clientAddress, ''),
    items: items.length > 0 ? items : [{ description: '', qty: 1, price: 0 }],
    discount: Math.max(0, Math.min(100, toFiniteNumber(obj.discount, 0))),
    tax: Math.max(0, Math.min(100, toFiniteNumber(obj.tax, 0))),
    notes: toStringSafe(obj.notes, ''),
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : undefined,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
  };
}

export function normalizeInvoiceList(raw: unknown): InvoiceRecord[] {
  if (!Array.isArray(raw)) return [];
  const list: InvoiceRecord[] = [];
  for (const entry of raw) {
    const normalized = normalizeInvoiceRecord(entry);
    if (normalized) list.push(normalized);
  }
  return list;
}

export function normalizeCompanySettings(raw: unknown): CompanySettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_COMPANY_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  const rawCurrency = toStringSafe(
    obj.defaultCurrency,
    DEFAULT_COMPANY_SETTINGS.defaultCurrency
  ) as CurrencyCode;

  return {
    name: toStringSafe(obj.name, DEFAULT_COMPANY_SETTINGS.name),
    tagline: toStringSafe(obj.tagline, DEFAULT_COMPANY_SETTINGS.tagline),
    phone: toStringSafe(obj.phone, DEFAULT_COMPANY_SETTINGS.phone),
    email: toStringSafe(obj.email, DEFAULT_COMPANY_SETTINGS.email),
    website: toStringSafe(obj.website, DEFAULT_COMPANY_SETTINGS.website),
    address: toStringSafe(obj.address, DEFAULT_COMPANY_SETTINGS.address),
    nif: toStringSafe(obj.nif, DEFAULT_COMPANY_SETTINGS.nif),
    stat: toStringSafe(obj.stat, DEFAULT_COMPANY_SETTINGS.stat),
    rcs: toStringSafe(obj.rcs, DEFAULT_COMPANY_SETTINGS.rcs),
    bankDetails: toStringSafe(
      obj.bankDetails,
      DEFAULT_COMPANY_SETTINGS.bankDetails
    ),
    footerNote: toStringSafe(
      obj.footerNote,
      DEFAULT_COMPANY_SETTINGS.footerNote
    ),
    invoicePrefix: toStringSafe(
      obj.invoicePrefix,
      DEFAULT_COMPANY_SETTINGS.invoicePrefix
    ),
    defaultCurrency: ALLOWED_CURRENCIES.has(rawCurrency)
      ? rawCurrency
      : DEFAULT_COMPANY_SETTINGS.defaultCurrency,
    defaultTax: Math.max(
      0,
      Math.min(
        100,
        toFiniteNumber(obj.defaultTax, DEFAULT_COMPANY_SETTINGS.defaultTax)
      )
    ),
    customLogoDataUrl: toStringSafe(
      obj.customLogoDataUrl,
      DEFAULT_COMPANY_SETTINGS.customLogoDataUrl
    ),
  };
}

export interface ResolveSyncedInvoiceParams {
  prev: InvoiceRecord | null | undefined;
  remoteInvoices: InvoiceRecord[] | null | undefined;
  effectiveCompany: CompanySettings;
  isInitialLoad: boolean;
  invoiceDirty: boolean;
  userStartedNewDraft: boolean;
  pinnedInvoiceId: string | null;
}

export function resolveSyncedCurrentInvoice(
  params: ResolveSyncedInvoiceParams
): InvoiceRecord {
  const safeRemote = Array.isArray(params.remoteInvoices)
    ? params.remoteInvoices
    : [];
  const safeCompany = normalizeCompanySettings(params.effectiveCompany);
  const prev = params.prev ? normalizeInvoiceRecord(params.prev) : null;

  if (params.invoiceDirty && prev) {
    return prev;
  }

  // If the user explicitly opened a specific historical invoice from "Base", keep showing that one (refreshed)
  if (params.pinnedInvoiceId && /^\d+$/.test(params.pinnedInvoiceId)) {
    const pinned = safeRemote.find((inv) => inv.id === params.pinnedInvoiceId);
    if (pinned) {
      if (prev && JSON.stringify(pinned) === JSON.stringify(prev)) {
        return prev;
      }
      return pinned;
    }
    return safeRemote[0] ?? createEmptyInvoice(safeRemote, safeCompany);
  }

  // Respect an actively started blank draft before auto-save fires
  if (params.userStartedNewDraft && prev) {
    return prev;
  }

  // Default shared behavior: keep all unpinned devices aligned on the most recently updated shared invoice
  if (safeRemote.length > 0) {
    const latest = safeRemote[0];
    if (prev && JSON.stringify(latest) === JSON.stringify(prev)) {
      return prev;
    }
    return latest;
  }

  if (params.isInitialLoad || !prev) {
    return createEmptyInvoice(safeRemote, safeCompany);
  }

  return prev;
}
