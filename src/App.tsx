import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  getStoredContacts, 
  saveStoredContacts, 
  getStoredReminders, 
  saveStoredReminders, 
  getStoredNotes, 
  saveStoredNotes, 
  getStoredAttachments, 
  saveStoredAttachments,
  getStoredAppointments,
  saveStoredAppointments,
  getStoredInsuranceFiles,
  saveStoredInsuranceFiles,
  clearAllAgendaData,
  clearAppointmentsOnly,
  clearRemindersOnly,
  fetchFromCloudDatabase,
  syncToCloudDatabase
} from './utils/storage';
import { getAllInsuranceFilesFromIDB } from './utils/idbStorage';
import { 
  subscribeToFirestoreAgenda, 
  fetchFromFirestore, 
  forceSyncToCloud,
  syncToFirestore,
  SESSION_DEVICE_ID,
  subscribeToFirestoreInsuranceFiles,
  saveInsuranceFileToCloud,
  deleteInsuranceFileFromCloud,
  saveAttachmentToCloud,
  deleteAttachmentFromCloud
} from './services/firebaseFirestore';
import { Contact, CallReminder, ContactNote, ContactAttachment, Appointment, InsuranceFolderFile, ViewMode, FilterType, MainTab } from './types';
import { OBRAS_SOCIALES_LIST } from './constants/insurances';
import { Header } from './components/Header';
import { ContactCard } from './components/ContactCard';
import { ContactFormModal } from './components/ContactFormModal';
import { ContactDetailModal } from './components/ContactDetailModal';
import { ReminderListModal } from './components/ReminderListModal';
import { DeleteConfirmModal } from './components/DeleteConfirmModal';
import { CalendarView } from './components/CalendarView';
import { ScheduleAppointmentModal } from './components/ScheduleAppointmentModal';
import { QuickNoteModal } from './components/QuickNoteModal';
import { exportNextDayAppointmentsPlainFile, exportContactsPlainFile } from './utils/exportHelpers';
import { parseImportFileContent } from './utils/fileImporter';
import { sanitizeAppointmentWrite } from './utils/finance';
import { ShareContactModal } from './components/ShareContactModal';
import { InsuranceFolderModal } from './components/InsuranceFolderModal';
import { FinanceSummaryModal } from './components/FinanceSummaryModal';
import { ResetAgendaModal } from './components/ResetAgendaModal';
import { PatientConfirmationView } from './components/PatientConfirmationView';
import { AuthModal } from './components/AuthModal';
import { ResetPasswordView } from './components/ResetPasswordView';
import { AssistantChat } from './components/AssistantChat';
import { Toast, ToastVariant } from './components/Toast';
import { PatientSearchSelect } from './components/PatientSearchSelect';
import { GoogleActionModal, GoogleActionType } from './components/GoogleActionModal';
import { initAuth, googleSignIn, logoutGoogle, getAccessToken } from './services/googleAuth';
import { createGoogleCalendarEvent, sendGmailAppointmentConfirmation } from './services/googleWorkspace';
import { formatDateDDMMYYYY, formatDateWithDayName, getTodayISO } from './utils/time';
import { asistente } from './asistente';
import { normalizeDentist } from './utils/dentist';
import { filterContacts } from './utils/contactFilters';
import {
  mergeByIdPreservingOrder,
  pickIfUnchanged,
  isSameContactRecord,
  isSameAppointmentRecord,
  isSameReminderRecord,
} from './utils/listMerge';
import { User } from 'firebase/auth';
import { supabase, isSupabaseConfigured } from './supabaseClient';
import { BackendSessionError, createBackendSession } from './utils/authSession';
import { 
  fetchFromSupabase, 
  syncToSupabase, 
  subscribeToSupabaseRealtime, 
  deleteAppointmentFromSupabase,
  deleteReminderFromSupabase,
  clearRemindersFromSupabase,
  upsertContact,
  deleteContactRemote,
  fetchContactsFresh,
  upsertAppointment,
  deleteAppointmentRemote,
  fetchAppointmentsFresh,
} from './utils/backendSync';
import { 
  Users, 
  UserPlus, 
  SearchX, 
  Star, 
  ShieldCheck, 
  Bell, 
  Sparkles, 
  BookOpen, 
  Info, 
  Calendar as CalendarIcon, 
  FileText,
  Folder,
  Calculator,
  Plus
} from 'lucide-react';

