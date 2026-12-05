import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mapCompanyPayloadToSupabaseRow,
  mapInvoicePayloadToSupabaseRow,
  mapSupabaseCompanyRow,
  mapSupabaseInvoiceRow,
  validateSupabaseUrl,
} from './supabase-mapper.ts';

test('validateSupabaseUrl accepts valid HTTPS Supabase URLs and rejects insecure external HTTP', () => {
  assert.equal(
    validateSupabaseUrl('https://xyzcompany.supabase.co/'),
    'https://xyzcompany.supabase.co'
  );
  assert.equal(
    validateSupabaseUrl('http://localhost:54321'),
    'http://localhost:54321'
  );
  assert.throws(() => validateSupabaseUrl('http://example.com'), /HTTPS/);
  assert.throws(() => validateSupabaseUrl('not-a-url'), /invalide/);
});

test('company mapper converts between camelCase payload and snake_case Supabase row', () => {
  const row = mapCompanyPayloadToSupabaseRow(
    1,
    {
      name: 'MCO GROUPE',
      tagline: 'LOGICIELS',
      phone: '+261 34 00 000 00',
      email: 'contact@mcogroupe.mg',
      website: 'www.mcogroupe.mg',
      address: 'Antananarivo',
      nif: '3012419020',
      stat: '47219 11 2022 0 08915',
      rcs: '',
      bankDetails: 'BNI',
      footerNote: 'MCO GROUPE',
      invoicePrefix: 'FAC',
      defaultCurrency: 'Ar',
      defaultTax: 20,
      customLogoDataUrl: '',
    },
    '2026-12-05T10:00:00.000Z'
  );

  assert.equal(row.user_id, 1);
  assert.equal(row.invoice_prefix, 'FAC');
  assert.equal(row.default_tax, 20);

  const mapped = mapSupabaseCompanyRow({
    id: 4,
    ...row,
  });

  assert.equal(mapped.id, 4);
  assert.equal(mapped.userId, 1);
  assert.equal(mapped.invoicePrefix, 'FAC');
  assert.equal(mapped.defaultCurrency, 'Ar');
  assert.equal(mapped.defaultTax, 20);
  assert.ok(mapped.updatedAt instanceof Date);
});

test('invoice mapper converts snake_case Supabase invoice rows and items properly', () => {
  const insertRow = mapInvoicePayloadToSupabaseRow(
    2,
    {
      number: 'FAC-2026-010',
      status: 'En attente',
      date: '2026-12-05',
      dueDate: '2026-12-20',
      currency: 'Ar',
      clientName: 'Client Supabase',
      clientPhone: '03400',
      clientEmail: 'c@s.mg',
      clientAddress: 'Tana',
      discount: 5,
      tax: 0,
      notes: 'Merci',
      items: [{ description: 'Abonnement', qty: 2, price: 25000 }],
    },
    { updatedAt: '2026-12-05T10:00:00.000Z' }
  );

  assert.equal(insertRow.client_name, 'Client Supabase');
  assert.equal(insertRow.due_date, '2026-12-20');

  const mapped = mapSupabaseInvoiceRow(
    {
      id: 15,
      user_id: 2,
      number: insertRow.number,
      status: insertRow.status,
      date: insertRow.date,
      due_date: insertRow.due_date,
      currency: insertRow.currency,
      client_name: insertRow.client_name,
      client_phone: insertRow.client_phone,
      client_email: insertRow.client_email,
      client_address: insertRow.client_address,
      discount: insertRow.discount,
      tax: insertRow.tax,
      notes: insertRow.notes,
      created_at: '2026-12-05T10:00:00.000Z',
      updated_at: '2026-12-05T10:00:00.000Z',
    },
    [{ description: 'Abonnement', qty: 2, price: 25000 }]
  );

  assert.equal(mapped.id, '15');
  assert.equal(mapped.clientName, 'Client Supabase');
  assert.equal(mapped.items[0].price, 25000);
});

test('missing-table detection preserves actionable schema error across nested catches', async () => {
  const {
    DatabaseSchemaError,
    formatSupabaseErrorMessage,
    isMissingTableError,
    rethrowSupabaseError,
  } = await import('./index.ts');

  assert.equal(
    isMissingTableError({
      code: 'PGRST205',
      message: "Could not find the table 'public.invoices' in the schema cache",
    }),
    true
  );

  const schemaErr = new DatabaseSchemaError();
  assert.equal(
    formatSupabaseErrorMessage(schemaErr, 'Generic fallback'),
    schemaErr.message
  );

  assert.throws(
    () =>
      rethrowSupabaseError(
        schemaErr,
        'getSharedCompanySettings',
        'Impossible de charger'
      ),
    (err: unknown) => err instanceof DatabaseSchemaError
  );
});
