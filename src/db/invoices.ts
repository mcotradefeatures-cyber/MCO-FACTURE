import { asc, desc, eq, inArray } from 'drizzle-orm';
import {
  ensureSchemaReady,
  resolveSupabaseBackend,
  rethrowSupabaseError,
  type SupabaseBackendMode,
} from './index.ts';
import { companySettings, invoiceItems, invoices } from './schema.ts';
import {
  mapCompanyPayloadToSupabaseRow,
  mapInvoicePayloadToSupabaseRow,
  mapSupabaseCompanyRow,
  mapSupabaseInvoiceRow,
  type SupabaseCompanyRow,
  type SupabaseInvoiceItemRow,
  type SupabaseInvoiceRow,
} from './supabase-mapper.ts';
import { getSharedWorkspaceUserId } from './users.ts';

export interface CompanySettingsPayload {
  name: string;
  tagline: string;
  phone: string;
  email: string;
  website: string;
  address: string;
  nif: string;
  stat: string;
  rcs: string;
  bankDetails: string;
  footerNote: string;
  invoicePrefix: string;
  defaultCurrency: string;
  defaultTax: number;
  customLogoDataUrl: string;
}

export interface InvoiceItemPayload {
  description: string;
  qty: number;
  price: number;
}

export interface InvoicePayload {
  number: string;
  status: string;
  date: string;
  dueDate: string;
  currency: string;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  clientAddress: string;
  discount: number;
  tax: number;
  notes: string;
  items: InvoiceItemPayload[];
}

export class DuplicateInvoiceError extends Error {
  readonly statusCode = 409;
  readonly code = 'DUPLICATE_NUMBER';
  constructor(invoiceNumber: string) {
    super(`Une facture avec le numéro « ${invoiceNumber} » existe déjà.`);
    this.name = 'DuplicateInvoiceError';
  }
}