export default function App() {
  // State
  const [activeTab, setActiveTab] = useState<MainTab>('calendar');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [reminders, setReminders] = useState<CallReminder[]>([]);
  const [notes, setNotes] = useState<ContactNote[]>([]);
  const [attachments, setAttachments] = useState<ContactAttachment[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const completedLocksRef = useRef(new Map<string, { value: boolean; until: number }>());

  const lockAppointmentCompleted = (id: string, value: boolean) => {
    completedLocksRef.current.set(id, { value, until: Date.now() + 60_000 });
  };

  const resolveCompleted = (id: string, incoming: boolean | undefined | null, current?: boolean) => {
    const lock = completedLocksRef.current.get(id);
    if (lock) {
      if (Date.now() < lock.until) return lock.value;
      completedLocksRef.current.delete(id);
    }
    if (incoming === undefined || incoming === null) return Boolean(current);
    if (Boolean(current) && !incoming) return true;
    return Boolean(incoming);
  };
  const [insuranceFiles, setInsuranceFiles] = useState<InsuranceFolderFile[]>([]);

  // Google Workspace state
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [googleToken, setGoogleToken] = useState<string | null>(null);
  const [isConnectingGoogle, setIsConnectingGoogle] = useState(false);
  const [isExecutingGoogleAction, setIsExecutingGoogleAction] = useState(false);
  const [googleActionModalState, setGoogleActionModalState] = useState<{
    isOpen: boolean;
    actionType: GoogleActionType;
    appointmentData: {
      patientName: string;
      patientEmail?: string;
      dateFormatted: string;
      time: string;
      durationMinutes: number;
      dentist: string;
      motive?: string;
    };
    rawAppointment?: any;
    contact?: Contact;
  }>({
    isOpen: false,
    actionType: 'sync_calendar',
    appointmentData: {
      patientName: '',
      dateFormatted: '',
      time: '',
      durationMinutes: 30,
      dentist: '',
    },
  });

  // UI state
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedFilter, setSelectedFilter] = useState<FilterType>('all');
  const [selectedInsurance, setSelectedInsurance] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');

  // Modals state
  const [isAssistantOpen, setIsAssistantOpen] = useState(false);
  const [isQuickNoteModalOpen, setIsQuickNoteModalOpen] = useState(false);
  const [isFormModalOpen, setIsFormModalOpen] = useState(false);
  const [isInsuranceFolderOpen, setIsInsuranceFolderOpen] = useState(false);
  const [isFinanceModalOpen, setIsFinanceModalOpen] = useState(false);
  const [editingContact, setEditingContact] = useState<Contact | null>(null);

  const [selectedDetailContact, setSelectedDetailContact] = useState<Contact | null>(null);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);

  const [isRemindersModalOpen, setIsRemindersModalOpen] = useState(false);

  const [deletingContact, setDeletingContact] = useState<Contact | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);

  const [sharingContact, setSharingContact] = useState<Contact | null>(null);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isResetModalOpen, setIsResetModalOpen] = useState(false);

  // Appointment Modal State
  const [isScheduleModalOpen, setIsScheduleModalOpen] = useState(false);
  const [scheduleModalInitialContactId, setScheduleModalInitialContactId] = useState('');
  const [scheduleModalInitialDate, setScheduleModalInitialDate] = useState('');
  const [scheduleModalInitialTime, setScheduleModalInitialTime] = useState('');
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);
  const [isScheduleContactLocked, setIsScheduleContactLocked] = useState(false);
  const [targetCalendarDate, setTargetCalendarDate] = useState<string | null>(null);

  // Helper to merge incoming appointments without accidentally overwriting recent confirmed/cancelled status
  const mergeAppointmentsWithState = (incomingAppts: Appointment[], prevAppts: Appointment[]): Appointment[] => {
    const currentMap = new Map<string, Appointment>();
    prevAppts.forEach((a) => currentMap.set(a.id, a));

    return incomingAppts.map((inc) => {
      const curr = currentMap.get(inc.id);
      if (!curr) return inc;

      const completed = resolveCompleted(inc.id, inc.completed, curr.completed);

      if (curr.whatsappStatus && curr.whatsappStatus !== 'pending' && (!inc.whatsappStatus || inc.whatsappStatus === 'pending')) {
        return {
          ...inc,
          completed,
          dentist: inc.dentist || curr.dentist,
          whatsappStatus: curr.whatsappStatus,
          whatsappLastReply: curr.whatsappLastReply || inc.whatsappLastReply,
        };
      }
      return { ...inc, completed, dentist: inc.dentist || curr.dentist };
    });
  };

  // Combina listas por id sin perder registros locales que el servidor aún no
  // tiene, y SIN reordenar las tarjetas que ya están en pantalla.
  function mergeById<T extends { id: string }>(fresh: T[], prev: T[]): T[] {
    return mergeByIdPreservingOrder(fresh, prev);
  }

  // Quita de la copia local los registros que el servidor informa como
  // borrados (otro equipo los eliminó mientras este estaba desconectado).
  function dropDeleted<T extends { id: string }>(list: T[], deletedIds?: string[]): T[] {
    if (!deletedIds || deletedIds.length === 0) return list;
    const gone = new Set(deletedIds);
    const kept = list.filter((x) => !gone.has(x.id));
    return kept.length === list.length ? list : kept;
  }

  function applyContactsFromSync(fresh: Contact[], deletedIds?: string[]) {
    if ((!fresh || fresh.length === 0) && (!deletedIds || deletedIds.length === 0)) return;
    setContacts((prev) => {
      const merged = pickIfUnchanged(prev, dropDeleted(mergeById(dropDeleted(fresh || [], deletedIds), prev), deletedIds), isSameContactRecord);
      if (merged !== prev) {
        try { saveStoredContacts(merged); } catch {}
      }
      return merged;
    });
  }

  function applyAppointmentsFromSync(fresh: Appointment[], deletedIds?: string[]) {
    if ((!fresh || fresh.length === 0) && (!deletedIds || deletedIds.length === 0)) return;
    setAppointments((prev) => {
      const mergedIncoming = mergeAppointmentsWithState(dropDeleted(fresh || [], deletedIds), prev);
      const fullMerged = pickIfUnchanged(prev, dropDeleted(mergeById(mergedIncoming, prev), deletedIds), isSameAppointmentRecord);
      if (fullMerged !== prev) {
        try { saveStoredAppointments(fullMerged); } catch {}
      }
      return fullMerged;
    });
  }

  function applyAuxiliaryAgenda(sbData: { reminders?: CallReminder[]; notes?: ContactNote[]; insuranceFiles?: InsuranceFolderFile[] } | null) {
    if (!sbData) return;
    if (sbData.reminders !== undefined) {
      setReminders((prev) => {
        const merged = pickIfUnchanged(prev, mergeById(sbData.reminders || [], prev), isSameReminderRecord);
        if (merged !== prev) {
          try { localStorage.setItem('mi_agenda_reminders_v6', JSON.stringify(merged)); } catch {}
        }
        return merged;
      });
    }
    if (sbData.notes && sbData.notes.length > 0) {
      setNotes((prev) => {
        const merged = pickIfUnchanged(
          prev,
          mergeById(sbData.notes || [], prev),
          (a, b) => a.text === b.text && a.color === b.color && a.contactId === b.contactId
        );
        if (merged !== prev) {
          try { localStorage.setItem('mi_agenda_notes_v6', JSON.stringify(merged)); } catch {}
        }
        return merged;
      });
    }
    if (sbData.insuranceFiles && sbData.insuranceFiles.length > 0) {
      setInsuranceFiles(sbData.insuranceFiles);
      saveStoredInsuranceFiles(sbData.insuranceFiles);
    }
  }

  // Toast state
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastVariant, setToastVariant] = useState<ToastVariant>('success');
  const [isSyncingCloud, setIsSyncingCloud] = useState<boolean>(false);

  // Authentication gate for dental team
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [isDemo, setIsDemo] = useState<boolean>(false);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(false);

  React.useEffect(() => {
    let active = true;
    const checkSession = async () => {
      try {
        if (isSupabaseConfigured) {
          const { data: { session } } = await supabase.auth.getSession();
          if (session?.access_token) {
            try {
              await createBackendSession(session.access_token);
            } catch (error) {
              console.error('No se pudo validar la sesión de la agenda:', error);
              if (error instanceof BackendSessionError && (error.status === 401 || error.status === 403)) {
                await supabase.auth.signOut();
              }
            }
          }
        }

        const response = await fetch('/api/auth/me', { credentials: 'include' });
        const data = await response.json();
        if (!active) return;
        if (data?.authenticated) {
          setIsAuthenticated(true);
          setIsDemo(Boolean(data?.demo));
        } else {
          setIsAuthenticated(false);
        }
      } catch (error) {
        console.error('No se pudo comprobar la sesión:', error);
        if (active) setIsAuthenticated(false);
      } finally {
        if (active) setAuthChecked(true);
      }
    };

    void checkSession();
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true);
      }
      if (event === 'TOKEN_REFRESHED' && session?.access_token) {
        const accessToken = session.access_token;
        window.setTimeout(() => {
          void createBackendSession(accessToken).catch((error) => {
            console.error('No se pudo renovar la sesión de la agenda:', error);
            if (error instanceof BackendSessionError && (error.status === 401 || error.status === 403)) {
              void supabase.auth.signOut();
            }
          });
        }, 0);
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  // Check if this is a patient accessing a 1-click confirmation / cancellation link
  const urlParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const patientConfirmId = urlParams?.get('confirm_id') || urlParams?.get('turno');
  const patientAction = (urlParams?.get('action') as 'confirm' | 'cancel') || (urlParams?.has('cancelar') ? 'cancel' : 'confirm');

  // Trae siempre la versión fresca de Postgres (fuente de verdad) para
  // contactos y turnos, y la combina por id con lo que ya está en memoria,
  // sin borrar nada que el dispositivo tenga y el servidor todavía no.
  const syncFreshContactsAndAppointments = () => {
    fetchContactsFresh().then((fresh) => {
      if (fresh) applyContactsFromSync(fresh.records, fresh.deletedIds);
    });

    fetchAppointmentsFresh().then((fresh) => {
      if (fresh) applyAppointmentsFromSync(fresh.records, fresh.deletedIds);
    });
  };

  // Manual & automatic bi-directional sync function
  const handleManualSync = async () => {
    setIsSyncingCloud(true);
    try {
      // 1. Push current state to backend/Postgres
      await syncToSupabase({
        reminders,
        notes,
        insuranceFiles,
      });

      // 2. Traer versión fresca de contactos y turnos (por registro, sin pisar)
      syncFreshContactsAndAppointments();

      const sbData = await fetchFromSupabase();
      applyAuxiliaryAgenda(sbData);

      showToast('☁️ ¡Agenda y turnos sincronizados con la nube (PC y Celular)!');
    } catch (e) {
      showToast('Aviso de sincronización. Los datos permanecen guardados en este dispositivo.');
    } finally {
      setIsSyncingCloud(false);
    }
  };

  // Recarga al volver a la pestaña: solo con sesión iniciada (antes disparaba
  // pedidos que respondían 401 en el primer acceso).
  const isAuthenticatedRef = React.useRef(false);
  isAuthenticatedRef.current = isAuthenticated;

  useEffect(() => {
    const handleActiveSync = () => {
      if (!isAuthenticatedRef.current) return;
      // Contactos y turnos: siempre frescos de Postgres, combinados por id
      syncFreshContactsAndAppointments();

      // Recordatorios, notas y archivos de obra social: sistema anterior
      fetchFromSupabase().then((sbData) => {
        applyAuxiliaryAgenda(sbData);
      }).catch(() => {});
    };

    window.addEventListener('focus', handleActiveSync);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleActiveSync();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.removeEventListener('focus', handleActiveSync);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  // 1) Copia local: se muestra enseguida, no necesita sesión.
  useEffect(() => {
    const localContacts = getStoredContacts();
    const localReminders = getStoredReminders();
    const localNotes = getStoredNotes();
    const localAttachments = getStoredAttachments();
    const localAppointments = getStoredAppointments().map((a) => sanitizeAppointmentWrite(a));
    const localInsuranceFiles = getStoredInsuranceFiles();

    setContacts(localContacts);
    setReminders(localReminders);
    setNotes(localNotes);
    setAttachments(localAttachments);
    setAppointments(localAppointments);
    if (localAppointments.length > 0) {
      try { saveStoredAppointments(localAppointments); } catch {}
    }
    setInsuranceFiles(localInsuranceFiles);

    // Sync large files from IndexedDB if available
    getAllInsuranceFilesFromIDB().then((idbFiles) => {
      if (idbFiles && idbFiles.length > 0) {
        setInsuranceFiles(idbFiles);
      }
    }).catch(() => {});
  }, []);

  // Golondrina: solo con la sesión iniciada (nunca en el link público del paciente).
  useEffect(() => {
    if (!isAuthenticated) return;
    asistente.montar();
    return () => asistente.destruir();
  }, [isAuthenticated]);
  useEffect(() => {
    asistente.conectar({
      verAgenda: () => setActiveTab('calendar'),
      verPacientes: () => { setSearchTerm(''); setActiveTab('contacts'); },
      turnosDeHoy: () => { setActiveTab('calendar'); setTargetCalendarDate(getTodayISO()); },
      nuevoTurno: () => { setEditingAppointment(null); setScheduleModalInitialContactId(''); setScheduleModalInitialDate(''); setScheduleModalInitialTime(''); setIsScheduleContactLocked(false); setIsScheduleModalOpen(true); },
      nuevoPaciente: () => { setEditingContact(null); setIsFormModalOpen(true); },
      buscarPaciente: (texto) => { setActiveTab('contacts'); setSelectedFilter('all'); setSearchTerm(texto); },
      verRecordatorios: () => setIsRemindersModalOpen(true),
      verFinanzas: () => setIsFinanceModalOpen(true),
      verObrasSociales: () => setIsInsuranceFolderOpen(true),
      notaRapida: () => setIsQuickNoteModalOpen(true),
    });
  });
  useEffect(() => {
    if (isAuthenticated) asistente.contexto(activeTab === 'calendar' ? 'agenda' : 'pacientes');
  }, [activeTab, isAuthenticated]);

  // 2) Servidor: recién cuando /api/auth/me confirmó la sesión. Antes se
  // pedían datos antes de tener la cookie y respondían 401.
  useEffect(() => {
    if (!isAuthenticated) return;
    const localContacts = getStoredContacts();
    const localReminders = getStoredReminders();
    const localNotes = getStoredNotes();
    const localAppointments = getStoredAppointments();
    const localInsuranceFiles = getStoredInsuranceFiles();

    // Contactos y turnos: versión fresca de Postgres combinada por id con lo
    // local. Si el servidor está vacío (y la lectura funcionó), se siembra con
    // lo local; una lectura fallida ya no se confunde con "vacío".
    fetchContactsFresh().then(async (fresh) => {
      if (!fresh) return;
      applyContactsFromSync(fresh.records, fresh.deletedIds);
      if (fresh.records.length === 0 && localContacts.length > 0) {
        for (const c of localContacts) await upsertContact(c);
      }
      const appts = await fetchAppointmentsFresh();
      if (!appts) return;
      applyAppointmentsFromSync(appts.records, appts.deletedIds);
      if (appts.records.length === 0 && localAppointments.length > 0) {
        for (const a of localAppointments) {
          await upsertAppointment({ ...a, dentist: normalizeDentist(a.dentist) }, { force: true });
        }
      }
    });

    // Recordatorios, notas y archivos de obra social: sistema anterior
    // (sync como lista completa vía /api/sync/agenda)
    fetchFromSupabase().then((sbData) => {
      if (sbData) {
        applyAuxiliaryAgenda(sbData);
      } else {
        syncToSupabase({
          reminders: localReminders,
          notes: localNotes,
          insuranceFiles: localInsuranceFiles,
        });
      }
    }).catch(() => {});

    // Un solo canal SSE. No reordenar ni refrescar la lista completa en cada
    // evento: eso hacía que las tarjetas de pacientes saltaran de lugar.
    const unsubscribeSupabaseRealtime = subscribeToSupabaseRealtime((payload) => {
      if (!payload || !payload.type) return;

      if (payload.type === 'APPOINTMENT_CONFIRMED' || payload.type === 'APPOINTMENT_CANCELLED') {
        const data = payload.data || {};
        const when = `${formatDateDDMMYYYY(data.date)} a las ${data.time || ''} hs`;
        showToast(
          payload.type === 'APPOINTMENT_CONFIRMED'
            ? `🟢 ¡Turno Confirmado! ${data.patientName || 'El paciente'} confirmó su asistencia para el día ${when}.`
            : `🔴 Turno Cancelado: ${data.patientName || 'El paciente'} canceló su turno del día ${when}.`
        );
        if (payload.appointment) applyAppointmentsFromSync([payload.appointment]);
        return;
      }

      if (payload.type === 'CONTACT_UPSERT' && payload.contact) {
        applyContactsFromSync([payload.contact]);
        return;
      }
      if (payload.type === 'CONTACT_DELETE' && payload.id) {
        setContacts((prev) => {
          const updated = prev.filter((c) => c.id !== payload.id);
          try { saveStoredContacts(updated); } catch {}
          return updated;
        });
        setAppointments((prev) => {
          const updated = prev.filter((a) => a.contactId !== payload.id);
          if (updated.length !== prev.length) {
            try { saveStoredAppointments(updated); } catch {}
          }
          return updated.length !== prev.length ? updated : prev;
        });
        return;
      }
      if (payload.type === 'APPOINTMENT_UPSERT' && payload.appointment) {
        applyAppointmentsFromSync([payload.appointment]);
        return;
      }
      if (payload.type === 'APPOINTMENT_DELETE' && payload.id) {
        setAppointments((prev) => {
          const updated = prev.filter((a) => a.id !== payload.id);
          try { saveStoredAppointments(updated); } catch {}
          return updated;
        });
        return;
      }
      if ((payload.type === 'AGENDA_UPDATE' || payload.type === 'INITIAL_SYNC') && payload.data) {
        const deleted = payload.data.deletedIds || {};
        const deletedContacts = Object.keys(deleted.contacts || {});
        const deletedAppts = Object.keys(deleted.appointments || {});
        applyContactsFromSync(payload.data.contacts || [], deletedContacts);
        applyAppointmentsFromSync(payload.data.appointments || [], deletedAppts);
        applyAuxiliaryAgenda(payload.data);
      }
    });

    return () => {
      unsubscribeSupabaseRealtime();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  // Google Auth Listener
  useEffect(() => {
    const unsubscribe = initAuth(
      (user, token) => {
        setGoogleUser(user);
        setGoogleToken(token);
      },
      () => {
        setGoogleUser(null);
        setGoogleToken(null);
      }
    );
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, []);

  const handleConnectGoogle = async () => {
    setIsConnectingGoogle(true);
    try {
      const res = await googleSignIn();
      if (res) {
        setGoogleUser(res.user);
        setGoogleToken(res.accessToken);
        showToast(`Conectado a Google con éxito: ${res.user.email}`);
      }
    } catch (err: any) {
      if (err.code === 'auth/unauthorized-domain') {
        showToast('⚠️ Dominio no autorizado en Firebase. Agrega tu dominio en Firebase Console > Authentication > Authorized domains.');
      } else if (err.code !== 'auth/popup-closed-by-user') {
        showToast(`Error al conectar Google: ${err.message || 'Intente nuevamente'}`);
      }
    } finally {
      setIsConnectingGoogle(false);
    }
  };

  const handleDisconnectGoogle = async () => {
    await logoutGoogle();
    setGoogleUser(null);
    setGoogleToken(null);
    showToast('Cuenta de Google desconectada');
  };

  const handlePromptGoogleAction = (
    actionType: GoogleActionType,
    appointmentData: any,
    contact: Contact
  ) => {
    setGoogleActionModalState({
      isOpen: true,
      actionType,
      appointmentData: {
        patientName: contact.fullName,
        patientEmail: contact.email,
        dateFormatted: formatDateWithDayName(appointmentData.date),
        time: appointmentData.time,
        durationMinutes: appointmentData.durationMinutes || 30,
        dentist: appointmentData.dentist || 'Marie',
        motive: appointmentData.motive,
      },
      rawAppointment: appointmentData,
      contact,
    });
  };

  const handleExecuteGoogleAction = async () => {
    const { actionType, rawAppointment, contact } = googleActionModalState;
    if (!rawAppointment || !contact) return;

    let token = googleToken;
    if (!token) {
      token = await getAccessToken();
    }

    if (!token) {
      showToast('Por favor vuelve a iniciar sesión con Google para obtener los permisos.');
      handleConnectGoogle();
      return;
    }

    setIsExecutingGoogleAction(true);

    try {
      const date = rawAppointment.date;
      const time = rawAppointment.time;
      const durationMinutes = rawAppointment.durationMinutes || 30;
      const [h, m] = time.split(':').map(Number);
      const totalEndMin = (h || 0) * 60 + (m || 0) + durationMinutes;
      const endH = Math.floor(totalEndMin / 60) % 24;
      const endM = totalEndMin % 60;

      const startDateTime = `${date}T${time}:00`;
      const endDateTime = `${date}T${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}:00`;

      if (actionType === 'sync_calendar' || actionType === 'sync_and_email') {
        const calResult = await createGoogleCalendarEvent(token, {
          summary: `Turno: ${contact.fullName} (Dra. ${rawAppointment.dentist || 'Marie'})`,
          description: `Paciente: ${contact.fullName}\nObra Social: ${contact.isParticular ? 'Particular' : contact.insuranceName || 'Particular'}\nTeléfono: ${contact.primaryPhone || '-'}\nMotivo: ${rawAppointment.motive || 'Consulta odontológica'}`,
          startDateTime,
          endDateTime,
        });

        if (calResult.success) {
          showToast('📅 Turno agendado con éxito en tu Google Calendar');
        } else {
          showToast(`Error en Google Calendar: ${calResult.error}`);
        }
      }

      if (actionType === 'send_email' || actionType === 'sync_and_email') {
        if (contact.email) {
          const emailResult = await sendGmailAppointmentConfirmation(token, {
            to: contact.email,
            subject: `Confirmación de Turno Odontológico - ${formatDateWithDayName(date)} ${time} hs`,
            patientName: contact.fullName,
            dentistName: rawAppointment.dentist || 'Marie',
            dateStr: formatDateWithDayName(date),
            timeStr: time,
            durationMinutes,
            motive: rawAppointment.motive || 'Consulta y atención odontológica',
          });

          if (emailResult.success) {
            showToast(`✉️ Correo de confirmación enviado por Gmail a ${contact.email}`);
          } else {
            showToast(`Error al enviar Gmail: ${emailResult.error}`);
          }
        }
      }

      setGoogleActionModalState((prev) => ({ ...prev, isOpen: false }));
    } catch (err: any) {
      showToast(`Error: ${err.message || 'Error al ejecutar acción de Google'}`);
    } finally {
      setIsExecutingGoogleAction(false);
    }
  };

  // Save contacts on update (solo actualiza el estado local + localStorage;
  // el guardado remoto real lo hacen upsertContact/deleteContactRemote,
  // llamados explícitamente desde cada handler más abajo).
  const updateContacts = (newContacts: Contact[]) => {
    setContacts(newContacts);
    saveStoredContacts(newContacts);
  };

  const updateReminders = (newReminders: CallReminder[]) => {
    setReminders(newReminders);
    saveStoredReminders(newReminders);
    syncToFirestore({ reminders: newReminders }, true);
    syncToSupabase({ reminders: newReminders });
  };

  const updateNotes = (newNotes: ContactNote[]) => {
    setNotes(newNotes);
    saveStoredNotes(newNotes);
    syncToFirestore({ notes: newNotes }, true);
    syncToSupabase({ notes: newNotes });
  };

  const updateAttachments = (newAttachments: ContactAttachment[]) => {
    setAttachments(newAttachments);
    saveStoredAttachments(newAttachments);
    syncToFirestore({ attachments: newAttachments }, true);
  };

  // Save appointments on update (solo actualiza el estado local + localStorage;
  // el guardado remoto real lo hacen upsertAppointment/deleteAppointmentRemote,
  // llamados explícitamente desde cada handler más abajo).
  const updateAppointments = (newAppts: Appointment[]) => {
    setAppointments(newAppts);
    saveStoredAppointments(newAppts);
  };

  // Guarda un turno en el servidor y, si lo rechaza (superposición 409, datos
  // inválidos 400, etc.), vuelve atrás el cambio local y muestra el motivo.
  // Antes se mostraba "éxito" aunque el servidor respondiera error.
  const persistAppointment = async (
    appt: Appointment,
    previousList: Appointment[],
    successMessage: string | null,
    options: { force?: boolean } = {}
  ): Promise<boolean> => {
    const result = await upsertAppointment(appt, options);
    if (result.ok) {
      if (successMessage) showToast(successMessage);
      return true;
    }
    if (result.status === 0) {
      // Sin conexión: el cambio queda local y se reintenta al volver.
      showToast(`⚠️ ${result.error}`, 'warning');
      return false;
    }
    setAppointments(previousList);
    saveStoredAppointments(previousList);
    showToast(`❌ No se guardó el turno: ${result.error}`, 'error');
    return false;
  };

  const persistContact = async (
    contact: Contact,
    previousList: Contact[],
    successMessage: string | null
  ): Promise<boolean> => {
    const result = await upsertContact(contact);
    if (result.ok) {
      if (successMessage) showToast(successMessage);
      return true;
    }
    if (result.status === 0) {
      showToast(`⚠️ ${result.error}`, 'warning');
      return false;
    }
    setContacts(previousList);
    saveStoredContacts(previousList);
    showToast(`❌ No se guardó el paciente: ${result.error}`, 'error');
    return false;
  };

  const handleUpdateAppointmentStatus = (
    appointmentId: string,
    status: 'pending' | 'confirmed' | 'cancelled'
  ) => {
    let updatedAppt: Appointment | null = null;
    const updated = appointments.map((a) => {
      if (a.id === appointmentId) {
        updatedAppt = { ...a, whatsappStatus: status, whatsappLastReply: new Date().toISOString() };
        return updatedAppt;
      }
      return a;
    });
    const previous = appointments;
    updateAppointments(updated);
    const msg =
      status === 'confirmed'
        ? '✔ Turno marcado como Confirmado.'
        : status === 'cancelled'
        ? '❌ Turno marcado como Cancelado (horario libre).'
        : '⏳ Estado del turno actualizado a pendiente.';
    if (updatedAppt) void persistAppointment(updatedAppt, previous, msg);
  };

  const updateInsuranceFiles = (newFiles: InsuranceFolderFile[]) => {
    setInsuranceFiles(newFiles);
    saveStoredInsuranceFiles(newFiles);
    syncToSupabase({ insuranceFiles: newFiles });
  };

  const showToast = (msg: string, variant: ToastVariant = 'success') => {
    setToastVariant(variant);
    setToastMessage(msg);
  };

  // Insurance Folder File Handlers
  const handleAddInsuranceFile = (fileData: Omit<InsuranceFolderFile, 'id' | 'createdAt'>) => {
    const newFile: InsuranceFolderFile = {
      id: `insfile-${Date.now()}`,
      createdAt: new Date().toISOString(),
      ...fileData,
    };
    const updated = [newFile, ...insuranceFiles];
    updateInsuranceFiles(updated);
    saveInsuranceFileToCloud(newFile).catch((e) => console.error('Cloud save file error:', e));
    showToast(`Archivo "${newFile.title}" guardado y sincronizado`);
  };

  const handleDeleteInsuranceFile = (fileId: string) => {
    const updated = insuranceFiles.filter((f) => f.id !== fileId);
    updateInsuranceFiles(updated);
    deleteInsuranceFileFromCloud(fileId).catch((e) => console.error('Cloud delete file error:', e));
    showToast('Archivo eliminado de la carpeta de obra social');
  };

  const handleClearAllInsuranceFiles = () => {
    const toDelete = [...insuranceFiles];
    updateInsuranceFiles([]);
    toDelete.forEach((f) => {
      deleteInsuranceFileFromCloud(f.id).catch((e) => console.error('Cloud delete error:', e));
    });
    showToast('Todos los archivos han sido eliminados de la carpeta');
  };

  const handleEditAppointmentFinances = (
    appointmentId: string,
    financialData: {
      ingresos: number;
      descartables: number;
      estampillas: number;
      materiales: number;
      mecanicoDental: number;
      porcentajeHonorario: number;
      dentist: 'Yani' | 'Marie' | 'Ambas';
    }
  ) => {
    let updatedAppt: Appointment | null = null;
    const updated = appointments.map((a) => {
      if (a.id === appointmentId) {
        updatedAppt = sanitizeAppointmentWrite({ ...a, ...financialData });
        return updatedAppt;
      }
      return a;
    });
    const previous = appointments;
    updateAppointments(updated);
    if (updatedAppt) void persistAppointment(updatedAppt, previous, 'Datos financieros del turno actualizados');
  };

  // Appointment Handlers
  const handleSaveAppointment = (
    data: {
      contactId: string;
      date: string;
      time: string;
      durationMinutes: number;
      motive: string;
      dentist?: 'Yani' | 'Marie' | 'Ambas' | string;
      completed: boolean;
      ingresos?: number;
      descartables?: number;
      estampillas?: number;
      materiales?: number;
      mecanicoDental?: number;
      porcentajeHonorario?: number;
      appointmentId?: string;
    },
    appointmentId?: string,
    options: { force?: boolean } = {}
  ) => {
    const targetId = data.appointmentId || appointmentId;
    const previous = appointments;
    if (targetId) {
      const existing = appointments.find((a) => a.id === targetId);
      const { appointmentId: _ignored, ...fields } = data;
      const updatedAppt = sanitizeAppointmentWrite({
        ...existing,
        ...fields,
        id: targetId,
        dentist: fields.dentist || existing?.dentist || 'Marie',
      } as Appointment);
      const updated = appointments.map((a) => (a.id === targetId ? updatedAppt : a));
      updateAppointments(updated);
      void persistAppointment(updatedAppt, previous, 'Turno actualizado en el calendario', options);
    } else {
      const { appointmentId: _ignored, ...fields } = data;
      const newAppt = sanitizeAppointmentWrite({
        id: `appt-${Date.now()}`,
        ...fields,
        dentist: fields.dentist || 'Marie',
        createdAt: new Date().toISOString(),
      } as Appointment);
      updateAppointments([newAppt, ...appointments]);
      void persistAppointment(newAppt, previous, 'Nuevo turno agendado en el calendario', options);
    }
  };

  const handleToggleAppointmentComplete = (appointmentId: string) => {
    const current = appointments.find((a) => a.id === appointmentId);
    if (!current) return;
    const nextCompleted = !Boolean(current.completed);
    lockAppointmentCompleted(appointmentId, nextCompleted);
    const toggled = { ...current, completed: nextCompleted };
    const previous = appointments;
    updateAppointments(appointments.map((a) => (a.id === appointmentId ? toggled : a)));
    void persistAppointment(
      toggled,
      previous,
      nextCompleted ? '¡Turno marcado como atendido!' : 'Turno marcado como pendiente'
    ).then((saved) => {
      // Si el servidor rechazó el cambio, no forzar ese estado en las próximas sincronizaciones.
      if (!saved) completedLocksRef.current.delete(appointmentId);
    });
  };

  const handleDeleteAppointment = (appointmentId: string) => {
    const updated = appointments.filter((a) => a.id !== appointmentId);
    updateAppointments(updated);
    deleteAppointmentRemote(appointmentId).then((ok) => {
      if (!ok) showToast('⚠️ El turno se quitó en este equipo, pero el servidor no confirmó el borrado.', 'warning');
    });
    showToast('Turno eliminado del calendario');
  };

  const handleDeleteCancelledAppointments = () => {
    const cancelledIds = appointments
      .filter((a) => a.whatsappStatus === 'cancelled')
      .map((a) => a.id);

    if (cancelledIds.length === 0) {
      showToast('No hay turnos cancelados para eliminar');
      return;
    }

    const updated = appointments.filter((a) => a.whatsappStatus !== 'cancelled');
    updateAppointments(updated);
    cancelledIds.forEach((id) => {
      deleteAppointmentRemote(id);
    });
    showToast(`🗑️ ${cancelledIds.length} turno${cancelledIds.length === 1 ? '' : 's'} cancelado${cancelledIds.length === 1 ? '' : 's'} eliminado${cancelledIds.length === 1 ? '' : 's'}`);
  };

  const handleOpenScheduleModalGeneral = (initialDate?: string, editingAppt?: Appointment | null, initialTime?: string) => {
    setScheduleModalInitialContactId(editingAppt ? editingAppt.contactId : '');
    setScheduleModalInitialDate(initialDate || getTodayISO());
    setScheduleModalInitialTime(initialTime || '');
    setEditingAppointment(editingAppt || null);
    setIsScheduleContactLocked(Boolean(editingAppt));
    setIsScheduleModalOpen(true);
  };

  const handleOpenScheduleModalForContact = (contact: Contact) => {
    setScheduleModalInitialContactId(contact.id);
    setScheduleModalInitialDate(getTodayISO());
    setEditingAppointment(null);
    setIsScheduleContactLocked(true);
    setIsScheduleModalOpen(true);
  };

  // Auto Schedule handler from AI Assistant
  const handleAutoScheduleFromAssistant = (payload: {
    patient: {
      fullName: string;
      isParticular?: boolean;
      insuranceName?: string;
      affiliateNumber?: string;
      primaryPhone?: string;
      secondaryPhone?: string;
      email?: string;
      address?: string;
      isFavorite?: boolean;
      notes?: string;
    };
    appointment: {
      date: string;
      time: string;
      motive?: string;
    };
  }) => {
    if (!payload || !payload.patient || !payload.patient.fullName) return;

    const patientName = payload.patient.fullName.trim();
    let existingContact = contacts.find(
      (c) => c.fullName.trim().toLowerCase() === patientName.toLowerCase()
    );

    let currentContactList = contacts;
    let contactId = existingContact?.id;

    if (!existingContact) {
      const newContact: Contact = {
        id: `cnt-${Date.now()}`,
        fullName: patientName,
        isParticular: payload.patient.isParticular ?? false,
        insuranceName: payload.patient.insuranceName || '',
        affiliateNumber: payload.patient.affiliateNumber || '',
        primaryPhone: payload.patient.primaryPhone || '',
        altPhone: payload.patient.secondaryPhone || '',
        email: payload.patient.email || '',
        address: payload.patient.address || '',
        isFavorite: payload.patient.isFavorite ?? false,
        observations: payload.patient.notes || '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      contactId = newContact.id;
      currentContactList = [newContact, ...contacts];
      updateContacts(currentContactList);
      upsertContact(newContact);
    }

    if (payload.appointment && payload.appointment.date && contactId) {
      const newAppt = sanitizeAppointmentWrite({
        id: `appt-${Date.now()}`,
        contactId,
        date: payload.appointment.date,
        time: payload.appointment.time || '10:00',
        durationMinutes: 30,
        motive: payload.appointment.motive || payload.patient.notes || 'Consulta odontológica',
        dentist: (payload.appointment as any).dentist || 'Marie',
        completed: false,
        createdAt: new Date().toISOString(),
      } as Appointment);

      updateAppointments([newAppt, ...appointments]);
      upsertAppointment(newAppt);
      showToast(`¡Turno de ${patientName} agendado automáticamente en el calendario para el ${payload.appointment.date} a las ${newAppt.time} hs!`);
    } else {
      showToast(`¡Paciente ${patientName} guardado en la agenda!`);
    }
  };

  // Get unique list of health insurances for dropdown filter
  const insuranceList = useMemo(() => {
    const list = new Set<string>(OBRAS_SOCIALES_LIST);
    contacts.forEach((c) => {
      if (!c.isParticular && c.insuranceName) {
        list.add(c.insuranceName);
      }
    });
    return Array.from(list).sort();
  }, [contacts]);

  // Filter contacts by search and filter chips
  const filteredContacts = useMemo(() => {
    return filterContacts({
      contacts,
      searchTerm,
      selectedFilter,
      selectedInsurance,
      reminders,
      notes,
    });
  }, [contacts, searchTerm, selectedFilter, selectedInsurance, reminders, notes]);

  // Handler: Add / Save Contact
  const handleSaveContact = (data: Partial<Contact>) => {
    if (editingContact) {
      // Edit existing
      const updatedContact: Contact = {
        ...editingContact,
        ...data,
        updatedAt: new Date().toISOString(),
      } as Contact;
      const previous = contacts;
      const updated = contacts.map((c) => (c.id === editingContact.id ? updatedContact : c));
      updateContacts(updated);
      void persistContact(updatedContact, previous, `Contacto "${data.fullName}" actualizado correctamente`);
      if (selectedDetailContact?.id === editingContact.id) {
        setSelectedDetailContact(updatedContact);
      }
    } else {
      // Create new
      const newContact: Contact = {
        id: `contact-${Date.now()}`,
        fullName: data.fullName || '',
        isParticular: data.isParticular ?? false,
        insuranceName: data.insuranceName || '',
        affiliateNumber: data.affiliateNumber || '',
        primaryPhone: data.primaryPhone || '',
        altPhone: data.altPhone || '',
        email: data.email || '',
        address: data.address || '',
        observations: data.observations || '',
        isFavorite: data.isFavorite ?? false,
        avatarColor: data.avatarColor || 'bg-blue-600',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const previous = contacts;
      updateContacts([newContact, ...contacts]);
      void persistContact(newContact, previous, `Nuevo contacto "${newContact.fullName}" registrado`);
    }
  };

  // Handler: Delete Contact
  const handleConfirmDelete = () => {
    if (!deletingContact) return;
    const filteredC = contacts.filter((c) => c.id !== deletingContact.id);
    const filteredR = reminders.filter((r) => r.contactId !== deletingContact.id);
    const filteredN = notes.filter((n) => n.contactId !== deletingContact.id);
    const filteredA = attachments.filter((a) => a.contactId !== deletingContact.id);
    // Los turnos del paciente también se borran (la base ya los borraba en
    // cascada, pero quedaban en pantalla como "Paciente" bloqueando el horario).
    const removedAppts = appointments.filter((a) => a.contactId === deletingContact.id);
    const filteredAppts = appointments.filter((a) => a.contactId !== deletingContact.id);

    updateContacts(filteredC);
    if (removedAppts.length > 0) updateAppointments(filteredAppts);
    deleteContactRemote(deletingContact.id).then((ok) => {
      if (!ok) showToast('⚠️ El paciente se quitó en este equipo, pero el servidor no confirmó el borrado.', 'warning');
    });
    updateReminders(filteredR);
    updateNotes(filteredN);
    updateAttachments(filteredA);

    showToast(`Contacto "${deletingContact.fullName}" eliminado`);
    setDeletingContact(null);
    setIsDetailModalOpen(false);
  };

  // Handler: Toggle Favorite
  const handleToggleFavorite = (contactId: string) => {
    let toggled: Contact | null = null;
    const updated = contacts.map((c) => {
      if (c.id === contactId) {
        const nextFav = !c.isFavorite;
        showToast(nextFav ? `Añadido a favoritos` : `Quitado de favoritos`);
        toggled = { ...c, isFavorite: nextFav };
        return toggled;
      }
      return c;
    });
    updateContacts(updated);
    if (toggled) upsertContact(toggled);
  };

  // Handler: Update Contact Observations
  const handleUpdateObservations = (contactId: string, observations: string) => {
    let updatedContact: Contact | null = null;
    const updated = contacts.map((c) => {
      if (c.id === contactId) {
        updatedContact = {
          ...c,
          observations,
          updatedAt: new Date().toISOString(),
        };
        return updatedContact;
      }
      return c;
    });
    updateContacts(updated);
    if (updatedContact) upsertContact(updatedContact);
    if (selectedDetailContact && selectedDetailContact.id === contactId) {
      setSelectedDetailContact({ ...selectedDetailContact, observations });
    }
    showToast('Observaciones actualizadas');
  };

  // Handler: Reminders logic
  const handleAddReminder = (contactId: string, date: string, time: string, note?: string) => {
    const newRem: CallReminder = {
      id: `rem-${Date.now()}`,
      contactId,
      date,
      time,
      note,
      completed: false,
      createdAt: new Date().toISOString(),
    };
    updateReminders([...reminders, newRem]);
  };

  const handleToggleReminderComplete = (reminderId: string) => {
    const updated = reminders.map((r) =>
      r.id === reminderId ? { ...r, completed: !r.completed } : r
    );
    updateReminders(updated);
    showToast('Estado del recordatorio actualizado');
  };

  const handleDeleteReminder = (reminderId: string) => {
    const updated = reminders.filter((r) => r.id !== reminderId);
    updateReminders(updated);
    deleteReminderFromSupabase(reminderId).catch(() => {});
    showToast('Recordatorio eliminado');
  };

  const handleClearRemindersOnly = () => {
    clearRemindersOnly();
    setReminders([]);
    clearRemindersFromSupabase().catch(() => {});
    showToast('¡Todos los recordatorios de llamadas han sido eliminados!');
  };

  const handleUpdateReminder = (
    reminderId: string,
    data: { date: string; time: string; note?: string }
  ) => {
    const updated = reminders.map((r) =>
      r.id === reminderId
        ? {
            ...r,
            date: data.date,
            time: data.time,
            note: data.note,
          }
        : r
    );
    updateReminders(updated);
    showToast('Recordatorio actualizado correctamente');
  };

  // Handler: Notes logic
  const handleAddNote = (contactId: string, text: string, color?: 'yellow' | 'pink' | 'blue' | 'green' | 'amber') => {
    const newNote: ContactNote = {
      id: `note-${Date.now()}`,
      contactId,
      text,
      createdAt: new Date().toISOString(),
      color,
    };
    updateNotes([...notes, newNote]);
  };

  const handleDeleteNote = (noteId: string) => {
    const updated = notes.filter((n) => n.id !== noteId);
    updateNotes(updated);
    showToast('Nota eliminada');
  };

  const handleUpdateNote = (noteId: string, text: string, color?: 'yellow' | 'pink' | 'blue' | 'green' | 'amber') => {
    const updated = notes.map((n) =>
      n.id === noteId
        ? {
            ...n,
            text,
            ...(color ? { color } : {}),
            updatedAt: new Date().toISOString(),
          }
        : n
    );
    updateNotes(updated);
    showToast('Nota actualizada correctamente');
  };

  // Handler: Attachments logic
  const handleAddAttachment = (contactId: string, file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target?.result as string;
      const newAtt: ContactAttachment = {
        id: `att-${Date.now()}`,
        contactId,
        name: file.name,
        size: file.size,
        type: file.type,
        dataUrl,
        createdAt: new Date().toISOString(),
      };
      updateAttachments([...attachments, newAtt]);
    };
    reader.readAsDataURL(file);
  };

  const handleDeleteAttachment = (attachmentId: string) => {
    const updated = attachments.filter((a) => a.id !== attachmentId);
    updateAttachments(updated);
    showToast('Archivo adjunto eliminado');
  };

  // Backup & Restore
  const handleExportJson = () => {
    const exportData = {
      contacts,
      reminders,
      notes,
      attachments,
      appointments,
      insuranceFiles,
      exportedAt: new Date().toISOString(),
    };
    const jsonStr = JSON.stringify(exportData, null, 2);
    const blob = new Blob([jsonStr], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Mi_Agenda_Copia_Seguridad_${new Date().toISOString().split('T')[0]}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Copia de seguridad descargada correctamente');
  };

  const handleExportContactsTxt = () => {
    exportContactsPlainFile(contacts);
    showToast('📄 Archivo plano de pacientes descargado');
  };

  const handleExportNextDayAppointmentsTxt = () => {
    exportNextDayAppointmentsPlainFile(appointments, contacts);
    showToast('📅 Archivo plano con turnos del día siguiente descargado');
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const file = files[0];
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const rawContent = event.target?.result as string;
        if (!rawContent || !rawContent.trim()) {
          showToast('⚠️ El archivo seleccionado está vacío');
          return;
        }

        const parsedData = parseImportFileContent(rawContent, file.name);

        if (parsedData.contacts && parsedData.contacts.length > 0) {
          updateContacts(parsedData.contacts);
          parsedData.contacts.forEach((c) => upsertContact(c));
        }
        if (parsedData.appointments && parsedData.appointments.length > 0) {
          updateAppointments(parsedData.appointments);
          parsedData.appointments.forEach((a) => upsertAppointment(a));
        }
        if (parsedData.reminders && parsedData.reminders.length > 0) {
          updateReminders(parsedData.reminders);
        }
        if (parsedData.notes && parsedData.notes.length > 0) {
          updateNotes(parsedData.notes);
        }
        if (parsedData.attachments && parsedData.attachments.length > 0) {
          updateAttachments(parsedData.attachments);
        }
        if (parsedData.insuranceFiles && parsedData.insuranceFiles.length > 0) {
          setInsuranceFiles(parsedData.insuranceFiles);
          saveStoredInsuranceFiles(parsedData.insuranceFiles);
        }

        showToast(parsedData.summaryMessage || '✅ Archivo importado correctamente');
      } catch (err: any) {
        console.error('Error importing file:', err);
        showToast(`❌ Error al importar: ${err?.message || 'Formato de archivo no compatible'}`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleResetData = () => {
    setIsResetModalOpen(true);
  };

  const handleClearAll = () => {
    clearAllAgendaData();
    setContacts([]);
    setReminders([]);
    setNotes([]);
    setAttachments([]);
    setAppointments([]);
    setInsuranceFiles([]);
    showToast('¡Agenda vaciada por completo! Lista para usar en producción.');
  };

  const handleClearAppointmentsOnly = () => {
    clearAppointmentsOnly();
    setAppointments([]);
    showToast('¡Turnos del calendario eliminados! Se conservaron los pacientes.');
  };

  const pendingRemindersCount = reminders.filter((r) => !r.completed).length;
  const favoritesCount = contacts.filter((c) => c.isFavorite).length;

  const contactsSummarySample = useMemo(() => {
    return contacts.slice(0, 10).map((c) => `${c.fullName} (${c.isParticular ? 'Particular' : c.insuranceName || 'Sin obra social'})`).join('; ');
  }, [contacts]);

  const handleToggleAssistant = () => {
    setIsAssistantOpen(true);
    setTimeout(() => {
      document.getElementById('ai-assistant-section')?.scrollIntoView({ behavior: 'smooth' });
    }, 50);
  };

  if (patientConfirmId) {
    return <PatientConfirmationView appointmentId={patientConfirmId} initialAction={patientAction} />;
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="w-10 h-10 rounded-full border-4 border-emerald-500 border-t-transparent animate-spin"></div>
      </div>
    );
  }

  const recoveryFromUrl = urlParams?.has('reset') || window.location.hash.includes('type=recovery');
  if (isPasswordRecovery || recoveryFromUrl) {
    return <ResetPasswordView />;
  }

  if (!isAuthenticated) {
    return (
      <AuthModal 
        onLoginSuccess={() => {
          setIsAuthenticated(true);
        }} 
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F5F5] text-[#333333] font-sans flex flex-col w-full max-w-full overflow-x-clip">
      
      {/* Navigation Header */}
      <Header
        activeTab={activeTab}
        onTabChange={setActiveTab}
        isAssistantOpen={isAssistantOpen}
        onToggleAssistant={() => setIsAssistantOpen(!isAssistantOpen)}
        searchTerm={searchTerm}
        onSearchChange={setSearchTerm}
        selectedFilter={selectedFilter}
        onFilterChange={setSelectedFilter}
        selectedInsurance={selectedInsurance}
        onInsuranceChange={setSelectedInsurance}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        onOpenAddModal={() => {
          setEditingContact(null);
          setIsFormModalOpen(true);
        }}
        onOpenScheduleModal={() => handleOpenScheduleModalGeneral()}
        onOpenRemindersModal={() => setIsRemindersModalOpen(true)}
        pendingRemindersCount={pendingRemindersCount}
        totalContactsCount={contacts.length}
        appointmentsCount={appointments.length}
        favoritesCount={favoritesCount}
        insuranceList={insuranceList}
        notesCount={notes.length}
        onResetData={handleResetData}
        onExportJson={handleExportJson}
        onImportJson={handleImportJson}
        onOpenQuickNoteModal={() => setIsQuickNoteModalOpen(true)}
        onOpenInsuranceFolderModal={() => setIsInsuranceFolderOpen(true)}
        onOpenFinanceModal={() => setIsFinanceModalOpen(true)}
        googleUser={googleUser}
        onConnectGoogle={handleConnectGoogle}
        onDisconnectGoogle={handleDisconnectGoogle}
        isConnectingGoogle={isConnectingGoogle}
        isSyncingCloud={isSyncingCloud}
        onManualSync={handleManualSync}
        onExportContactsTxt={handleExportContactsTxt}
        onExportNextDayAppointmentsTxt={handleExportNextDayAppointmentsTxt}
        onLogout={() => {
          localStorage.removeItem('auth_session_token');
          localStorage.removeItem('auth_user_email');
          void supabase.auth.signOut().catch((error) => {
            console.error('No se pudo cerrar la sesión de Supabase:', error);
          });
          fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
          if (isDemo) {
            // En la demo no hay pantalla de ingreso: al salir vuelve a entrar sola.
            window.location.reload();
            return;
          }
          setIsAuthenticated(false);
        }}
      />

      {/* Floating Action Buttons */}
      <div className="fixed bottom-24 md:bottom-6 right-3 md:right-6 z-30 flex items-center gap-2.5">
        <button
          id="btn-floating-add-note"
          onClick={() => setIsQuickNoteModalOpen(true)}
          aria-label={`Notas (${notes.length})`}
          className="p-3 sm:px-4 sm:py-3 bg-[#4CAF7D] hover:bg-[#3d986b] text-white font-bold text-xs rounded-full shadow-xl border border-white/40 flex items-center gap-1.5 sm:gap-2 transition-all hover:scale-105 active:scale-95 cursor-pointer"
          title="Ver o añadir notas u observaciones médicas"
        >
          <FileText className="w-4 h-4 text-white" />
          {/* En celulares solo el ícono, para no tapar el calendario. */}
          <span className="hidden sm:inline">Notas ({notes.length})</span>
        </button>
      </div>

      {/* Main Content Body */}
      <main className="flex-1 max-w-[1600px] 2xl:max-w-[1780px] w-full mx-auto px-2 sm:px-6 lg:px-8 py-3 sm:py-5 pb-40 md:pb-24 space-y-3 sm:space-y-5">

        {/* Tab Switch View Render */}
        {activeTab === 'calendar' ? (
          <CalendarView
            appointments={appointments}
            contacts={contacts}
            onOpenScheduleModal={handleOpenScheduleModalGeneral}
            onToggleAppointmentComplete={handleToggleAppointmentComplete}
            onDeleteAppointment={handleDeleteAppointment}
            onDeleteCancelledAppointments={handleDeleteCancelledAppointments}
            onSelectContact={(c) => {
              setSelectedDetailContact(c);
              setIsDetailModalOpen(true);
            }}
            onOpenAddContactModal={() => {
              setEditingContact(null);
              setIsFormModalOpen(true);
            }}
            targetDate={targetCalendarDate}
            onClearTargetDate={() => setTargetCalendarDate(null)}
            googleUser={googleUser}
            onPromptGoogleAction={handlePromptGoogleAction}
            onConnectGoogle={handleConnectGoogle}
            onUpdateAppointmentStatus={handleUpdateAppointmentStatus}
          />
        ) : (
          <>
            {/* Top Patient Quick Search / Select Bar for Contacts (Sticky) */}
            <div 
              style={{ top: 'var(--app-header-height, 53px)' }}
              className="sticky z-30 bg-[#F5F5F5] pt-1 pb-2.5 shadow-[0_4px_12px_-4px_rgba(0,0,0,0.05)]"
            >
              <div className="bg-white rounded-xl border border-slate-200 p-2 sm:p-2.5 shadow-sm flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
                <div className="flex-1">
                  <PatientSearchSelect
                    id="select-contact-quick-medical-file"
                    contacts={contacts}
                    onSelectContact={(c) => {
                      setSelectedDetailContact(c);
                      setIsDetailModalOpen(true);
                    }}
                    placeholder="Escribir o seleccionar nombre de paciente para abrir su ficha médica..."
                    clearOnSelect={true}
                    onOpenAddContactModal={() => {
                      setEditingContact(null);
                      setIsFormModalOpen(true);
                    }}
                  />
                </div>
                <button
                  type="button"
                  data-testid="btn-new-patient"
                  onClick={() => {
                    setEditingContact(null);
                    setIsFormModalOpen(true);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-[#4CAF7D] hover:bg-[#3d986b] text-white text-xs font-bold rounded-xl shadow-2xs transition-all shrink-0 cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>+ Nuevo Paciente</span>
                </button>
              </div>
            </div>

            {/* Reminders filter banner */}
            {selectedFilter === 'reminders' && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 shadow-xs">
                <div className="flex items-center gap-2 text-xs text-amber-950 font-bold">
                  <Bell className="w-4 h-4 text-amber-600 animate-pulse" />
                  <span>Filtrando por Pacientes con Recordatorios de Llamadas ({pendingRemindersCount})</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsRemindersModalOpen(true)}
                    className="px-2.5 py-1 text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white rounded-lg transition-colors cursor-pointer"
                  >
                    Ver / Gestionar Llamadas
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm('¿Deseas eliminar todos los recordatorios de llamadas pendientes?')) {
                        handleClearRemindersOnly();
                      }
                    }}
                    className="px-2.5 py-1 text-xs font-bold bg-rose-100 hover:bg-rose-200 text-rose-700 rounded-lg transition-colors cursor-pointer"
                  >
                    Vaciar Llamadas
                  </button>
                </div>
              </div>
            )}

            {/* Empty State */}
            {filteredContacts.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center shadow-sm max-w-lg mx-auto my-12 space-y-4">
                <div className="w-16 h-16 bg-emerald-50 text-[#2E7D5E] rounded-2xl flex items-center justify-center mx-auto">
                  <SearchX className="w-8 h-8" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-[#333333]">No se encontraron contactos</h3>
                  <p className="text-xs text-slate-500 mt-1">
                    Pruebe cambiando los términos de búsqueda o registrando un nuevo contacto.
                  </p>
                </div>
                <button
                  onClick={() => {
                    setSearchTerm('');
                    setSelectedFilter('all');
                    setSelectedInsurance('');
                    setEditingContact(null);
                    setIsFormModalOpen(true);
                  }}
                  className="px-5 py-2.5 bg-[#4CAF7D] hover:bg-[#3d986b] text-white font-bold text-xs rounded-xl shadow-md transition-all inline-flex items-center gap-2"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>Registrar Nuevo Contacto</span>
                </button>
              </div>
            ) : (
              /* Contact Cards Layout */
              <div
                className={
                  viewMode === 'grid'
                    ? 'grid-fluid-contacts'
                    : 'space-y-2.5'
                }
              >
                {filteredContacts.map((contact) => (
                  <ContactCard
                    key={contact.id}
                    contact={contact}
                    reminders={reminders}
                    attachmentsCount={attachments.filter((a) => a.contactId === contact.id).length}
                    notesCount={notes.filter((n) => n.contactId === contact.id).length}
                    viewMode={viewMode}
                    onViewDetails={(c) => {
                      setSelectedDetailContact(c);
                      setIsDetailModalOpen(true);
                    }}
                    onEdit={(c) => {
                      setEditingContact(c);
                      setIsFormModalOpen(true);
                    }}
                    onDelete={(c) => {
                      setDeletingContact(c);
                      setIsDeleteModalOpen(true);
                    }}
                    onToggleFavorite={handleToggleFavorite}
                    onAddReminder={(c) => {
                      setSelectedDetailContact(c);
                      setIsDetailModalOpen(true);
                    }}
                    onScheduleAppointment={handleOpenScheduleModalForContact}
                    onShareContact={(c) => {
                      setSharingContact(c);
                      setIsShareModalOpen(true);
                    }}
                    onShowToast={showToast}
                  />
                ))}
              </div>
            )}
          </>
        )}

      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-slate-200 py-6 text-center text-xs text-slate-500 mt-auto mb-16 md:mb-0">
        <div className="max-w-[1600px] 2xl:max-w-[1780px] mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-3">
          <p className="flex items-center gap-1.5 font-medium">
            <BookOpen className="w-4 h-4 text-blue-600" />
            <span><strong>Agenda Odontológica</strong> — Consultorio Marie &amp; Yani</span>
          </p>
          <p className="text-slate-400">
            Exporta tus contactos o envía WhatsApps con un solo clic.
          </p>
        </div>
      </footer>

      {/* Modals & Dialogs */}
      <ContactFormModal
        isOpen={isFormModalOpen}
        onClose={() => setIsFormModalOpen(false)}
        onSave={handleSaveContact}
        initialData={editingContact}
        existingContacts={contacts}
      />

      <ContactDetailModal
        contact={selectedDetailContact}
        isOpen={isDetailModalOpen}
        onClose={() => setIsDetailModalOpen(false)}
        onEdit={(c) => {
          setIsDetailModalOpen(false);
          setEditingContact(c);
          setIsFormModalOpen(true);
        }}
        onDelete={(c) => {
          setDeletingContact(c);
          setIsDeleteModalOpen(true);
        }}
        onToggleFavorite={handleToggleFavorite}
        onScheduleAppointment={handleOpenScheduleModalForContact}
        onEditAppointment={(appt) => handleOpenScheduleModalGeneral(appt.date, appt)}
        appointments={appointments}
        reminders={reminders}
        onAddReminder={handleAddReminder}
        onUpdateReminder={handleUpdateReminder}
        onToggleReminderComplete={handleToggleReminderComplete}
        onDeleteReminder={handleDeleteReminder}
        notes={notes}
        onAddNote={handleAddNote}
        onUpdateNote={handleUpdateNote}
        onDeleteNote={handleDeleteNote}
        attachments={attachments}
        onAddAttachment={handleAddAttachment}
        onDeleteAttachment={handleDeleteAttachment}
        onUpdateObservations={handleUpdateObservations}
        onShareContact={(c) => {
          setSharingContact(c);
          setIsShareModalOpen(true);
        }}
        onShowToast={showToast}
      />

      <InsuranceFolderModal
        isOpen={isInsuranceFolderOpen}
        onClose={() => setIsInsuranceFolderOpen(false)}
        files={insuranceFiles}
        onAddFile={handleAddInsuranceFile}
        onDeleteFile={handleDeleteInsuranceFile}
        onClearAllFiles={handleClearAllInsuranceFiles}
      />

      <FinanceSummaryModal
        isOpen={isFinanceModalOpen}
        onClose={() => setIsFinanceModalOpen(false)}
        appointments={appointments}
        contacts={contacts}
        onEditAppointmentFinances={handleEditAppointmentFinances}
        onToggleAppointmentComplete={handleToggleAppointmentComplete}
        onShowToast={showToast}
      />

      <ScheduleAppointmentModal
        isOpen={isScheduleModalOpen}
        onClose={() => setIsScheduleModalOpen(false)}
        contacts={contacts}
        appointments={appointments}
        onSaveAppointment={handleSaveAppointment}
        onOpenAddContactModal={() => {
          setEditingContact(null);
          setIsFormModalOpen(true);
        }}
        initialContactId={scheduleModalInitialContactId}
        initialDate={scheduleModalInitialDate}
        initialTime={scheduleModalInitialTime}
        editingAppointment={editingAppointment}
        isContactLocked={isScheduleContactLocked}
        googleUser={googleUser}
        onConnectGoogle={handleConnectGoogle}
        onPromptGoogleAction={handlePromptGoogleAction}
      />

      <ReminderListModal
        isOpen={isRemindersModalOpen}
        onClose={() => setIsRemindersModalOpen(false)}
        reminders={reminders}
        contacts={contacts}
        onToggleComplete={handleToggleReminderComplete}
        onDeleteReminder={handleDeleteReminder}
        onUpdateReminder={handleUpdateReminder}
        onSelectContact={(c) => {
          setSelectedDetailContact(c);
          setIsDetailModalOpen(true);
        }}
        onClearAllReminders={handleClearRemindersOnly}
        onShowToast={showToast}
      />

      <DeleteConfirmModal
        isOpen={isDeleteModalOpen}
        contact={deletingContact}
        onClose={() => setIsDeleteModalOpen(false)}
        onConfirm={handleConfirmDelete}
      />

      <QuickNoteModal
        isOpen={isQuickNoteModalOpen}
        onClose={() => setIsQuickNoteModalOpen(false)}
        contacts={contacts}
        notes={notes}
        onAddNote={handleAddNote}
        onUpdateNote={handleUpdateNote}
        onDeleteNote={handleDeleteNote}
        onShowToast={showToast}
        onSelectContactDetail={(contact) => {
          setSelectedDetailContact(contact);
          setIsDetailModalOpen(true);
        }}
      />

      <ShareContactModal
        isOpen={isShareModalOpen}
        contact={sharingContact}
        onClose={() => setIsShareModalOpen(false)}
        onShowToast={showToast}
      />

      <ResetAgendaModal
        isOpen={isResetModalOpen}
        onClose={() => setIsResetModalOpen(false)}
        onClearAll={handleClearAll}
        onClearAppointmentsOnly={handleClearAppointmentsOnly}
        onClearRemindersOnly={handleClearRemindersOnly}
        contactsCount={contacts.length}
        appointmentsCount={appointments.length}
        remindersCount={reminders.length}
      />

      {/* Google Action Confirmation Dialog */}
      <GoogleActionModal
        isOpen={googleActionModalState.isOpen}
        onClose={() => setGoogleActionModalState((prev) => ({ ...prev, isOpen: false }))}
        onConfirm={handleExecuteGoogleAction}
        actionType={googleActionModalState.actionType}
        appointmentData={googleActionModalState.appointmentData}
        isExecuting={isExecutingGoogleAction}
      />

      <Toast message={toastMessage} variant={toastVariant} onClose={() => setToastMessage(null)} />

      {/* Native Mobile Bottom Navigation Bar (Visible only on mobile screens) */}
      <nav 
        id="mobile-bottom-nav" 
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 px-2 py-1.5 shadow-[0_-4px_16px_rgba(0,0,0,0.06)] flex items-center justify-around"
      >
        {/* Turnos Tab */}
        <button
          id="btn-mobile-nav-calendar"
          type="button"
          onClick={() => setActiveTab('calendar')}
          className={`flex flex-col items-center justify-center py-1 px-2.5 rounded-xl transition-all cursor-pointer min-h-[44px] min-w-[56px] ${
            activeTab === 'calendar'
              ? 'text-[#2E7D5E] font-extrabold bg-emerald-50/80'
              : 'text-slate-500 font-semibold hover:text-slate-800'
          }`}
        >
          <CalendarIcon className="w-5 h-5" />
          <span className="text-[10px] mt-0.5 leading-none">Turnos</span>
        </button>

        {/* Pacientes Tab */}
        <button
          id="btn-mobile-nav-contacts"
          type="button"
          onClick={() => setActiveTab('contacts')}
          className={`flex flex-col items-center justify-center py-1 px-2.5 rounded-xl transition-all cursor-pointer min-h-[44px] min-w-[56px] ${
            activeTab === 'contacts'
              ? 'text-[#2E7D5E] font-extrabold bg-emerald-50/80'
              : 'text-slate-500 font-semibold hover:text-slate-800'
          }`}
        >
          <Users className="w-5 h-5" />
          <span className="text-[10px] mt-0.5 leading-none">Pacientes</span>
        </button>

        {/* Central Quick Add Turno Button */}
        <button
          id="btn-mobile-nav-add-schedule"
          type="button"
          onClick={() => handleOpenScheduleModalGeneral()}
          className="flex flex-col items-center justify-center -mt-5 bg-[#2E7D5E] hover:bg-[#24664c] text-white w-12 h-12 rounded-full shadow-lg border-2 border-white cursor-pointer active:scale-95 transition-all"
          title="Agendar nuevo turno"
        >
          <Plus className="w-6 h-6" />
        </button>

        {/* Obras Sociales Folder */}
        <button
          id="btn-mobile-nav-insurance"
          type="button"
          onClick={() => setIsInsuranceFolderOpen(true)}
          className="flex flex-col items-center justify-center py-1 px-2.5 rounded-xl transition-all cursor-pointer min-h-[44px] min-w-[56px] text-slate-500 hover:text-emerald-700 font-semibold"
        >
          <Folder className="w-5 h-5 text-emerald-600" />
          <span className="text-[10px] mt-0.5 leading-none">Obras Soc.</span>
        </button>

        {/* Finanzas Summary */}
        <button
          id="btn-mobile-nav-finances"
          type="button"
          onClick={() => setIsFinanceModalOpen(true)}
          className="flex flex-col items-center justify-center py-1 px-2.5 rounded-xl transition-all cursor-pointer min-h-[44px] min-w-[56px] text-slate-500 hover:text-amber-600 font-semibold"
        >
          <Calculator className="w-5 h-5 text-amber-600" />
          <span className="text-[10px] mt-0.5 leading-none">Finanzas</span>
        </button>
      </nav>

    </div>
  );
}
