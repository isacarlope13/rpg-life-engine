"use client";

import { useOwnedNotes } from "@/lib/sanctuary/use-owned-notes";
import { SessionIdentityProvider } from "@/lib/sanctuary/session-identity";

import React, { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  Home,
  LayoutGrid,
  Scroll,
  Archive,
  Users,
  Image as ImageIcon,
  Palette,
  FileText,
  Sun,
  CloudSun,
  CloudRain,
  MapPin,
  Sparkles,
  CheckCircle2,
  Fish,
  Bug,
  Compass,
  Hammer,
  Pickaxe,
  Heart,
  Copy,
  Check,
  ChevronRight,
  Maximize2,
  X,
  Volume2,
  TreePine,
  Coffee,
  Coins,
  Shield,
  Apple,
  RotateCcw,
  Play,
  Zap,
  Target,
  ArrowRight,
  SlidersHorizontal,
} from "lucide-react";
import type {
  SkillDomain,
  ReadingBook,
  KnittingProject,
  RubikCubeCatalogItem,
  RubikStats,
  SkillSessionRecord,
  Quest,
  SkillDomainSummary,
} from "@/types/rpg";
import { CozyVillageMap } from "@/components/sanctuary/cozy-village-map";
import { AtelierBuilding } from "@/components/sanctuary/atelier-building";
import { LibreriaBuilding } from "@/components/sanctuary/libreria-building";
import { BibliotecaBuilding } from "@/components/sanctuary/biblioteca-building";
import { ClubPuzzlesBuilding } from "@/components/sanctuary/club-puzzles-building";
import { ObservatorioBuilding } from "@/components/sanctuary/observatorio-building";
import { BotanicalGardenBuilding } from "@/components/sanctuary/botanical-garden-building";
import { CozyButton } from "@/components/cozy/ui";
import { HikingOutpostBuilding } from "@/components/sanctuary/hiking-outpost-building";
import { KitchenBuilding } from "@/components/sanctuary/kitchen-building";
import { OfficeBuilding } from "@/components/sanctuary/office-building";
import { GymBuilding } from "@/components/sanctuary/gym-building";
import type { SpacedRepetitionCard } from "@/types/rpg";
import { JournalingBuilding } from "@/components/sanctuary/journaling-building";
import { BankBuilding } from "@/components/sanctuary/bank-building";
import { CinemaBuilding } from "@/components/sanctuary/cinema-building";
import { BuildingInteriorShell } from "@/components/sanctuary/building-interior-shell";
import { VillageScrapbookModal } from "@/components/sanctuary/village-scrapbook-modal";
import { InteriorDecorationsPanel } from "@/components/sanctuary/interior-decorations-panel";
import { CozySkeletonLoader } from "@/components/cozy/cozy-skeleton-loader";
import { CozySidebar } from "@/components/cozy/cozy-sidebar";
import { CozyHeader } from "@/components/cozy/cozy-header";
import { BentoDailyDashboard } from "@/components/cozy/bento-daily-dashboard";
import { ResidentModal } from "@/components/cozy/resident-modal";
import { CompanionsModal } from "@/components/cozy/companions-modal";
import { CozySoundscapeModal } from "@/components/cozy/cozy-soundscape-modal";
import { VillageQuestsModal } from "@/components/cozy/village-quests-modal";
import { CozyQuickCaptureModal } from "@/components/cozy/cozy-quick-capture-modal";
import { AiCommandAutomationPanel } from "@/components/cozy/ai-command-automation-panel";
import { CozyCommandPalette } from "@/components/cozy/cozy-command-palette";
import { CozyModal } from "@/components/cozy/ui";
import { DeviceHubModal } from "@/components/cozy/device-hub-modal";
import {
  queueOfflineAction,
  processOfflineQueue,
  triggerHaptic,
  getOfflineQueue,
  registerServiceWorker,
} from "@/lib/offline-sync";
import {
  COZY_VILLAGE_RESIDENTS,
  type VillageResident,
} from "@/lib/sanctuary/village-tiers";

export type NavItem =
  | "home"
  | "village"
  | "quests"
  | "collections"
  | "party"
  | "notes";

interface EngineStateData {
  wallet_gp: number;
  vault_gp?: number;
  vault_cap_gp?: number;
  vault_remaining_gp?: number;
  player_level: number;
  current_xp: number;
  current_streak_days: number;
  streak_multiplier: number;
  aegis_shields: number;
  quests: Quest[];
  reading_books: ReadingBook[];
  knitting_projects: KnittingProject[];
  rubik_cubes?: RubikCubeCatalogItem[];
  rubik_stats?: RubikStats;
  rubik_stats_by_cube?: Record<string, RubikStats>;
  next_rubik_scramble?: string;
  skill_sessions: SkillSessionRecord[];
  skill_summaries: SkillDomainSummary[];
  spaced_cards?: SpacedRepetitionCard[];
  user?: {
    id?: string;
    username?: string;
    display_name?: string;
    shortcut_api_key?: string;
  };
}

