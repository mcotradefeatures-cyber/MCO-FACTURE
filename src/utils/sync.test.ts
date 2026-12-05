import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCompanySettings,
  normalizeInvoiceList,
  normalizeInvoiceRecord,
  resolveSyncedCurrentInvoice,
} from './sync';
import { DEFAULT_COMPANY_SETTINGS, InvoiceRecord } from '../types/invoice';

function sampleInvoice(overrides: Partial<InvoiceRecord> = {}): InvoiceRecord {
  return {
    id: '2',
    number: 'FAC-2026-001',
    status: 'En attente',
    date: '2026-12-03',
    dueDate: '2026-12-18',
    currency: 'Ar',
    clientName: 'Client A',
    clientPhone: '',
    clientEmail: '',
    clientAddress: '',
    items: [{ description: 'Service', qty: 1, price: 50000 }],
    discount: 0,
    tax: 0,
    notes: '',
    ...overrides,
  };
}

test('normalizeInvoiceList handles undefined, non-array, and malformed items safely', () => {
  assert.deepEqual(normalizeInvoiceList(undefined), []);
  assert.deepEqual(normalizeInvoiceList({ bad: true }), []);

  const list = normalizeInvoiceList([
    null,
    'invalid',
    { id: 7, number: 'FAC-2026-007', items: null },
  ]);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, '7');
  assert.equal(list[0].items.length, 1);
  assert.equal(list[0].status, 'Payée');
});

test('normalizeInvoiceRecord coerces corrupted fields without throwing', () => {
  const rec = normalizeInvoiceRecord({
    id: '3',
    number: 'FAC-2026-003',
    status: 'UNKNOWN_STATUS',
    currency: 'INVALID',
    discount: 999,
    tax: -5,
    items: [{ description: 'Produit', qty: '2', price: '15000' }],
  });

  assert.ok(rec);
  assert.equal(rec.status, 'Payée');
  assert.equal(rec.currency, 'Ar');
  assert.equal(rec.discount, 100);
  assert.equal(rec.tax, 0);
  assert.equal(rec.items[0].qty, 2);
  assert.equal(rec.items[0].price, 15000);
});

test('resolveSyncedCurrentInvoice never crashes when remoteInvoices or prev is undefined', () => {
  const resolved = resolveSyncedCurrentInvoice({
    prev: undefined,
    remoteInvoices: undefined,
    effectiveCompany: DEFAULT_COMPANY_SETTINGS,
    isInitialLoad: true,
    invoiceDirty: false,
    userStartedNewDraft: false,
    pinnedInvoiceId: null,
  });

  assert.equal(resolved.id, null);
  assert.ok(resolved.number.startsWith('FAC-'));
  assert.ok(Array.isArray(resolved.items));
});

test('resolveSyncedCurrentInvoice syncs unpinned device to newest shared invoice when another device creates one', () => {
  const older = sampleInvoice({ id: '2', number: 'FAC-2026-001' });
  const newer = sampleInvoice({
    id: '3',
    number: 'FAC-2026-002',
    clientName: 'Nouveau Client Mobile',
  });

  const resolved = resolveSyncedCurrentInvoice({
    prev: older,
    remoteInvoices: [newer, older],
    effectiveCompany: DEFAULT_COMPANY_SETTINGS,
    isInitialLoad: false,
    invoiceDirty: false,
    userStartedNewDraft: false,
    pinnedInvoiceId: null,
  });

  assert.equal(resolved.id, '3');
  assert.equal(resolved.clientName, 'Nouveau Client Mobile');
});

test('resolveSyncedCurrentInvoice preserves explicitly pinned historical invoice and refreshes its edits', () => {
  const olderEdited = sampleInvoice({
    id: '2',
    number: 'FAC-2026-001',
    status: 'Payée',
  });
  const newer = sampleInvoice({ id: '3', number: 'FAC-2026-002' });

  const resolved = resolveSyncedCurrentInvoice({
    prev: sampleInvoice({ id: '2', status: 'En attente' }),
    remoteInvoices: [newer, olderEdited],
    effectiveCompany: DEFAULT_COMPANY_SETTINGS,
    isInitialLoad: false,
    invoiceDirty: false,
    userStartedNewDraft: false,
    pinnedInvoiceId: '2',
  });

  assert.equal(resolved.id, '2');
  assert.equal(resolved.status, 'Payée');
});

test('resolveSyncedCurrentInvoice falls back to latest when pinned invoice is deleted on another device', () => {
  const remaining = sampleInvoice({ id: '3', number: 'FAC-2026-002' });

  const resolved = resolveSyncedCurrentInvoice({
    prev: sampleInvoice({ id: '2' }),
    remoteInvoices: [remaining],
    effectiveCompany: DEFAULT_COMPANY_SETTINGS,
    isInitialLoad: false,
    invoiceDirty: false,
    userStartedNewDraft: false,
    pinnedInvoiceId: '2',
  });

  assert.equal(resolved.id, '3');
});

test('resolveSyncedCurrentInvoice preserves local unsaved edits when dirty', () => {
  const localEditing = sampleInvoice({ id: '2', clientName: 'En cours...' });
  const remote = sampleInvoice({ id: '2', clientName: 'Ancien nom' });

  const resolved = resolveSyncedCurrentInvoice({
    prev: localEditing,
    remoteInvoices: [remote],
    effectiveCompany: DEFAULT_COMPANY_SETTINGS,
    isInitialLoad: false,
    invoiceDirty: true,
    userStartedNewDraft: false,
    pinnedInvoiceId: null,
  });

  assert.equal(resolved.clientName, 'En cours...');
});

test('normalizeCompanySettings applies defaults for missing fields', () => {
  const normalized = normalizeCompanySettings({ name: 'MCO TEST', nif: '123' });
  assert.equal(normalized.name, 'MCO TEST');
  assert.equal(normalized.nif, '123');
  assert.equal(normalized.invoicePrefix, DEFAULT_COMPANY_SETTINGS.invoicePrefix);
});

test('resolveSyncedCurrentInvoice preserves new empty draft created right after saving or downloading', () => {
  const justSaved = sampleInvoice({ id: '10', number: 'FAC-2026-004' });
  const freshDraft = sampleInvoice({
    id: null,
    number: 'FAC-2026-005',
    clientName: '',
  });

  const resolved = resolveSyncedCurrentInvoice({
    prev: freshDraft,
    remoteInvoices: [justSaved],
    effectiveCompany: DEFAULT_COMPANY_SETTINGS,
    isInitialLoad: false,
    invoiceDirty: false,
    userStartedNewDraft: true,
    pinnedInvoiceId: null,
  });

  assert.equal(resolved.id, null);
  assert.equal(resolved.number, 'FAC-2026-005');
  assert.equal(resolved.clientName, '');
});