export function normalizeInvoiceNumberKey(invoiceNumber: string): string {
  return (invoiceNumber || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

async function findExistingInvoiceIdByNumber(
  backend: SupabaseBackendMode,
  invoiceNumber: string,
  excludeInvoiceId?: number
): Promise<number | null> {
  const targetKey = normalizeInvoiceNumberKey(invoiceNumber);
  if (!targetKey) return null;

  if (backend.kind === 'supabase-rest') {
    const { data, error } = await backend.client
      .from('invoices')
      .select('id, number')
      .order('updated_at', { ascending: false })
      .order('id', { ascending: false });

    if (error) throw error;
    for (const row of (data ?? []) as Array<{ id: number; number: string }>) {
      if (excludeInvoiceId !== undefined && row.id === excludeInvoiceId) {
        continue;
      }
      if (normalizeInvoiceNumberKey(row.number) === targetKey) {
        return row.id;
      }
    }
    return null;
  }

  const rows = await backend.db
    .select({ id: invoices.id, number: invoices.number })
    .from(invoices)
    .orderBy(desc(invoices.updatedAt), desc(invoices.id));

  for (const row of rows) {
    if (excludeInvoiceId !== undefined && row.id === excludeInvoiceId) {
      continue;
    }
    if (normalizeInvoiceNumberKey(row.number) === targetKey) {
      return row.id;
    }
  }
  return null;
}

export async function getSharedCompanySettings() {
  try {
    const backend = resolveSupabaseBackend();
    const sharedUserId = await getSharedWorkspaceUserId();

    if (backend.kind === 'supabase-rest') {
      const { data: sharedRow, error: sharedErr } = await backend.client
        .from('company_settings')
        .select('*')
        .eq('user_id', sharedUserId)
        .maybeSingle();

      if (sharedErr) throw sharedErr;
      if (sharedRow) {
        return mapSupabaseCompanyRow(sharedRow as SupabaseCompanyRow);
      }

      const { data: fallbackRows, error: fallbackErr } = await backend.client
        .from('company_settings')
        .select('*')
        .order('updated_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1);

      if (fallbackErr) throw fallbackErr;
      return fallbackRows?.[0]
        ? mapSupabaseCompanyRow(fallbackRows[0] as SupabaseCompanyRow)
        : null;
    }

    const sharedRows = await backend.db
      .select()
      .from(companySettings)
      .where(eq(companySettings.userId, sharedUserId));
    if (sharedRows[0]) {
      return sharedRows[0];
    }

    const fallbackRows = await backend.db
      .select()
      .from(companySettings)
      .orderBy(desc(companySettings.updatedAt), desc(companySettings.id))
      .limit(1);
    return fallbackRows[0] ?? null;
  } catch (error) {
    rethrowSupabaseError(
      error,
      'getSharedCompanySettings',
      'Impossible de charger les paramètres entreprise depuis Supabase.'
    );
  }
}

export async function upsertSharedCompanySettings(data: CompanySettingsPayload) {
  try {
    const backend = resolveSupabaseBackend();
    const sharedUserId = await getSharedWorkspaceUserId();

    if (backend.kind === 'supabase-rest') {
      const rowPayload = mapCompanyPayloadToSupabaseRow(
        sharedUserId,
        data,
        new Date().toISOString()
      );
      const { data: savedRow, error } = await backend.client
        .from('company_settings')
        .upsert(rowPayload, { onConflict: 'user_id' })
        .select('*')
        .single();

      if (error || !savedRow) {
        throw error ?? new Error('Company upsert returned no row.');
      }
      return mapSupabaseCompanyRow(savedRow as SupabaseCompanyRow);
    }

    const now = new Date();
    const result = await backend.db
      .insert(companySettings)
      .values({
        userId: sharedUserId,
        name: data.name,
        tagline: data.tagline,
        phone: data.phone,
        email: data.email,
        website: data.website,
        address: data.address,
        nif: data.nif,
        stat: data.stat,
        rcs: data.rcs,
        bankDetails: data.bankDetails,
        footerNote: data.footerNote,
        invoicePrefix: data.invoicePrefix,
        defaultCurrency: data.defaultCurrency,
        defaultTax: data.defaultTax,
        customLogoDataUrl: data.customLogoDataUrl,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: companySettings.userId,
        set: {
          name: data.name,
          tagline: data.tagline,
          phone: data.phone,
          email: data.email,
          website: data.website,
          address: data.address,
          nif: data.nif,
          stat: data.stat,
          rcs: data.rcs,
          bankDetails: data.bankDetails,
          footerNote: data.footerNote,
          invoicePrefix: data.invoicePrefix,
          defaultCurrency: data.defaultCurrency,
          defaultTax: data.defaultTax,
          customLogoDataUrl: data.customLogoDataUrl,
          updatedAt: now,
        },
      })
      .returning();

    return result[0];
  } catch (error) {
    rethrowSupabaseError(
      error,
      'upsertSharedCompanySettings',
      'Impossible de sauvegarder les paramètres entreprise sur Supabase.'
    );
  }
}

export async function listAllSharedInvoices() {
  try {
    const backend = resolveSupabaseBackend();

    if (backend.kind === 'supabase-rest') {
      try {
        await ensureSchemaReady();
      } catch {
        // Ignore optional DDL if using REST-only credentials
      }

      const { data: invoiceRows, error: invErr } = await backend.client
        .from('invoices')
        .select('*')
        .order('updated_at', { ascending: false })
        .order('id', { ascending: false });

      if (invErr) throw invErr;
      if (!invoiceRows || invoiceRows.length === 0) return [];

      const typedInvoices = invoiceRows as SupabaseInvoiceRow[];
      const invoiceIds = typedInvoices.map((inv) => inv.id);

      const { data: itemsRows, error: itemsErr } = await backend.client
        .from('invoice_items')
        .select('*')
        .in('invoice_id', invoiceIds)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true });

      if (itemsErr) throw itemsErr;

      const itemsByInvoice = new Map<number, InvoiceItemPayload[]>();
      for (const row of (itemsRows ?? []) as SupabaseInvoiceItemRow[]) {
        const list = itemsByInvoice.get(row.invoice_id) ?? [];
        list.push({
          description: row.description,
          qty: Number(row.qty) || 0,
          price: Number(row.price) || 0,
        });
        itemsByInvoice.set(row.invoice_id, list);
      }

      return typedInvoices.map((inv) =>
        mapSupabaseInvoiceRow(inv, itemsByInvoice.get(inv.id) ?? [])
      );
    }

    await ensureSchemaReady();
    const invoiceRows = await backend.db
      .select()
      .from(invoices)
      .orderBy(desc(invoices.updatedAt), desc(invoices.id));

    if (invoiceRows.length === 0) return [];

    const invoiceIds = invoiceRows.map((inv) => inv.id);
    const itemsRows = await backend.db
      .select()
      .from(invoiceItems)
      .where(inArray(invoiceItems.invoiceId, invoiceIds))
      .orderBy(asc(invoiceItems.sortOrder), asc(invoiceItems.id));

    const itemsByInvoice = new Map<number, InvoiceItemPayload[]>();
    for (const row of itemsRows) {
      const list = itemsByInvoice.get(row.invoiceId) ?? [];
      list.push({
        description: row.description,
        qty: row.qty,
        price: row.price,
      });
      itemsByInvoice.set(row.invoiceId, list);
    }

    return invoiceRows.map((inv) => ({
      id: String(inv.id),
      number: inv.number,
      status: inv.status,
      date: inv.date,
      dueDate: inv.dueDate,
      currency: inv.currency,
      clientName: inv.clientName,
      clientPhone: inv.clientPhone,
      clientEmail: inv.clientEmail,
      clientAddress: inv.clientAddress,
      discount: inv.discount,
      tax: inv.tax,
      notes: inv.notes,
      items: itemsByInvoice.get(inv.id) ?? [],
      createdAt: inv.createdAt?.toISOString() ?? undefined,
      updatedAt: inv.updatedAt?.toISOString() ?? undefined,
    }));
  } catch (error) {
    rethrowSupabaseError(
      error,
      'listAllSharedInvoices',
      'Impossible de charger les factures depuis Supabase.'
    );
  }
}

export async function createSharedInvoice(
  actorUserId: number | undefined,
  payload: InvoicePayload
) {
  try {
    const backend = resolveSupabaseBackend();

    if (backend.kind === 'supabase-rest') {
      try {
        await ensureSchemaReady();
      } catch {
        // Ignore optional DDL if using REST-only credentials
      }
    } else {
      await ensureSchemaReady();
    }

    // Éviter les doublons : si ce numéro existe déjà en base, mettre à jour la facture existante
    const existingId = await findExistingInvoiceIdByNumber(
      backend,
      payload.number
    );
    if (existingId !== null) {
      const updated = await updateSharedInvoice(existingId, payload);
      if (updated) {
        return updated;
      }
    }

    const ownerId = actorUserId ?? (await getSharedWorkspaceUserId());
    const cleanItems = payload.items.length
      ? payload.items
      : [{ description: '', qty: 1, price: 0 }];

    if (backend.kind === 'supabase-rest') {
      const nowIso = new Date().toISOString();
      const insertRow = mapInvoicePayloadToSupabaseRow(ownerId, payload, {
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      const { data: inserted, error: invErr } = await backend.client
        .from('invoices')
        .insert(insertRow)
        .select('*')
        .single();

      if (invErr || !inserted) {
        throw invErr ?? new Error('Insert invoice returned no row.');
      }

      const typedInserted = inserted as SupabaseInvoiceRow;
      const { error: itemsErr } = await backend.client
        .from('invoice_items')
        .insert(
          cleanItems.map((item, idx) => ({
            invoice_id: typedInserted.id,
            sort_order: idx,
            description: item.description,
            qty: item.qty,
            price: item.price,
          }))
        );

      if (itemsErr) {
        await backend.client
          .from('invoices')
          .delete()
          .eq('id', typedInserted.id);
        throw itemsErr;
      }

      return mapSupabaseInvoiceRow(typedInserted, cleanItems);
    }

    return await backend.db.transaction(async (tx) => {
      const now = new Date();
      const [inserted] = await tx
        .insert(invoices)
        .values({
          userId: ownerId,
          number: payload.number,
          status: payload.status,
          date: payload.date,
          dueDate: payload.dueDate,
          currency: payload.currency,
          clientName: payload.clientName,
          clientPhone: payload.clientPhone,
          clientEmail: payload.clientEmail,
          clientAddress: payload.clientAddress,
          discount: payload.discount,
          tax: payload.tax,
          notes: payload.notes,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await tx.insert(invoiceItems).values(
        cleanItems.map((item, idx) => ({
          invoiceId: inserted.id,
          sortOrder: idx,
          description: item.description,
          qty: item.qty,
          price: item.price,
        }))
      );

      return {
        id: String(inserted.id),
        number: inserted.number,
        status: inserted.status,
        date: inserted.date,
        dueDate: inserted.dueDate,
        currency: inserted.currency,
        clientName: inserted.clientName,
        clientPhone: inserted.clientPhone,
        clientEmail: inserted.clientEmail,
        clientAddress: inserted.clientAddress,
        discount: inserted.discount,
        tax: inserted.tax,
        notes: inserted.notes,
        items: cleanItems,
        createdAt: inserted.createdAt?.toISOString(),
        updatedAt: inserted.updatedAt?.toISOString(),
      };
    });
  } catch (error) {
    rethrowSupabaseError(
      error,
      'createSharedInvoice',
      'Impossible de créer la facture sur Supabase.'
    );
  }
}

export async function updateSharedInvoice(
  invoiceId: number,
  payload: InvoicePayload
) {
  try {
    const backend = resolveSupabaseBackend();
    const cleanItems = payload.items.length
      ? payload.items
      : [{ description: '', qty: 1, price: 0 }];

    if (backend.kind === 'supabase-rest') {
      try {
        await ensureSchemaReady();
      } catch {
        // Ignore optional DDL if using REST-only credentials
      }

      const conflictingId = await findExistingInvoiceIdByNumber(
        backend,
        payload.number,
        invoiceId
      );
      if (conflictingId !== null) {
        throw new DuplicateInvoiceError(payload.number);
      }

      const updateRow = mapInvoicePayloadToSupabaseRow(undefined, payload, {
        updatedAt: new Date().toISOString(),
      });

      const { data: updated, error: invErr } = await backend.client
        .from('invoices')
        .update(updateRow)
        .eq('id', invoiceId)
        .select('*')
        .maybeSingle();

      if (invErr) throw invErr;
      if (!updated) return null;

      const typedUpdated = updated as SupabaseInvoiceRow;
      const { error: delErr } = await backend.client
        .from('invoice_items')
        .delete()
        .eq('invoice_id', typedUpdated.id);
      if (delErr) throw delErr;

      const { error: insErr } = await backend.client
        .from('invoice_items')
        .insert(
          cleanItems.map((item, idx) => ({
            invoice_id: typedUpdated.id,
            sort_order: idx,
            description: item.description,
            qty: item.qty,
            price: item.price,
          }))
        );
      if (insErr) throw insErr;

      return mapSupabaseInvoiceRow(typedUpdated, cleanItems);
    }

    await ensureSchemaReady();
    const conflictingId = await findExistingInvoiceIdByNumber(
      backend,
      payload.number,
      invoiceId
    );
    if (conflictingId !== null) {
      throw new DuplicateInvoiceError(payload.number);
    }

    return await backend.db.transaction(async (tx) => {
      const now = new Date();
      const [updated] = await tx
        .update(invoices)
        .set({
          number: payload.number,
          status: payload.status,
          date: payload.date,
          dueDate: payload.dueDate,
          currency: payload.currency,
          clientName: payload.clientName,
          clientPhone: payload.clientPhone,
          clientEmail: payload.clientEmail,
          clientAddress: payload.clientAddress,
          discount: payload.discount,
          tax: payload.tax,
          notes: payload.notes,
          updatedAt: now,
        })
        .where(eq(invoices.id, invoiceId))
        .returning();

      if (!updated) {
        return null;
      }

      await tx
        .delete(invoiceItems)
        .where(eq(invoiceItems.invoiceId, updated.id));

      await tx.insert(invoiceItems).values(
        cleanItems.map((item, idx) => ({
          invoiceId: updated.id,
          sortOrder: idx,
          description: item.description,
          qty: item.qty,
          price: item.price,
        }))
      );

      return {
        id: String(updated.id),
        number: updated.number,
        status: updated.status,
        date: updated.date,
        dueDate: updated.dueDate,
        currency: updated.currency,
        clientName: updated.clientName,
        clientPhone: updated.clientPhone,
        clientEmail: updated.clientEmail,
        clientAddress: updated.clientAddress,
        discount: updated.discount,
        tax: updated.tax,
        notes: updated.notes,
        items: cleanItems,
        createdAt: updated.createdAt?.toISOString(),
        updatedAt: updated.updatedAt?.toISOString(),
      };
    });
  } catch (error) {
    rethrowSupabaseError(
      error,
      'updateSharedInvoice',
      'Impossible de mettre à jour la facture sur Supabase.'
    );
  }
}

export async function deleteSharedInvoice(invoiceId: number) {
  try {
    const backend = resolveSupabaseBackend();

    if (backend.kind === 'supabase-rest') {
      try {
        await ensureSchemaReady();
      } catch {
        // Ignore optional DDL if using REST-only credentials
      }

      const { data: deleted, error } = await backend.client
        .from('invoices')
        .delete()
        .eq('id', invoiceId)
        .select('id');

      if (error) throw error;
      return Boolean(deleted && deleted.length > 0);
    }

    await ensureSchemaReady();
    const deleted = await backend.db
      .delete(invoices)
      .where(eq(invoices.id, invoiceId))
      .returning({ id: invoices.id });

    return deleted.length > 0;
  } catch (error) {
    rethrowSupabaseError(
      error,
      'deleteSharedInvoice',
      'Impossible de supprimer la facture sur Supabase.'
    );
  }
}