export function CozyRpgDashboard() {
  const [activeTab, setActiveTab] = useState<NavItem>("home");
  const [viewMode, setViewMode] = useState<"bento" | "village_map">("bento");
  const [currentTime, setCurrentTime] = useState("");
  const [currentDate, setCurrentDate] = useState("");
  const [weatherIndex, setWeatherIndex] = useState(0);
  const [copiedSaveCode, setCopiedSaveCode] = useState(false);
  const [selectedResident, setSelectedResident] = useState<VillageResident | null>(null);

  // Edificio activo abierto en el interior (modal cozy)
  const [activeBuildingModal, setActiveBuildingModal] = useState<string | null>(null);

  // Estado del motor
  const [state, setState] = useState<EngineStateData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Resiliencia PWA Offline
  const [isOffline, setIsOffline] = useState(false);
  const [offlineQueueCount, setOfflineQueueCount] = useState(0);

  // Notas de bitácora
  const [isScrapbookOpen, setIsScrapbookOpen] = useState(false);
  const [isSoundscapeOpen, setIsSoundscapeOpen] = useState(false);
  const [isVillageQuestsOpen, setIsVillageQuestsOpen] = useState(false);
  const [isQuickCaptureOpen, setIsQuickCaptureOpen] = useState(false);
  const [isDeviceHubOpen, setIsDeviceHubOpen] = useState(false);
  const [isCommandCenterOpen, setIsCommandCenterOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);

  // Atajo global Ctrl+K / Cmd+K para abrir Command Palette de OakHaven
  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsCommandPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, []);
  const [isCompanionsOpen, setIsCompanionsOpen] = useState(false);
  const { notesList, quickNote, setQuickNote, addNote, removeNote, notesError } = useOwnedNotes(state?.user?.id);

  // Carga de estado desde /api/state
  const fetchState = useCallback(async () => {
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (res.status === 401) {
        setState(null);
        window.location.href = "/login";
        return;
      }
      if (!res.ok) {
        setLoadError("No se pudo cargar el estado de Oakhaven.");
        setLoading(false);
        return;
      }
      const data = await res.json();
      setState(data);
      setLoadError(null);
    } catch (err) {
      console.error(err);
      setLoadError("Error al sincronizar con el motor.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchState();
  }, [fetchState]);

  // Inicialización de Service Worker y detección inicial de red (offlineQueueCount se sincroniza en el efecto dependiente de state?.user?.id)
  useEffect(() => {
    registerServiceWorker();
    if (typeof window !== "undefined") {
      setIsOffline(!navigator.onLine);
    }
  }, []);

  // Listener para sincronización automática y detección de conexión PWA
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleOnline = async () => {
      setIsOffline(false);
      const synced = await processOfflineQueue(state?.user?.id, async () => {
        await fetchState();
      });
      setOfflineQueueCount(getOfflineQueue(state?.user?.id).length);
      if (synced > 0) {
        triggerHaptic("success");
      }
    };

    const handleOffline = () => {
      setIsOffline(true);
      setOfflineQueueCount(getOfflineQueue(state?.user?.id).length);
      triggerHaptic("warning");
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [fetchState, state?.user?.id]);

  useEffect(() => {
    setOfflineQueueCount(getOfflineQueue(state?.user?.id).length);
  }, [state?.user?.id]);

  // Sincronización manual bajo demanda
  const handleManualSync = async () => {
    if (typeof window === "undefined" || !navigator.onLine) return;
    const synced = await processOfflineQueue(state?.user?.id, async () => {
      await fetchState();
    });
    setOfflineQueueCount(getOfflineQueue(state?.user?.id).length);
    if (synced > 0) {
      triggerHaptic("success");
    }
  };

  // Manejo de envío directo de sesión con resiliencia offline PWA
  const handleSubmitSkillSession = async (payload: Record<string, unknown>) => {
    if (!state?.user?.id) return false;
    if (typeof window !== "undefined" && !navigator.onLine) {
      const queued = queueOfflineAction({
        url: "/api/shortcuts/skill-session",
        method: "POST",
        body: payload,
        description: `Sesión offline: ${String(payload.domain || "actividad")} (${payload.duration_minutes || 15} min)`,
      }, state?.user?.id);
      if (!queued) return false;
      setOfflineQueueCount(getOfflineQueue(state?.user?.id).length);
      triggerHaptic("warning");
      return true;
    }

    try {
      const res = await fetch("/api/shortcuts/skill-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        triggerHaptic("success");
        await fetchState();
        return true;
      }
    } catch (err) {
      console.warn("Fallo de red, guardando en cola offline:", err);
      const queued = queueOfflineAction({
        url: "/api/shortcuts/skill-session",
        method: "POST",
        body: payload,
        description: `Sesión offline por reintento: ${String(payload.domain || "actividad")}`,
      }, state?.user?.id);
      if (!queued) return false;
      setOfflineQueueCount(getOfflineQueue(state?.user?.id).length);
      triggerHaptic("warning");
      return true;
    }
    return false;
  };

  // Climas interactivos
  const weathers = [
    { label: "Soleado & Cálido", icon: Sun, temp: "22°C", desc: "Brisa dulce de colina" },
    { label: "Llovizna Mágica", icon: CloudRain, temp: "18°C", desc: "Ideal para leer y tejer" },
    { label: "Parcialmente Nublado", icon: CloudSun, temp: "20°C", desc: "Perfecto para caminar" },
  ];

  // Reloj y fecha en vivo
  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setCurrentTime(
        now.toLocaleTimeString("es-ES", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      );
      setCurrentDate(
        now.toLocaleDateString("es-ES", {
          weekday: "long",
          day: "numeric",
          month: "long",
          year: "numeric",
        })
      );
    };

    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  // Accesibilidad de teclado: tecla Escape para cerrar modales activos
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (activeBuildingModal) {
          setActiveBuildingModal(null);
        } else if (selectedResident) {
          setSelectedResident(null);
        } else if (isCompanionsOpen) {
          setIsCompanionsOpen(false);
          setActiveTab(viewMode === "village_map" ? "village" : "home");
        } else if (isQuickCaptureOpen) {
          setIsQuickCaptureOpen(false);
        } else if (isVillageQuestsOpen) {
          setIsVillageQuestsOpen(false);
          setActiveTab(viewMode === "village_map" ? "village" : "home");
        } else if (isSoundscapeOpen) {
          setIsSoundscapeOpen(false);
        } else if (isScrapbookOpen) {
          setIsScrapbookOpen(false);
          setActiveTab(viewMode === "village_map" ? "village" : "home");
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeBuildingModal,
    selectedResident,
    isCompanionsOpen,
    isQuickCaptureOpen,
    isVillageQuestsOpen,
    isSoundscapeOpen,
    isScrapbookOpen,
    viewMode,
  ]);

  // Agregar nota con persistencia
  const handleAddNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickNote.trim()) return;
    if (!addNote(quickNote)) return;
    setQuickNote("");
    triggerHaptic("light");
  };

  // Eliminar nota con persistencia
  const handleDeleteNote = (idx: number) => {
    if (!removeNote(idx)) return;
    triggerHaptic("light");
  };

  const handleCopyCode = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText("DA-4892-0193-OAK");
      setCopiedSaveCode(true);
      setTimeout(() => setCopiedSaveCode(false), 2500);
    }
  };

  const activeWeather = weathers[weatherIndex];
  const WeatherIcon = activeWeather.icon;

  const walletGp = state?.wallet_gp || 0;
  const vaultGp = state?.vault_remaining_gp ?? state?.vault_gp ?? 0;
  const playerLevel = state?.player_level || 1;
  const currentXp = state?.current_xp || 0;
  const streakDays = state?.current_streak_days || 0;
  const readingBooks = state?.reading_books || [];
  const knittingProjects = state?.knitting_projects || [];
  const rubikCubes = state?.rubik_cubes || [];
  const quests = state?.quests || [];
  const recentSessions = state?.skill_sessions || [];

  if (loading && !state) {
    return <CozySkeletonLoader />;
  }

  return (
    <SessionIdentityProvider userId={state?.user?.id}>
      {notesError && <p role="alert" className="bg-amber-50 p-3 text-amber-950">{notesError}</p>}
<div className="min-h-screen bg-[#F7F4EB] text-[#3A2E2B] font-sans antialiased selection:bg-[#E9C46A]/40 pb-16">
      <div className="mx-auto max-w-[1550px] p-4 sm:p-6 lg:p-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
          
          {/* =====================================================================
              1. SIDEBAR IZQUIERDO: MARCO DE MADERA & MENÚ INVENTARIO (MODULAR)
             ===================================================================== */}
          <CozySidebar
            playerLevel={playerLevel}
            streakDays={streakDays}
            activeTab={activeTab}
            onTabChange={(tab) => {
              setActiveTab(tab);
              if (tab === "village") setViewMode("village_map");
              if (tab === "home") setViewMode("bento");
              if (tab === "party") {
                triggerHaptic("medium");
                setIsCompanionsOpen(true);
              }
              if (tab === "quests") {
                triggerHaptic("light");
                setIsVillageQuestsOpen(true);
              }
              if (tab === "collections") {
                triggerHaptic("light");
                setIsScrapbookOpen(true);
              }
              if (tab === "notes") {
                triggerHaptic("light");
                setViewMode("bento");
                setTimeout(() => {
                  if (typeof document !== "undefined") {
                    document.getElementById("quick-notes")?.scrollIntoView({ behavior: "smooth" });
                  }
                }, 100);
              }
            }}
            questsCount={quests.length}
            collectionsCount={readingBooks.length + knittingProjects.length}
            residentsCount={COZY_VILLAGE_RESIDENTS.length}
            notesCount={notesList.length}
          />

          {/* =====================================================================
              2. ÁREA PRINCIPAL: HEADER DE MADERA + VISTAS (BENTO O PUEBLO VIVO)
             ===================================================================== */}
          <main className="lg:col-span-9 xl:col-span-9 space-y-6">
            
            {/* BARRA SUPERIOR (HEADER MODULAR) */}
            <CozyHeader
              currentDate={currentDate}
              currentTime={currentTime}
              viewMode={viewMode}
              onViewModeChange={(mode) => {
                setViewMode(mode);
                if (mode === "bento") setActiveTab("home");
                if (mode === "village_map") setActiveTab("village");
              }}
              onOpenScrapbook={() => setIsScrapbookOpen(true)}
              onOpenSoundscape={() => setIsSoundscapeOpen(true)}
              onOpenQuickCapture={() => setIsQuickCaptureOpen(true)}
              onOpenCompanions={() => setIsCompanionsOpen(true)}
              walletGp={walletGp}
              vaultGp={vaultGp}
              isOffline={isOffline}
              offlineQueueCount={offlineQueueCount}
              onSyncNow={handleManualSync}
            />

            {/* Acceso directo real a OakHaven Ink/Wrist/Portabilidad, AI Command Center y Buscador Global Ctrl+K */}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsDeviceHubOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] px-3.5 py-1.5 text-xs font-black text-[#3A2E2B] shadow-[0_3px_0_#3A2E2B] hover:bg-[#E7D69C] transition-colors cursor-pointer"
              >
                ✍️ Ink (S Pen) · ⌚ Wrist · 📦 Portabilidad
              </button>
              <button
                type="button"
                onClick={() => setIsCommandCenterOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] px-3.5 py-1.5 text-xs font-black text-[#3A2E2B] shadow-[0_3px_0_#3A2E2B] hover:bg-[#E7D69C] transition-colors cursor-pointer"
              >
                🤖 AI Command Center &amp; Automatizaciones
              </button>
              <button
                type="button"
                onClick={() => setIsCommandPaletteOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-2xl border-2 border-[#3A2E2B] bg-[#F4EEDC] px-3 py-1.5 text-xs font-black text-[#3A2E2B] shadow-[0_3px_0_#3A2E2B] hover:bg-[#E7D69C] transition-colors cursor-pointer"
              >
                🔍 Buscar (Ctrl+K)
              </button>
            </div>

            {/* ===================================================================
                VISTA 1: PUEBLO VIVO INTERACTIVO (MAPA DE EDIFICIOS & TIER VISUAL)
               =================================================================== */}
            {viewMode === "village_map" && (
              <CozyVillageMap
                skillSummaries={state?.skill_summaries || []}
                recentSessions={state?.skill_sessions || []}
                activeBooksCount={readingBooks.length}
                activeKnittingProjectsCount={knittingProjects.length}
                rubikSolvesCount={state?.rubik_stats?.total_solves || 0}
                onSelectBuilding={(buildingId) => setActiveBuildingModal(buildingId)}
                onSelectResident={(resident) => setSelectedResident(resident)}
                onOpenCompanions={() => setIsCompanionsOpen(true)}
                onSubmitSkillSession={handleSubmitSkillSession}
              />
            )}

            {/* ===================================================================
                VISTA 2: BENTO GRID MODULAR (COZY HOMEPAGE)
               =================================================================== */}
            {viewMode === "bento" && (
              <BentoDailyDashboard
                playerLevel={playerLevel}
                currentXp={currentXp}
                streakDays={streakDays}
                walletGp={walletGp}
                vaultGp={vaultGp}
                recentSessions={recentSessions}
                quests={quests}
                readingBooks={readingBooks}
                knittingProjects={knittingProjects}
                rubikCubes={rubikCubes}
                residents={COZY_VILLAGE_RESIDENTS}
                skillSummaries={state?.skill_summaries || []}
                currentDate={currentDate}
                quickNote={quickNote}
                notesList={notesList}
                onQuickNoteChange={setQuickNote}
                onAddNote={handleAddNote}
                onDeleteNote={handleDeleteNote}
                onSwitchToVillageMap={() => setViewMode("village_map")}
                onOpenBuilding={(buildingId) => setActiveBuildingModal(buildingId)}
                onSelectResident={(resident) => setSelectedResident(resident)}
                onOpenQuestsModal={() => setIsVillageQuestsOpen(true)}
                onOpenScrapbook={() => setIsScrapbookOpen(true)}
                onOpenQuickCapture={() => setIsQuickCaptureOpen(true)}
                onOpenCompanions={() => setIsCompanionsOpen(true)}
                onSubmitSkillSession={handleSubmitSkillSession}
              />
            )}
          </main>
        </div>
      </div>

      {/* =========================================================================
          MODAL CON INTERIOR DEL EDIFICIO ESPECIALIZADO SELECCIONADO
         ========================================================================= */}
      {activeBuildingModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-[#3A2E2B]/80 backdrop-blur-sm animate-in fade-in"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) {
              (e.currentTarget as HTMLDivElement).dataset.backdropPress = "1";
            } else {
              delete (e.currentTarget as HTMLDivElement).dataset.backdropPress;
            }
          }}
          onClick={(e) => {
            const startedOnBackdrop =
              (e.currentTarget as HTMLDivElement).dataset.backdropPress === "1";
            delete (e.currentTarget as HTMLDivElement).dataset.backdropPress;
            // En el Atelier evitamos cierre accidental por clic/arrastre en el fondo para no perder ediciones del Digitalizador
            if (activeBuildingModal === "atelier") return;
            if (startedOnBackdrop && e.target === e.currentTarget) {
              setActiveBuildingModal(null);
            }
          }}
        >
          <div
            className="w-full max-w-5xl max-h-[92vh] overflow-y-auto rounded-3xl border-4 border-[#3A2E2B] bg-[#1a1715] p-5 sm:p-7 shadow-[0_12px_0_#3A2E2B] space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Cabecera del modal */}
            <div className="flex items-center justify-between border-b-2 border-white/10 pb-3">
              <span className="text-xs font-bold text-amber-200">
                🏰 Interior del Edificio • Santuario Cozy de Oakhaven
              </span>
              <button
                type="button"
                onClick={() => setActiveBuildingModal(null)}
                aria-label="Volver al pueblo y cerrar interior"
                className="rounded-xl border-2 border-[#5C4033] bg-[#E9C46A] px-4 py-2 min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-xs font-black text-[#3A2E2B] hover:bg-[#F4A261] cursor-pointer transition-colors"
              >
                Volver al Pueblo ✕
              </button>
            </div>

            {/* Vitrina de Mobiliario y Logros del Edificio */}
            {activeBuildingModal && (
              <InteriorDecorationsPanel
                buildingId={activeBuildingModal}
                buildingName={
                  activeBuildingModal === "atelier"
                    ? "El Atelier de Hilados"
                    : activeBuildingModal === "libreria"
                    ? "La Librería & Archivo"
                    : activeBuildingModal === "biblioteca"
                    ? "La Biblioteca del Erudito"
                    : activeBuildingModal === "club_puzzles"
                    ? "Club de Puzzles WCA"
                    : activeBuildingModal === "observatorio"
                    ? "El Observatorio Cósmico"
                    : activeBuildingModal === "oficina"
                    ? "Torre de Gestión & Oficina"
                    : activeBuildingModal === "invernadero" || activeBuildingModal === "pabellon_gardening"
                    ? "Invernadero & Jardín Botánico"
                    : activeBuildingModal === "gimnasio"
                    ? "Gimnasio de Fuerza & Resistencia"
                    : activeBuildingModal === "cabana_diario"
                    ? "Cabaña del Diario & Reflexión"
                    : activeBuildingModal === "pabellon_hiking"
                    ? "Puesto de Senderismo & Refugio"
                    : activeBuildingModal === "cocina"
                    ? "Cocina Comunitaria & Fogón"
                    : activeBuildingModal === "ludoteca"
                    ? "Salón Recreativo & Ludoteca"
                    : activeBuildingModal === "estudio_arte"
                    ? "Estudio de Ilustración & Dibujo"
                    : activeBuildingModal === "taller_ceramica"
                    ? "Taller de Alfarería & Cerámica"
                    : "Santuario"
                }
                stats={{
                  level: state?.skill_summaries?.find((s) => s.domain === (
                    activeBuildingModal === "atelier" ? "knitting"
                    : activeBuildingModal === "libreria" ? "reading"
                    : activeBuildingModal === "biblioteca" ? "study"
                    : activeBuildingModal === "club_puzzles" ? "rubik"
                    : activeBuildingModal === "observatorio" ? "general"
                    : activeBuildingModal === "oficina" ? "work"
                    : activeBuildingModal === "invernadero" || activeBuildingModal === "pabellon_gardening" ? "gardening"
                    : activeBuildingModal === "gimnasio" ? "sports"
                    : activeBuildingModal === "cabana_diario" ? "journaling"
                    : activeBuildingModal === "pabellon_hiking" ? "hiking"
                    : activeBuildingModal === "cocina" ? "cooking"
                    : activeBuildingModal === "ludoteca" ? "gaming"
                    : activeBuildingModal === "estudio_arte" ? "drawing"
                    : activeBuildingModal === "taller_ceramica" ? "ceramics"
                    : "general"
                  ))?.level || 1,
                  sessionsCount: state?.skill_summaries?.find((s) => s.domain === (
                    activeBuildingModal === "atelier" ? "knitting"
                    : activeBuildingModal === "libreria" ? "reading"
                    : activeBuildingModal === "biblioteca" ? "study"
                    : activeBuildingModal === "club_puzzles" ? "rubik"
                    : activeBuildingModal === "observatorio" ? "general"
                    : activeBuildingModal === "oficina" ? "work"
                    : activeBuildingModal === "invernadero" || activeBuildingModal === "pabellon_gardening" ? "gardening"
                    : activeBuildingModal === "gimnasio" ? "sports"
                    : activeBuildingModal === "cabana_diario" ? "journaling"
                    : activeBuildingModal === "pabellon_hiking" ? "hiking"
                    : activeBuildingModal === "cocina" ? "cooking"
                    : activeBuildingModal === "ludoteca" ? "gaming"
                    : activeBuildingModal === "estudio_arte" ? "drawing"
                    : activeBuildingModal === "taller_ceramica" ? "ceramics"
                    : "general"
                  ))?.sessions_count || recentSessions.length,
                  booksRead: readingBooks.length,
                  knittingRows: knittingProjects.reduce((acc, p) => acc + (p.completed_rows || 0), 0),
                  rubikPb: state?.rubik_stats?.pb_seconds ?? null,
                  focusMinutes: recentSessions.filter(s => s.domain === "general").reduce((acc, s) => acc + (s.duration_minutes || 0), 0),
                }}
              />
            )}

            {/* Inyección del Edificio Especializado */}
            <div>
              {activeBuildingModal === "atelier" && (
                <AtelierBuilding
                  projects={knittingProjects}
                  sessions={recentSessions}
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "knitting")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "knitting")?.total_gp_earned || 0}
                  isCozyActive={true}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {activeBuildingModal === "libreria" && (
                <LibreriaBuilding
                  books={readingBooks}
                  sessions={recentSessions}
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "reading")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "reading")?.total_gp_earned || 0}
                  isCozyActive={true}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {activeBuildingModal === "biblioteca" && (
                <BibliotecaBuilding
                  cards={state?.spaced_cards || []}
                  sessions={recentSessions}
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "study")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "study")?.total_gp_earned || 0}
                  isCozyActive={true}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onReviewCard={async () => {}}
                  onAddCard={async () => {}}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {activeBuildingModal === "club_puzzles" && (
                <ClubPuzzlesBuilding
                  cubes={rubikCubes}
                  rubikStats={state?.rubik_stats || { cube_type: "3x3", total_solves: 0, pb_seconds: null, ao5_seconds: null, ao12_seconds: null, mean_seconds: null, recent_solves: [] }}
                  rubikStatsByCube={state?.rubik_stats_by_cube}
                  nextScramble={state?.next_rubik_scramble}
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "rubik")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "rubik")?.total_gp_earned || 0}
                  isCozyActive={true}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {activeBuildingModal === "observatorio" && (
                <ObservatorioBuilding
                  sessions={recentSessions}
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "general")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "general")?.total_gp_earned || 0}
                  isCozyActive={true}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {(activeBuildingModal === "invernadero" || activeBuildingModal === "pabellon_gardening") && (
                <BotanicalGardenBuilding
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "gardening")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "gardening")?.total_gp_earned || 0}
                  isCozyActive={true}
                  quests={quests}
                  sessions={recentSessions}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {activeBuildingModal === "gimnasio" && (
                <GymBuilding
                  ownerId={state?.user?.id}
                  sessions={recentSessions}
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "sports")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "sports")?.total_gp_earned || 0}
                  isCozyActive={true}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {activeBuildingModal === "cabana_diario" && (
                <JournalingBuilding
                  sessions={recentSessions}
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "journaling")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "journaling")?.total_gp_earned || 0}
                  isCozyActive={true}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {activeBuildingModal === "pabellon_hiking" && (
                <HikingOutpostBuilding
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "hiking")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "hiking")?.total_gp_earned || 0}
                  isCozyActive={true}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {activeBuildingModal === "cocina" && (
                <KitchenBuilding
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "cooking")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "cooking")?.total_gp_earned || 0}
                  isCozyActive={true}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {activeBuildingModal === "oficina" && (
                <OfficeBuilding
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "work")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "work")?.total_gp_earned || 0}
                  isCozyActive={true}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {(activeBuildingModal === "cine" || activeBuildingModal === "cinema") && (
        <CinemaBuilding
          playerLevel={playerLevel}
          onRefreshState={fetchState}
          onSubmitDirectSkillSession={handleSubmitSkillSession}
          onClose={() => setActiveBuildingModal(null)}
        />
      )}

      {(activeBuildingModal === "banco_oakhaven" || activeBuildingModal === "banco") && (
                <BankBuilding
                  playerLevel={playerLevel}
                  skillLevel={state?.skill_summaries?.find((s) => s.domain === "work")?.level || 1}
                  totalGpEarned={state?.skill_summaries?.find((s) => s.domain === "work")?.total_gp_earned || 0}
                  walletGp={state?.wallet_gp || 0}
                  vaultGp={state?.vault_remaining_gp ?? state?.vault_gp ?? 0}
                  vaultCapGp={400000}
                  aegisShields={state?.aegis_shields || 1}
                  onRefreshState={fetchState}
                  onSubmitDirectSkillSession={handleSubmitSkillSession}
                  onClose={() => setActiveBuildingModal(null)}
                />
              )}

              {["ludoteca", "estudio_arte", "taller_ceramica"].includes(activeBuildingModal) && (() => {
                const domainKey =
                  activeBuildingModal === "ludoteca"
                    ? "gaming"
                    : activeBuildingModal === "estudio_arte"
                    ? "drawing"
                    : "ceramics";
                const resident = COZY_VILLAGE_RESIDENTS.find(
                  (r) => r.buildingId === activeBuildingModal
                );
                const buildingSessions = recentSessions.filter(
                  (s) => s.domain === domainKey
                );
                const skillSummary = state?.skill_summaries?.find(
                  (s) => s.domain === domainKey
                );

                return (
                  <BuildingInteriorShell
                    buildingId={activeBuildingModal}
                    buildingName={
                      activeBuildingModal === "ludoteca"
                        ? "Salón Recreativo & Ludoteca"
                        : activeBuildingModal === "estudio_arte"
                        ? "Estudio de Ilustración & Dibujo"
                        : "Taller de Alfarería & Cerámica"
                    }
                    domain={domainKey}
                    districtName="Distrito de Artes & Oficios"
                    icon={
                      activeBuildingModal === "ludoteca"
                        ? "🎮"
                        : activeBuildingModal === "estudio_arte"
                        ? "🎨"
                        : "🏺"
                    }
                    tagline="Espacio de práctica artesanal, presencia y forja de proyectos creativos"
                    playerLevel={playerLevel}
                    skillLevel={skillSummary?.level || 1}
                    totalGpEarned={skillSummary?.total_gp_earned || 0}
                    resident={resident}
                    sessionsCount={buildingSessions.length}
                    specificMetrics={[
                      { label: "Prácticas", value: buildingSessions.length, icon: "✨" },
                      {
                        label: "Tiempo Dedicado",
                        value: `${buildingSessions.reduce(
                          (acc, s) => acc + (s.duration_minutes || 0),
                          0
                        )} min`,
                        icon: "⏱️",
                      },
                    ]}
                    activeTab="info"
                    tabs={[
                      { id: "info", label: "Taller & Caballete" },
                      {
                        id: "history",
                        label: "Historial de Práctica",
                        badge: buildingSessions.length,
                      },
                    ]}
                    onTabChange={() => {}}
                    onClose={() => setActiveBuildingModal(null)}
                  >
                    <div className="space-y-4">
                      <div className="rounded-3xl border-3 border-[#3A2E2B] bg-[#FFFDF8] p-6 shadow-[0_4px_0_#3A2E2B] space-y-3">
                        <div className="flex items-center gap-3">
                          <span className="flex h-12 w-12 items-center justify-center rounded-2xl border-2 border-[#3A2E2B] bg-[#E7D69C] text-2xl shadow-[0_2px_0_#3A2E2B]">
                            {activeBuildingModal === "ludoteca"
                              ? "🎮"
                              : activeBuildingModal === "estudio_arte"
                              ? "🎨"
                              : "🏺"}
                          </span>
                          <div>
                            <h3 className="text-base font-black text-[#3A2E2B]">
                              Taller Artesanal Habilitado en el Santuario
                            </h3>
                            <p className="text-xs text-[#795548]">
                              Taller activo e integrado plenamente en el pueblo de Oakhaven.
                            </p>
                          </div>
                        </div>

                        <p className="text-xs text-[#5D4037] leading-relaxed">
                          {resident?.greetingQuote ||
                            "Cada sesión de práctica consciente fortalece tu calma y maestría."}
                        </p>

                        {resident?.microQuest && (
                          <div className="rounded-2xl border-2 border-[#3A2E2B] bg-[#EAF3ED] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div>
                              <span className="text-[10px] font-black uppercase text-[#314C3C] block">
                                Micro-Misión de Hoy
                              </span>
                              <p className="text-xs font-bold text-[#2A4331]">
                                {resident.microQuest.title}
                              </p>
                              <span className="text-[10px] text-[#5D4037]">
                                {resident.microQuest.description}
                              </span>
                            </div>

                            <CozyButton
                              variant="forest"
                              size="sm"
                              onClick={async () => {
                                triggerHaptic("success");
                                await handleSubmitSkillSession({
                                  action: "log_skill_session",
                                  domain: domainKey,
                                  duration_minutes:
                                    resident.microQuest.estimatedMinutes || 15,
                                  details: `Micro-Misión de ${resident.name}: ${resident.microQuest.title}`,
                                });
                                await fetchState();
                              }}
                            >
                              Completar ({resident.microQuest.estimatedMinutes} min)
                            </CozyButton>
                          </div>
                        )}
                      </div>
                    </div>
                  </BuildingInteriorShell>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* DIÁLOGO MODAL DE RESIDENTE (MODULAR CON MICRO-MISIÓN REAL) */}
      <ResidentModal
        resident={selectedResident}
        onClose={() => setSelectedResident(null)}
        onOpenBuilding={(buildingId) => setActiveBuildingModal(buildingId)}
        onSubmitSkillSession={handleSubmitSkillSession}
        domainSummary={
          selectedResident
            ? state?.skill_summaries?.find((s) => s.domain === selectedResident.domain)
            : undefined
        }
        recentSessions={recentSessions}
      />

      {/* CASA DE COMPAÑEROS (CENSO DE RESIDENTES & INVENTARIO HUMANO) */}
      <CompanionsModal
        isOpen={isCompanionsOpen}
        onClose={() => {
          setIsCompanionsOpen(false);
          setActiveTab(viewMode === "village_map" ? "village" : "home");
        }}
        onSelectResident={(resident) => setSelectedResident(resident)}
        onOpenBuilding={(buildingId) => setActiveBuildingModal(buildingId)}
        skillSummaries={state?.skill_summaries}
        recentSessions={recentSessions}
      />

      {/* ÁLBUM DE RECUERDOS Y POSTALES */}
      <VillageScrapbookModal
        isOpen={isScrapbookOpen}
        onClose={() => {
          setIsScrapbookOpen(false);
          setActiveTab(viewMode === "village_map" ? "village" : "home");
        }}
        playerLevel={playerLevel}
        booksCount={readingBooks.length}
        knittingProjectsCount={knittingProjects.length}
        rubikSolvesCount={state?.rubik_stats?.total_solves || 0}
        sessionsCount={recentSessions.length}
        streakDays={streakDays}
        walletGp={walletGp}
        vaultGp={vaultGp}
        rubikPb={state?.rubik_stats?.pb_seconds ?? null}
      />

      {/* AMBIENTACIÓN SONORA PROCEDURAL */}
      <CozySoundscapeModal
        isOpen={isSoundscapeOpen}
        onClose={() => setIsSoundscapeOpen(false)}
      />

      {/* DIARIO DE MISIONES VECINALES (ACCESIBLE DESDE BENTO Y MAPA) */}
      <VillageQuestsModal
        isOpen={isVillageQuestsOpen}
        onClose={() => {
          setIsVillageQuestsOpen(false);
          setActiveTab(viewMode === "village_map" ? "village" : "home");
        }}
        onOpenBuilding={(buildingId) => setActiveBuildingModal(buildingId)}
        onSubmitSkillSession={handleSubmitSkillSession}
        skillSummaries={state?.skill_summaries || []}
        recentSessions={recentSessions}
      />

      {/* CAPTURA RÁPIDA OMNI INTELIGENTE */}
      <CozyQuickCaptureModal
        isOpen={isQuickCaptureOpen}
        onClose={() => setIsQuickCaptureOpen(false)}
        onSuccess={fetchState}
      />

      {/* CENTRO DE DISPOSITIVOS: OAKHAVEN INK, WRIST/ATAJOS Y PORTABILIDAD */}
      <DeviceHubModal
        ownerId={state?.user?.id}
        isOpen={isDeviceHubOpen}
        onClose={() => setIsDeviceHubOpen(false)}
        walletGp={walletGp}
        vaultRemainingGp={vaultGp}
        vaultCapGp={state?.vault_cap_gp ?? 0}
        currentXp={currentXp}
        playerLevel={playerLevel}
        streakDays={streakDays}
        knittingProjects={knittingProjects}
        readingBooks={readingBooks}
        quests={quests}
        notesList={notesList}
      />

      {/* AI COMMAND CENTER & AUTOMATION CORE (INTEGRADO EN NAVEGACIÓN REAL) */}
      <CozyModal
        isOpen={isCommandCenterOpen}
        onClose={() => setIsCommandCenterOpen(false)}
        title="AI Command Center & Automation Core"
        subtitle="Especialistas deterministas, aprobaciones humanas, simulador de 10 reglas e interruptor de emergencia"
        maxWidth="2xl"
      >
        <AiCommandAutomationPanel
          automationContext={{
            dateBucket: new Date().toISOString().slice(0, 10),
            abandonedProjects: [],
            pendingCreativeProjects: knittingProjects
              .filter((p) => p.status === "in_progress")
              .map((p) => ({ id: p.id, name: p.name })),
            plannedMinutesToday: quests.length * 25,
            capacityMinutesToday: 150,
            studyMinutesToday: 0,
            budgetSpentRatioPct: 0,
          }}
        />
      </CozyModal>

      {/* COMMAND PALETTE GLOBAL (CTRL+K) */}
      <CozyCommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        actions={[
          {
            id: "open-atelier",
            label: "🧶 Abrir El Atelier & Filet Crochet Studio (Clara)",
            category: "Edificio",
            keywords: "crochet filet clara patron tejido",
            onSelect: () => setActiveBuildingModal("atelier"),
          },
          {
            id: "open-device-hub",
            label: "✍️ Abrir OakHaven Ink (S Pen), Wrist & Portabilidad",
            category: "Dispositivos",
            keywords: "ink s pen cuaderno wrist atajos ios exportar importar",
            onSelect: () => setIsDeviceHubOpen(true),
          },
          {
            id: "open-command-center",
            label: "🤖 Abrir AI Command Center & Automatizaciones",
            category: "Inteligencia",
            keywords: "ia agentes automatizaciones rowan reglas",
            onSelect: () => setIsCommandCenterOpen(true),
          },
          {
            id: "open-library",
            label: "📚 Abrir Biblioteca (Eldrin)",
            category: "Edificio",
            keywords: "libros lectura eldrin",
            onSelect: () => setActiveBuildingModal("library"),
          },
          {
            id: "open-office",
            label: "💼 Abrir Oficina (Aura)",
            category: "Edificio",
            keywords: "trabajo proyectos sprint aura",
            onSelect: () => setActiveBuildingModal("office"),
          },
          {
            id: "open-bank",
            label: "🏦 Abrir Banco de OakHaven (Silas)",
            category: "Finanzas",
            keywords: "banco silas finanzas presupuesto",
            onSelect: () => setActiveBuildingModal("bank"),
          },
          {
            id: "open-quick-capture",
            label: "⚡ Captura Rápida Omni",
            category: "Acción",
            keywords: "captura rapida nota habito",
            onSelect: () => setIsQuickCaptureOpen(true),
          },
        ]}
      />
    </div>
    </SessionIdentityProvider>
  );
}
