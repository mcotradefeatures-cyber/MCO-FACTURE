import {
  CompanySettings,
  DEFAULT_COMPANY_SETTINGS,
  InvoiceRecord,
} from '../types/invoice';
import {
  normalizeCompanySettings,
  normalizeInvoiceList,
  normalizeInvoiceRecord,
} from '../utils/sync';

const STORAGE_KEY_INVOICES = 'mco_groupe_invoices_db_v1';
const STORAGE_KEY_COMPANY = 'mco_groupe_company_settings_v1';
const MAX_KEEPALIVE_BODY_BYTES = 58_000;

interface ApiRequestOptions extends RequestInit {
  keepalive?: boolean;
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = code;
  }
}

async function apiFetch<T>(
  url: string,
  token?: string | null,
  options: ApiRequestOptions = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const { keepalive, ...restOptions } = options;
  const bodySize =
    typeof restOptions.body === 'string' ? restOptions.body.length : 0;
  const canKeepAlive = Boolean(keepalive && bodySize < MAX_KEEPALIVE_BODY_BYTES);

  const response = await fetch(url, {
    cache: 'no-store',
    ...restOptions,
    keepalive: canKeepAlive,
    headers,
  });

  const rawText = await response.text();
  let data: Record<string, unknown> | null = null;
  if (rawText.trim()) {
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      if (!response.ok) {
        throw new ApiHttpError(
          `Erreur serveur (${response.status})`,
          response.status
        );
      }
      throw new Error('Réponse serveur invalide.');
    }
  }

  if (!response.ok) {
    const serverError =
      data && typeof data.error === 'string' ? data.error : '';
    const serverCode =
      data && typeof data.code === 'string' ? data.code : undefined;
    throw new ApiHttpError(
      serverError || `Erreur serveur (${response.status})`,
      response.status,
      serverCode
    );
  }

  if (!data) {
    throw new Error('Réponse serveur vide ou invalide.');
  }

  return data as T;
}

export function loadLocalCompanySettings(): CompanySettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_COMPANY);
    if (raw) {
      return normalizeCompanySettings(JSON.parse(raw));
    }
  } catch {
    // Ignore storage read errors
  }
  return { ...DEFAULT_COMPANY_SETTINGS };
}

export function saveLocalCompanySettings(settings: CompanySettings): void {
  try {
    localStorage.setItem(STORAGE_KEY_COMPANY, JSON.stringify(settings));
  } catch {
    // Ignore storage write errors
  }
}

export function loadLocalInvoices(): InvoiceRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_INVOICES);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return normalizeInvoiceList(parsed);
  } catch {
    return [];
  }
}

export function saveLocalInvoices(invoices: InvoiceRecord[]): void {
  try {
    if (!Array.isArray(invoices)) return;
    localStorage.setItem(STORAGE_KEY_INVOICES, JSON.stringify(invoices));
  } catch {
    // Ignore storage write errors
  }
}

export async function fetchCompanySettingsApi(
  token?: string | null
): Promise<CompanySettings | null> {
  const data = await apiFetch<{ settings?: unknown }>('/api/company', token);
  if (data.settings === null) return null;
  if (!data.settings || typeof data.settings !== 'object') {
    throw new Error('Format des paramètres entreprise invalide.');
  }
  return normalizeCompanySettings(data.settings);
}

export async function saveCompanySettingsApi(
  settings: CompanySettings,
  token?: string | null,
  keepalive = false
): Promise<CompanySettings> {
  const data = await apiFetch<{ settings?: unknown }>('/api/company', token, {
    method: 'PUT',
    body: JSON.stringify(settings),
    keepalive,
  });
  if (!data.settings || typeof data.settings !== 'object') {
    throw new Error('Réponse invalide lors de la sauvegarde entreprise.');
  }
  return normalizeCompanySettings(data.settings);
}

export async function fetchInvoicesApi(
  token?: string | null
): Promise<InvoiceRecord[]> {
  const data = await apiFetch<{ invoices?: unknown }>('/api/invoices', token);
  if (!Array.isArray(data.invoices)) {
    throw new Error('Format de la liste des factures invalide.');
  }
  return normalizeInvoiceList(data.invoices);
}

export async function createInvoiceApi(
  invoice: InvoiceRecord,
  token?: string | null,
  keepalive = false
): Promise<InvoiceRecord> {
  const data = await apiFetch<{ invoice?: unknown }>('/api/invoices', token, {
    method: 'POST',
    body: JSON.stringify(invoice),
    keepalive,
  });
  const normalized = normalizeInvoiceRecord(data.invoice);
  if (!normalized) {
    throw new Error('Réponse invalide lors de la création de facture.');
  }
  return normalized;
}

export async function updateInvoiceApi(
  id: string,
  invoice: InvoiceRecord,
  token?: string | null,
  keepalive = false
): Promise<InvoiceRecord> {
  const data = await apiFetch<{ invoice?: unknown }>(
    `/api/invoices/${encodeURIComponent(id)}`,
    token,
    {
      method: 'PUT',
      body: JSON.stringify(invoice),
      keepalive,
    }
  );
  const normalized = normalizeInvoiceRecord(data.invoice);
  if (!normalized) {
    throw new Error('Réponse invalide lors de la mise à jour de facture.');
  }
  return normalized;
}

export async function deleteInvoiceApi(
  id: string,
  token?: string | null
): Promise<void> {
  await apiFetch<{ deleted: boolean }>(
    `/api/invoices/${encodeURIComponent(id)}`,
    token,
    {
      method: 'DELETE',
    }
  );
}

export async function importInvoicesApi(
  invoices: InvoiceRecord[],
  token?: string | null
): Promise<InvoiceRecord[]> {
  const data = await apiFetch<{ invoices?: unknown }>(
    '/api/invoices/import',
    token,
    {
      method: 'POST',
      body: JSON.stringify({ invoices }),
    }
  );
  if (!Array.isArray(data.invoices)) {
    throw new Error("Réponse invalide lors de l'importation.");
  }
  return normalizeInvoiceList(data.invoices);
}
