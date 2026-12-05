import React, {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Building2,
  Check,
  Copy,
  Database,
  FileEdit,
  LogIn,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { InvoiceEditor } from './components/InvoiceEditor';
import {
  CompanySettings,
  DEFAULT_COMPANY_SETTINGS,
  InvoiceRecord,
} from './types/invoice';
import {
  createEmptyInvoice,
  deduplicateInvoicesByNumber,
  extractSavedClients,
  findInvoiceByNumber,
  getTodayISO,
  normalizeInvoiceNumber,
  validateInvoiceForSave,
} from './utils/invoice';
import {
  ApiHttpError,
  createInvoiceApi,
  deleteInvoiceApi,
  fetchCompanySettingsApi,
  fetchInvoicesApi,
  importInvoicesApi,
  loadLocalCompanySettings,
  loadLocalInvoices,
  saveCompanySettingsApi,
  saveLocalCompanySettings,
  saveLocalInvoices,
  updateInvoiceApi,
} from './services/api';
import {
  normalizeCompanySettings,
  normalizeInvoiceList,
  resolveSyncedCurrentInvoice,
} from './utils/sync';
import supabaseSchemaSql from '../supabase/schema.sql?raw';

const DatabaseView = lazy(() =>
  import('./components/DatabaseView').then((m) => ({ default: m.DatabaseView }))
);

const CompanySettingsView = lazy(() =>
  import('./components/CompanySettingsView').then((m) => ({
    default: m.CompanySettingsView,
  }))
);

type ActiveTab = 'editor' | 'database' | 'company';
type AutoSaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'local';

interface ToastMessage {
  id: number;
  text: string;
  type: 'success' | 'error';
}

const AUTO_SAVE_DELAY_MS = 700;
const SHARED_REFRESH_INTERVAL_MS = 5000;

function BillingAppShell() {
  const {
    user,
    loading: authLoading,
    signInWithGoogle,
    signOutUser,
    getFreshToken,
  } = useAuth();

  const [activeTab, setActiveTab] = useState<ActiveTab>('editor');
  const [mobilePane, setMobilePane] = useState<'form' | 'preview'>('form');
  const [company, setCompany] = useState<CompanySettings>(() =>
    loadLocalCompanySettings()
  );
  const [invoices, setInvoices] = useState<InvoiceRecord[]>(() =>
    loadLocalInvoices()
  );
  const [currentInvoice, setCurrentInvoice] = useState<InvoiceRecord>(() =>
    createEmptyInvoice(loadLocalInvoices(), loadLocalCompanySettings())
  );
  const [autoSaveState, setAutoSaveState] = useState<AutoSaveState>('idle');
  const [isSaving, setIsSaving] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [showSchemaSql, setShowSchemaSql] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const printAreaRef = useRef<HTMLDivElement | null>(null);
  const pendingQuickActionRef = useRef<'print' | 'pdf' | null>(null);
  const toastIdRef = useRef(1);

  // Références pour éviter les conflits d'enregistrement automatique
  const currentInvoiceRef = useRef(currentInvoice);
  currentInvoiceRef.current = currentInvoice;
  const invoicesRef = useRef(invoices);
  invoicesRef.current = invoices;
  const companyRef = useRef(company);
  companyRef.current = company;

  const invoiceDirtyRef = useRef(false);
  const invoiceSaveInFlightRef = useRef(false);
  const invoiceSavePromiseRef = useRef<Promise<'saved' | 'local' | 'blocked'> | null>(null);
  const invoicePendingResaveRef = useRef(false);
  const userStartedNewDraftRef = useRef(false);
  const pinnedInvoiceIdRef = useRef<string | null>(null);
  const syncFailureCountRef = useRef(0);
  const schemaMissingRef = useRef(false);

  const companyDirtyRef = useRef(false);
  const companyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const companySaveInFlightRef = useRef(false);
  const companySavePromiseRef = useRef<Promise<boolean> | null>(null);
  const companyPendingResaveRef = useRef(false);

  const showToast = useCallback(
    (text: string, type: 'success' | 'error' = 'success') => {
      const id = toastIdRef.current++;
      setToasts((prev) => [...prev, { id, text, type }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3200);
    },
    []
  );

  const persistInvoiceNow = useCallback(
    async (
      explicitToast = false,
      keepalive = false
    ): Promise<'saved' | 'local' | 'blocked'> => {
      const snapshot = currentInvoiceRef.current;
      const validationErr = validateInvoiceForSave(snapshot);
      if (validationErr) {
        if (explicitToast) showToast(validationErr, 'error');
        return 'blocked';
      }

      if (invoiceSaveInFlightRef.current && invoiceSavePromiseRef.current) {
        invoicePendingResaveRef.current = true;
        return invoiceSavePromiseRef.current;
      }

      invoiceSaveInFlightRef.current = true;
      setAutoSaveState('saving');
      if (explicitToast) setIsSaving(true);

      const runPromise = (async (): Promise<'saved' | 'local' | 'blocked'> => {
        let outcome: 'saved' | 'local' | 'blocked' = 'local';
        try {
          const token = user ? await getFreshToken() : null;
          const baseList = Array.isArray(invoicesRef.current)
            ? invoicesRef.current
            : [];
          const hasNumericId = Boolean(
            snapshot.id && /^\d+$/.test(snapshot.id)
          );
          const matchingByNumber = !hasNumericId
            ? findInvoiceByNumber(baseList, snapshot.number)
            : undefined;
          const targetDbId = hasNumericId
            ? snapshot.id!
            : matchingByNumber?.id && /^\d+$/.test(matchingByNumber.id)
              ? matchingByNumber.id
              : null;

          const savedRecord = targetDbId
            ? await updateInvoiceApi(targetDbId, snapshot, token, keepalive)
            : await createInvoiceApi(snapshot, token, keepalive);

          const withoutTempLocal =
            snapshot.id && snapshot.id.startsWith('local_')
              ? baseList.filter((inv) => inv.id !== snapshot.id)
              : baseList;

          // Placer la facture enregistrée en tête de liste sans doublon
          const nextList = deduplicateInvoicesByNumber([
            savedRecord,
            ...withoutTempLocal.filter((inv) => inv.id !== savedRecord.id),
          ]);

          invoicesRef.current = nextList;
          saveLocalInvoices(nextList);
          setInvoices(nextList);

          userStartedNewDraftRef.current = false;
          pinnedInvoiceIdRef.current = null;
          setCurrentInvoice((prev) => ({
            ...prev,
            id: savedRecord.id,
            createdAt: savedRecord.createdAt,
            updatedAt: savedRecord.updatedAt,
          }));
          currentInvoiceRef.current = {
            ...currentInvoiceRef.current,
            id: savedRecord.id,
            createdAt: savedRecord.createdAt,
            updatedAt: savedRecord.updatedAt,
          };

          if (!invoicePendingResaveRef.current) {
            invoiceDirtyRef.current = false;
          }
          syncFailureCountRef.current = 0;
          schemaMissingRef.current = false;
          setSchemaMissing(false);
          setAutoSaveState('saved');
          outcome = 'saved';

          if (explicitToast) {
            showToast(
              targetDbId
                ? `Facture ${savedRecord.number} mise à jour · Nouvelle facture prête.`
                : `Facture ${savedRecord.number} enregistrée · Nouvelle facture prête.`
            );
          }
        } catch (err) {
          if (err instanceof ApiHttpError && err.code === 'SCHEMA_MISSING') {
            schemaMissingRef.current = true;
            setSchemaMissing(true);
          }

          if (err instanceof ApiHttpError && err.status === 409) {
            setAutoSaveState('pending');
            showToast(err.message, 'error');
            return 'blocked';
          }

          // Sauvegarde locale de secours si la base est momentanément inaccessible
          const nowIso = new Date().toISOString();
          const localId =
            snapshot.id ||
            `local_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const localRecord: InvoiceRecord = {
            ...snapshot,
            id: localId,
            createdAt: snapshot.createdAt || nowIso,
            updatedAt: nowIso,
          };

          const baseList = Array.isArray(invoicesRef.current)
            ? invoicesRef.current
            : [];
          const nextList = deduplicateInvoicesByNumber([
            localRecord,
            ...baseList.filter((inv) => inv.id !== localId),
          ]);
          invoicesRef.current = nextList;
          saveLocalInvoices(nextList);
          setInvoices(nextList);

          currentInvoiceRef.current = {
            ...currentInvoiceRef.current,
            id: localId,
          };
          setCurrentInvoice((prev) => ({ ...prev, id: localId }));
          setAutoSaveState('local');
          outcome = 'local';

          if (explicitToast) {
            const msg =
              err instanceof Error
                ? err.message
                : 'Enregistrement local effectué.';
            showToast(msg, 'error');
          }
        } finally {
          invoiceSaveInFlightRef.current = false;
          invoiceSavePromiseRef.current = null;
          if (explicitToast) setIsSaving(false);

          if (invoicePendingResaveRef.current) {
            invoicePendingResaveRef.current = false;
            void persistInvoiceNow(false, keepalive);
          }
        }
        return outcome;
      })();

      invoiceSavePromiseRef.current = runPromise;
      return runPromise;
    },
    [user, getFreshToken, showToast]
  );

  const markInvoiceDirty = useCallback(() => {
    invoiceDirtyRef.current = true;
    setAutoSaveState('pending');
  }, []);

  const persistCompanyNow = useCallback(
    async (explicitToast = false, keepalive = false): Promise<boolean> => {
      if (companyTimerRef.current) {
        clearTimeout(companyTimerRef.current);
        companyTimerRef.current = null;
      }

      const snapshot = companyRef.current;
      saveLocalCompanySettings(snapshot);

      if (companySaveInFlightRef.current && companySavePromiseRef.current) {
        if (!explicitToast) {
          companyPendingResaveRef.current = true;
          return companySavePromiseRef.current;
        }
        await companySavePromiseRef.current;
      }

      companySaveInFlightRef.current = true;
      setAutoSaveState('saving');
      if (explicitToast) setIsSaving(true);

      const runPromise = (async (): Promise<boolean> => {
        let didSave = false;
        try {
          const token = user ? await getFreshToken() : null;
          const saved = await saveCompanySettingsApi(
            companyRef.current,
            token,
            keepalive
          );
          const merged = normalizeCompanySettings(saved);
          saveLocalCompanySettings(merged);

          if (!companyPendingResaveRef.current) {
            companyDirtyRef.current = false;
            companyRef.current = merged;
            setCompany(merged);
          }
          syncFailureCountRef.current = 0;
          schemaMissingRef.current = false;
          setSchemaMissing(false);
          setAutoSaveState('saved');
          didSave = true;
          if (explicitToast) {
            showToast('Informations entreprise enregistrées.');
          }
        } catch (err) {
          if (err instanceof ApiHttpError && err.code === 'SCHEMA_MISSING') {
            schemaMissingRef.current = true;
            setSchemaMissing(true);
          }
          setAutoSaveState('local');
          if (explicitToast) {
            const msg =
              err instanceof Error
                ? err.message
                : 'Impossible de sauvegarder les paramètres entreprise.';
            showToast(msg, 'error');
          }
        } finally {
          companySaveInFlightRef.current = false;
          companySavePromiseRef.current = null;
          if (explicitToast) setIsSaving(false);

          if (companyPendingResaveRef.current) {
            companyPendingResaveRef.current = false;
            void persistCompanyNow(false, keepalive);
          }
        }
        return didSave;
      })();

      companySavePromiseRef.current = runPromise;
      return runPromise;
    },
    [user, getFreshToken, showToast]
  );

  const scheduleCompanyAutoSave = useCallback(() => {
    companyDirtyRef.current = true;
    setAutoSaveState('pending');
    if (companyTimerRef.current) {
      clearTimeout(companyTimerRef.current);
    }
    companyTimerRef.current = setTimeout(() => {
      companyTimerRef.current = null;
      void persistCompanyNow(false);
    }, AUTO_SAVE_DELAY_MS);
  }, [persistCompanyNow]);

  const loadSharedData = useCallback(
    async (isInitialLoad = false) => {
      if (
        !isInitialLoad &&
        (schemaMissingRef.current ||
          invoiceDirtyRef.current ||
          invoiceSaveInFlightRef.current ||
          companyDirtyRef.current ||
          companySaveInFlightRef.current)
      ) {
        return;
      }

      if (isInitialLoad) setIsSyncing(true);
      try {
        const token = user ? await getFreshToken() : null;
        const [rawRemoteCompany, rawRemoteInvoices] = await Promise.all([
          fetchCompanySettingsApi(token),
          fetchInvoicesApi(token),
        ]);

        schemaMissingRef.current = false;
        setSchemaMissing(false);

        let remoteCompany = rawRemoteCompany;
        let remoteInvoices = deduplicateInvoicesByNumber(
          normalizeInvoiceList(rawRemoteInvoices)
        );

        // Initialiser la base si les paramètres entreprise locaux ont été personnalisés
        if (!remoteCompany && isInitialLoad && !companyDirtyRef.current) {
          const localCompany = companyRef.current;
          const isCustomized =
            JSON.stringify(localCompany) !==
            JSON.stringify(DEFAULT_COMPANY_SETTINGS);
          if (isCustomized) {
            try {
              remoteCompany = await saveCompanySettingsApi(localCompany, token);
            } catch {
              // Nouvelle tentative au prochain enregistrement
            }
          }
        }

        // Synchroniser les factures créées hors ligne vers Supabase
        if (isInitialLoad) {
          const offlineInvoices = (
            Array.isArray(invoicesRef.current) ? invoicesRef.current : []
          ).filter(
            (inv) => typeof inv.id === 'string' && inv.id.startsWith('local_')
          );
          if (offlineInvoices.length > 0) {
            let uploadedAny = false;
            for (const localInv of offlineInvoices) {
              const localNumKey = normalizeInvoiceNumber(localInv.number);
              const alreadyOnServer = remoteInvoices.some(
                (r) =>
                  normalizeInvoiceNumber(r.number) === localNumKey ||
                  (r.number === localInv.number &&
                    r.date === localInv.date &&
                    r.clientName === localInv.clientName)
              );
              if (!alreadyOnServer) {
                try {
                  await createInvoiceApi(localInv, token);
                  uploadedAny = true;
                } catch {
                  // Conserver en local si cet envoi échoue
                }
              }
            }
            if (uploadedAny) {
              remoteInvoices = deduplicateInvoicesByNumber(
                normalizeInvoiceList(await fetchInvoicesApi(token))
              );
            }
          }
        }

        const effectiveCompany = remoteCompany
          ? normalizeCompanySettings(remoteCompany)
          : { ...DEFAULT_COMPANY_SETTINGS };

        if (!companyDirtyRef.current) {
          if (
            JSON.stringify(companyRef.current) !==
            JSON.stringify(effectiveCompany)
          ) {
            companyRef.current = effectiveCompany;
            setCompany(effectiveCompany);
          }
          saveLocalCompanySettings(effectiveCompany);
        }

        if (
          JSON.stringify(invoicesRef.current) !== JSON.stringify(remoteInvoices)
        ) {
          invoicesRef.current = remoteInvoices;
          setInvoices(remoteInvoices);
        }
        saveLocalInvoices(remoteInvoices);

        const nextCurrent = resolveSyncedCurrentInvoice({
          prev: currentInvoiceRef.current,
          remoteInvoices,
          effectiveCompany,
          isInitialLoad,
          invoiceDirty: invoiceDirtyRef.current,
          userStartedNewDraft: userStartedNewDraftRef.current,
          pinnedInvoiceId: pinnedInvoiceIdRef.current,
        });

        if (
          pinnedInvoiceIdRef.current &&
          !remoteInvoices.some((inv) => inv.id === pinnedInvoiceIdRef.current)
        ) {
          pinnedInvoiceIdRef.current = null;
        }

        if (
          JSON.stringify(currentInvoiceRef.current) !==
          JSON.stringify(nextCurrent)
        ) {
          currentInvoiceRef.current = nextCurrent;
          setCurrentInvoice(nextCurrent);
        }

        syncFailureCountRef.current = 0;
        setAutoSaveState((prev) => (prev === 'local' ? 'saved' : prev));
      } catch (err) {
        if (err instanceof ApiHttpError && err.code === 'SCHEMA_MISSING') {
          schemaMissingRef.current = true;
          setSchemaMissing(true);
        }
        syncFailureCountRef.current += 1;
        if (isInitialLoad || syncFailureCountRef.current >= 2) {
          setAutoSaveState((prev) =>
            prev === 'idle' || prev === 'saved' ? 'local' : prev
          );
        }
      } finally {
        if (isInitialLoad) setIsSyncing(false);
      }
    },
    [user, getFreshToken]
  );

  // Chargement initial, sauvegarde à la fermeture et synchronisation multi-appareils
  useEffect(() => {
    void loadSharedData(true);

    const intervalId = setInterval(() => {
      void loadSharedData(false);
    }, SHARED_REFRESH_INTERVAL_MS);

    const flushPendingCompanyOnHide = () => {
      if (companyDirtyRef.current && !companySaveInFlightRef.current) {
        void persistCompanyNow(false, true);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingCompanyOnHide();
        return;
      }
      void loadSharedData(false);
    };

    const handleForegroundSync = () => {
      void loadSharedData(false);
    };

    const handleOnline = () => {
      flushPendingCompanyOnHide();
      void loadSharedData(false);
    };

    window.addEventListener('focus', handleForegroundSync);
    window.addEventListener('pageshow', handleForegroundSync);
    window.addEventListener('pagehide', flushPendingCompanyOnHide);
    window.addEventListener('beforeunload', flushPendingCompanyOnHide);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', handleForegroundSync);
      window.removeEventListener('pageshow', handleForegroundSync);
      window.removeEventListener('pagehide', flushPendingCompanyOnHide);
      window.removeEventListener('beforeunload', flushPendingCompanyOnHide);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [loadSharedData, persistCompanyNow]);

  // Nettoyage des timers au démontage
  useEffect(() => {
    return () => {
      if (companyTimerRef.current) clearTimeout(companyTimerRef.current);
    };
  }, []);

  const savedClients = useMemo(
    () => extractSavedClients(Array.isArray(invoices) ? invoices : []),
    [invoices]
  );

  const handleUpdateInvoiceField = useCallback(
    <K extends keyof InvoiceRecord>(field: K, value: InvoiceRecord[K]) => {
      setCurrentInvoice((prev) => {
        const next = { ...prev, [field]: value };
        currentInvoiceRef.current = next;
        return next;
      });
      markInvoiceDirty();
    },
    [markInvoiceDirty]
  );

  const handleAddItem = useCallback(() => {
    setCurrentInvoice((prev) => {
      const items = Array.isArray(prev.items) ? prev.items : [];
      const next = {
        ...prev,
        items: [...items, { description: '', qty: 1, price: 0 }],
      };
      currentInvoiceRef.current = next;
      return next;
    });
    markInvoiceDirty();
  }, [markInvoiceDirty]);

  const handleRemoveItem = useCallback(
    (index: number) => {
      setCurrentInvoice((prev) => {
        const items = Array.isArray(prev.items) ? prev.items : [];
        const next =
          items.length <= 1
            ? { ...prev, items: [{ description: '', qty: 1, price: 0 }] }
            : {
                ...prev,
                items: items.filter((_, idx) => idx !== index),
              };
        currentInvoiceRef.current = next;
        return next;
      });
      markInvoiceDirty();
    },
    [markInvoiceDirty]
  );

  const handleUpdateItem = useCallback(
    (
      index: number,
      field: 'description' | 'qty' | 'price',
      value: string | number
    ) => {
      setCurrentInvoice((prev) => {
        const items = Array.isArray(prev.items) ? prev.items : [];
        const next = {
          ...prev,
          items: items.map((item, idx) =>
            idx === index ? { ...item, [field]: value } : item
          ),
        };
        currentInvoiceRef.current = next;
        return next;
      });
      markInvoiceDirty();
    },
    [markInvoiceDirty]
  );

  const handleSelectSavedClient = useCallback(
    (clientKey: string) => {
      const client = savedClients.find((c) => c.key === clientKey);
      if (!client) return;
      setCurrentInvoice((prev) => {
        const next = {
          ...prev,
          clientName: client.name,
          clientPhone: client.phone,
          clientEmail: client.email,
          clientAddress: client.address,
        };
        currentInvoiceRef.current = next;
        return next;
      });
      markInvoiceDirty();
      showToast(`Coordonnées de "${client.name}" chargées.`);
    },
    [savedClients, markInvoiceDirty, showToast]
  );

  const handleNewInvoice = useCallback(() => {
    invoiceDirtyRef.current = false;
    userStartedNewDraftRef.current = true;
    pinnedInvoiceIdRef.current = null;
    setAutoSaveState('idle');
    const empty = createEmptyInvoice(invoicesRef.current, companyRef.current);
    currentInvoiceRef.current = empty;
    setCurrentInvoice(empty);
    setMobilePane('form');
  }, []);

  const handleSaveCurrentInvoice = useCallback(async () => {
    const outcome = await persistInvoiceNow(true);
    if (outcome !== 'blocked') {
      handleNewInvoice();
    }
  }, [persistInvoiceNow, handleNewInvoice]);

  const handleUpdateCompanyField = useCallback(
    <K extends keyof CompanySettings>(field: K, value: CompanySettings[K]) => {
      setCompany((prev) => {
        const next = { ...prev, [field]: value };
        companyRef.current = next;
        saveLocalCompanySettings(next);
        return next;
      });
      scheduleCompanyAutoSave();
    },
    [scheduleCompanyAutoSave]
  );

  const handleResetCompanyDefaults = useCallback(() => {
    const defaults = { ...DEFAULT_COMPANY_SETTINGS };
    companyRef.current = defaults;
    setCompany(defaults);
    saveLocalCompanySettings(defaults);
    scheduleCompanyAutoSave();
    showToast('Informations MCO GROUPE réinitialisées.');
  }, [scheduleCompanyAutoSave, showToast]);

  const handleSaveCompanyAndReturn = useCallback(async () => {
    const saved = await persistCompanyNow(true);
    if (saved) {
      setActiveTab('editor');
    }
  }, [persistCompanyNow]);

  const handleDeleteInvoice = useCallback(
    async (id: string) => {
      try {
        const token = user ? await getFreshToken() : null;
        if (/^\d+$/.test(id)) {
          await deleteInvoiceApi(id, token);
        }
        const nextList = invoicesRef.current.filter((inv) => inv.id !== id);
        invoicesRef.current = nextList;
        setInvoices(nextList);
        saveLocalInvoices(nextList);
        if (currentInvoiceRef.current.id === id) {
          invoiceDirtyRef.current = false;
          userStartedNewDraftRef.current = false;
          pinnedInvoiceIdRef.current = null;
          const fallback =
            nextList[0] ?? createEmptyInvoice(nextList, companyRef.current);
          currentInvoiceRef.current = fallback;
          setCurrentInvoice(fallback);
        }
        showToast('Facture supprimée.');
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Erreur lors de la suppression.';
        showToast(msg, 'error');
      }
    },
    [user, getFreshToken, showToast]
  );

  const handleImportInvoices = useCallback(
    async (imported: InvoiceRecord[]) => {
      if (imported.length === 0) {
        showToast('Aucune facture valide trouvée.', 'error');
        return;
      }
      try {
        const token = user ? await getFreshToken() : null;
        const created = await importInvoicesApi(imported, token);
        const nextList = deduplicateInvoicesByNumber([
          ...created,
          ...invoicesRef.current,
        ]);
        invoicesRef.current = nextList;
        setInvoices(nextList);
        saveLocalInvoices(nextList);
        showToast(`${created.length} facture(s) importée(s).`);
      } catch {
        const normalized = imported.map((inv, idx) => ({
          ...inv,
          id: `local_${Date.now()}_${idx}`,
        }));
        const nextList = deduplicateInvoicesByNumber([
          ...normalized,
          ...invoicesRef.current,
        ]);
        invoicesRef.current = nextList;
        setInvoices(nextList);
        saveLocalInvoices(nextList);
        showToast(`${normalized.length} facture(s) importée(s) localement.`);
      }
    },
    [user, getFreshToken, showToast]
  );

  const handlePrint = useCallback(() => {
    const snap = currentInvoiceRef.current;
    const needsDbSave =
      !snap.id || !/^\d+$/.test(snap.id) || invoiceDirtyRef.current;
    const savePromise = needsDbSave
      ? persistInvoiceNow(false, true)
      : Promise.resolve<'saved' | 'local' | 'blocked'>('saved');

    setActiveTab('editor');
    const prevTitle = document.title;
    const safeClient = snap.clientName.trim()
      ? ` - ${snap.clientName.trim()}`
      : '';
    document.title = `${snap.number || 'Facture'}${safeClient}`;

    const restoreTitle = () => {
      document.title = prevTitle;
    };
    const handleAfterPrint = () => {
      restoreTitle();
      window.removeEventListener('afterprint', handleAfterPrint);
      void savePromise.then((outcome) => {
        if (outcome !== 'blocked') {
          handleNewInvoice();
        }
      });
    };
    window.addEventListener('afterprint', handleAfterPrint);

    requestAnimationFrame(() => {
      window.print();
      setTimeout(restoreTitle, 1200);
    });
  }, [persistInvoiceNow, handleNewInvoice]);

  const handleExportPdf = useCallback(async () => {
    setIsExportingPdf(true);
    try {
      const snap = currentInvoiceRef.current;
      const needsDbSave =
        !snap.id || !/^\d+$/.test(snap.id) || invoiceDirtyRef.current;

      const [saveOutcome] = await Promise.all([
        needsDbSave
          ? persistInvoiceNow(false)
          : Promise.resolve<'saved' | 'local' | 'blocked' | 'skipped'>('skipped'),
        import('./utils/pdfExport').then(({ exportInvoiceAreaToPdf }) =>
          exportInvoiceAreaToPdf(printAreaRef.current, snap)
        ),
      ]);

      if (saveOutcome !== 'blocked') {
        handleNewInvoice();
        showToast(
          saveOutcome === 'saved'
            ? 'Facture enregistrée et PDF A4 (2 × A5) téléchargé · Nouvelle facture prête.'
            : 'PDF A4 paysage (2 × A5) téléchargé · Nouvelle facture prête.'
        );
      }
    } catch (err) {
      console.error('PDF export failed:', err);
      showToast(
        'Erreur lors de la création du PDF. Utilisez Imprimer → Enregistrer en PDF.',
        'error'
      );
    } finally {
      setIsExportingPdf(false);
    }
  }, [persistInvoiceNow, handleNewInvoice, showToast]);

  const handleEditInvoice = useCallback((inv: InvoiceRecord) => {
    invoiceDirtyRef.current = false;
    userStartedNewDraftRef.current = false;
    const latestId = invoicesRef.current[0]?.id ?? null;
    pinnedInvoiceIdRef.current =
      inv.id && inv.id !== latestId ? inv.id : null;
    setAutoSaveState('idle');
    const cloned = {
      ...inv,
      items:
        Array.isArray(inv.items) && inv.items.length > 0
          ? inv.items.map((item) => ({ ...item }))
          : [{ description: '', qty: 1, price: 0 }],
    };
    currentInvoiceRef.current = cloned;
    setCurrentInvoice(cloned);
    setMobilePane('form');
    setActiveTab('editor');
  }, []);

  const handleQuickPrint = useCallback(
    (inv: InvoiceRecord) => {
      pendingQuickActionRef.current = 'print';
      handleEditInvoice(inv);
      setMobilePane('preview');
    },
    [handleEditInvoice]
  );

  const handleQuickPdf = useCallback(
    (inv: InvoiceRecord) => {
      pendingQuickActionRef.current = 'pdf';
      handleEditInvoice(inv);
      setMobilePane('preview');
    },
    [handleEditInvoice]
  );

  useEffect(() => {
    if (activeTab !== 'editor' || !pendingQuickActionRef.current) return;
    const action = pendingQuickActionRef.current;
    pendingQuickActionRef.current = null;

    const rafId = requestAnimationFrame(() => {
      setTimeout(() => {
        if (action === 'print') {
          handlePrint();
        } else {
          void handleExportPdf();
        }
      }, 80);
    });
    return () => cancelAnimationFrame(rafId);
  }, [activeTab, currentInvoice, mobilePane, handlePrint, handleExportPdf]);

  const handleExportJson = useCallback(() => {
    const payload = {
      app: 'MCO GROUPE Facturation A4',
      exportedAt: new Date().toISOString(),
      companySettings: company,
      invoices,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MCO_GROUPE_Base_Factures_${getTodayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Sauvegarde JSON téléchargée.');
  }, [company, invoices, showToast]);

  const handleSignIn = async () => {
    try {
      await signInWithGoogle();
      showToast('Connecté avec Google.');
    } catch {
      showToast('Connexion Google annulée ou bloquée.', 'error');
    }
  };

  const handleSignOut = async () => {
    await signOutUser();
    showToast('Déconnecté.');
  };

  const autoSaveText =
    autoSaveState === 'saving'
      ? 'Enregistrement...'
      : autoSaveState === 'pending'
        ? 'Modifications non enregistrées'
        : autoSaveState === 'saved'
          ? 'Enregistré dans la base'
          : autoSaveState === 'local'
            ? 'Sauvegarde locale'
            : isSyncing
              ? 'Synchronisation...'
              : 'Base partagée · Enregistrement via Imprimer / PDF';

  const autoSaveMobileText =
    autoSaveState === 'saving'
      ? 'Enregistrement...'
      : autoSaveState === 'pending'
        ? 'Non enregistré'
        : autoSaveState === 'saved'
          ? 'Enregistré'
          : autoSaveState === 'local'
            ? 'Mode local'
            : isSyncing
              ? 'Synchronisation...'
              : 'Base partagée';

  return (
    <div className="min-h-screen flex flex-col bg-zinc-100 text-zinc-900">
      {/* En-tête principal */}
      <header className="no-print sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-zinc-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4 sm:gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('editor')}
            className="text-base sm:text-lg font-bold tracking-tight text-zinc-950 whitespace-nowrap truncate min-w-0"
          >
            {company.name || 'MCO GROUPE'}
          </button>

          <nav
            aria-label="Navigation principale"
            className="hidden md:flex items-center gap-6 text-sm font-medium"
          >
            <button
              type="button"
              onClick={() => setActiveTab('editor')}
              className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'editor'
                  ? 'border-zinc-900 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              Éditeur
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('database')}
              className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'database'
                  ? 'border-zinc-900 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              Base ({invoices.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('company')}
              className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'company'
                  ? 'border-zinc-900 text-zinc-950'
                  : 'border-transparent text-zinc-500 hover:text-zinc-900'
              }`}
            >
              Entreprise
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            {activeTab === 'company' ? (
              <button
                type="button"
                disabled={isSaving}
                onClick={handleSaveCompanyAndReturn}
                className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[40px] rounded-lg text-xs sm:text-sm font-medium bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                <Check className="w-4 h-4" />
                <span>{isSaving ? 'Sauvegarde...' : 'Enregistrer'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isSaving}
                onClick={handleSaveCurrentInvoice}
                className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[40px] rounded-lg text-xs sm:text-sm font-medium bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                <Check className="w-4 h-4" />
                <span>
                  {isSaving
                    ? 'Sauvegarde...'
                    : currentInvoice.id
                      ? 'Mettre à jour'
                      : 'Enregistrer'}
                </span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Barre d'état partagé & compte optionnel */}
      <div className="no-print max-w-7xl w-full mx-auto px-4 sm:px-6 pt-3">
        <div className="bg-white border border-zinc-200 rounded-xl px-3.5 py-2 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-zinc-600 min-w-0">
            <span className="font-medium text-zinc-800 sm:hidden truncate">
              {autoSaveMobileText}
            </span>
            <span className="font-medium text-zinc-800 hidden sm:inline truncate">
              {autoSaveText}
            </span>
            {user && (
              <>
                <span aria-hidden="true" className="hidden sm:inline">
                  ·
                </span>
                <span className="truncate hidden sm:inline">
                  {user.displayName || user.email}
                </span>
              </>
            )}
          </div>

          {!authLoading &&
            (user ? (
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 text-zinc-600 hover:text-zinc-900 font-medium py-1.5 px-2.5 rounded-lg hover:bg-zinc-100 transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Déconnexion</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-zinc-100 hover:bg-zinc-200 text-zinc-900 font-medium transition-colors whitespace-nowrap shrink-0"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Connexion Google</span>
              </button>
            ))}
        </div>
      </div>

      {/* Contenu principal */}
      <main className="print-reset flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-4 pb-24 md:pb-8">
        {schemaMissing && (
          <div className="no-print mb-4 bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs sm:text-sm text-amber-950 space-y-1">
                <p className="font-semibold">
                  Finalisation Supabase : créez les 4 tables dans votre projet Supabase
                </p>
                <p className="text-amber-800">
                  1. Copiez le script SQL · 2. Collez-le et exécutez-le dans Supabase (SQL Editor) · 3. Cliquez sur Vérifier la connexion.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    let copied = false;
                    try {
                      if (navigator.clipboard?.writeText) {
                        await navigator.clipboard.writeText(supabaseSchemaSql);
                        copied = true;
                      }
                    } catch {
                      copied = false;
                    }
                    if (!copied) {
                      try {
                        const ta = document.createElement('textarea');
                        ta.value = supabaseSchemaSql;
                        ta.setAttribute('readonly', '');
                        ta.style.position = 'fixed';
                        ta.style.opacity = '0';
                        document.body.appendChild(ta);
                        ta.select();
                        copied = document.execCommand('copy');
                        document.body.removeChild(ta);
                      } catch {
                        copied = false;
                      }
                    }
                    if (copied) {
                      showToast('Script SQL copié dans le presse-papiers.');
                    } else {
                      setShowSchemaSql(true);
                      showToast(
                        'Sélectionnez et copiez le script SQL affiché ci-dessous.',
                        'error'
                      );
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white text-xs font-medium transition-colors whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copier le script SQL</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowSchemaSql((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] rounded-lg bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 text-xs font-medium transition-colors whitespace-nowrap"
                >
                  <span>{showSchemaSql ? 'Masquer le SQL' : 'Afficher le SQL'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void loadSharedData(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] rounded-lg bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 text-xs font-medium transition-colors whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Vérifier la connexion</span>
                </button>
              </div>
            </div>
            {showSchemaSql && (
              <textarea
                readOnly
                aria-label="Script SQL Supabase"
                value={supabaseSchemaSql}
                onFocus={(e) => e.currentTarget.select()}
                rows={8}
                className="w-full p-3 rounded-lg border border-amber-300 bg-white font-mono text-[11px] leading-relaxed text-zinc-900 focus:outline-none focus:border-zinc-900"
              />
            )}
          </div>
        )}

        {activeTab === 'editor' && (
          <InvoiceEditor
            invoice={currentInvoice}
            company={company}
            savedClients={savedClients}
            isExportingPdf={isExportingPdf}
            mobilePane={mobilePane}
            onChangeMobilePane={setMobilePane}
            printAreaRef={printAreaRef}
            onUpdateField={handleUpdateInvoiceField}
            onAddItem={handleAddItem}
            onRemoveItem={handleRemoveItem}
            onUpdateItem={handleUpdateItem}
            onSelectSavedClient={handleSelectSavedClient}
            onNewInvoice={handleNewInvoice}
            onOpenCompanySettings={() => setActiveTab('company')}
            onPrint={handlePrint}
            onExportPdf={handleExportPdf}
          />
        )}

        {activeTab === 'database' && (
          <Suspense
            fallback={
              <div className="bg-white rounded-xl border border-zinc-200 p-8 text-center text-sm text-zinc-500">
                Chargement de la base de données...
              </div>
            }
          >
            <DatabaseView
              invoices={invoices}
              onEditInvoice={handleEditInvoice}
              onQuickPrint={handleQuickPrint}
              onQuickPdf={handleQuickPdf}
              onDeleteInvoice={handleDeleteInvoice}
              onImportInvoices={handleImportInvoices}
              onGoToEditor={() => setActiveTab('editor')}
              onExportJson={handleExportJson}
              onToast={showToast}
            />
          </Suspense>
        )}

        {activeTab === 'company' && (
          <Suspense
            fallback={
              <div className="bg-white rounded-xl border border-zinc-200 p-8 text-center text-sm text-zinc-500">
                Chargement des paramètres...
              </div>
            }
          >
            <CompanySettingsView
              company={company}
              isSaving={isSaving}
              onUpdateField={handleUpdateCompanyField}
              onResetDefaults={handleResetCompanyDefaults}
              onSaveAndReturn={handleSaveCompanyAndReturn}
              onToast={showToast}
            />
          </Suspense>
        )}
      </main>

      {/* Navigation mobile fixe en bas */}
      <nav
        aria-label="Navigation mobile"
        className="no-print md:hidden fixed bottom-0 left-0 right-0 z-40 min-h-[56px] pb-[env(safe-area-inset-bottom)] bg-white/95 backdrop-blur border-t border-zinc-200 grid grid-cols-3"
      >
        <button
          type="button"
          onClick={() => setActiveTab('editor')}
          className={`flex flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium ${
            activeTab === 'editor'
              ? 'text-zinc-950 font-semibold'
              : 'text-zinc-500'
          }`}
        >
          <FileEdit className="w-5 h-5" />
          <span>Éditeur</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('database')}
          className={`flex flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium ${
            activeTab === 'database'
              ? 'text-zinc-950 font-semibold'
              : 'text-zinc-500'
          }`}
        >
          <Database className="w-5 h-5" />
          <span>Base ({invoices.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('company')}
          className={`flex flex-col items-center justify-center gap-0.5 py-1.5 text-[11px] font-medium ${
            activeTab === 'company'
              ? 'text-zinc-950 font-semibold'
              : 'text-zinc-500'
          }`}
        >
          <Building2 className="w-5 h-5" />
          <span>Entreprise</span>
        </button>
      </nav>

      {/* Notifications Toast */}
      <div className="no-print fixed bottom-[72px] left-4 right-4 sm:left-auto sm:right-4 sm:bottom-5 z-50 flex flex-col items-end gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`px-4 py-2.5 rounded-xl shadow-lg text-xs sm:text-sm font-medium max-w-full ${
              t.type === 'error'
                ? 'bg-red-600 text-white'
                : 'bg-zinc-900 text-white'
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BillingAppShell />
    </AuthProvider>
  );
}
