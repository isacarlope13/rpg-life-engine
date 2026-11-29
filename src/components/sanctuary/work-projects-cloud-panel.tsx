"use client";

import React, { useEffect, useRef, useState } from "react";
import { CozyButton } from "@/components/cozy/ui";
import { useSessionIdentity } from "@/lib/sanctuary/session-identity";
import { safeLocalStorage } from "@/lib/storage-safe";
import {
  createBrowserDomainController,
  type DomainSyncedEntity,
  type UniversalDomainSyncController,
} from "@/lib/sync/adapters/universal-domain-controller";

type ProjectPayload = {
  name: string;
  description: string;
  methodology: "none" | "scrum" | "kanban" | "lean";
  currentStage: string;
  status: "active" | "completed" | "on_hold" | "archived";
  dueDate?: string | null;
  progressPercent?: number;
};

type TaskPayload = {
  projectId: string;
  title: string;
  status: "todo" | "in_progress" | "done";
  priority: "low" | "medium" | "high";
  dueDate?: string | null;
  isCompleted?: boolean;
};

export function WorkProjectsCloudPanel() {
  const ownerId = useSessionIdentity();
  const projCtrlRef = useRef<UniversalDomainSyncController<ProjectPayload> | null>(null);
  const taskCtrlRef = useRef<UniversalDomainSyncController<TaskPayload> | null>(null);

  const [projects, setProjects] = useState<DomainSyncedEntity<ProjectPayload>[]>([]);
  const [trashProjects, setTrashProjects] = useState<DomainSyncedEntity<ProjectPayload>[]>([]);
  const [tasks, setTasks] = useState<DomainSyncedEntity<TaskPayload>[]>([]);
  const [trashTasks, setTrashTasks] = useState<DomainSyncedEntity<TaskPayload>[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [newProjName, setNewProjName] = useState("");
  const [newProjDue, setNewProjDue] = useState("");
  const [selectedProjId, setSelectedProjId] = useState<string>("");
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskPriority, setNewTaskPriority] = useState<"low" | "medium" | "high">("medium");

  const refreshViews = () => {
    if (projCtrlRef.current) {
      const act = projCtrlRef.current.listActive();
      setProjects(act);
      setTrashProjects(projCtrlRef.current.listTrash());
      if (!selectedProjId && act[0]) setSelectedProjId(act[0].clientId);
    }
    if (taskCtrlRef.current) {
      setTasks(taskCtrlRef.current.listActive());
      setTrashTasks(taskCtrlRef.current.listTrash());
    }
  };

  useEffect(() => {
    if (!ownerId) return;
    let cancelled = false;
    (async () => {
      const [pc, tc] = await Promise.all([
        createBrowserDomainController<ProjectPayload>(ownerId, "work_projects", safeLocalStorage),
        createBrowserDomainController<TaskPayload>(ownerId, "work_tasks", safeLocalStorage),
      ]);
      if (cancelled) return;
      projCtrlRef.current = pc;
      taskCtrlRef.current = tc;
      refreshViews();
      await Promise.all([pc.pullFromCloud(), tc.pullFromCloud()]);
      if (!cancelled) refreshViews();
    })();
    const onOnline = () => {
      void projCtrlRef.current?.flush().then(refreshViews);
      void taskCtrlRef.current?.flush().then(refreshViews);
    };
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      window.removeEventListener("online", onOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId]);

  if (!ownerId) {
    return (
      <div className="rounded-2xl border-2 border-[#3A2E2B]/30 bg-[#FAF6EE] p-4 text-xs font-bold text-[#5C4B3B]">
        Inicia sesión para gestionar tus Proyectos y Tareas sincronizados en la nube.
      </div>
    );
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    if (!projCtrlRef.current || !newProjName.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const cid = `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      await projCtrlRef.current.create(cid, {
        name: newProjName.trim(),
        description: "",
        methodology: "kanban",
        currentStage: "En progreso",
        status: "active",
        dueDate: newProjDue || null,
        progressPercent: 0,
      });
      setNewProjName("");
      setNewProjDue("");
      setSelectedProjId(cid);
      refreshViews();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "No se pudo crear el proyecto.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    if (!taskCtrlRef.current || !selectedProjId || !newTaskTitle.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const cid = `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      await taskCtrlRef.current.create(cid, {
        projectId: selectedProjId,
        title: newTaskTitle.trim(),
        status: "todo",
        priority: newTaskPriority,
        isCompleted: false,
      });
      setNewTaskTitle("");
      refreshViews();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "No se pudo crear la tarea.");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleArchive(proj: DomainSyncedEntity<ProjectPayload>) {
    if (!projCtrlRef.current) return;
    const nextStatus = proj.payload.status === "archived" ? "active" : "archived";
    await projCtrlRef.current.edit(proj.clientId, { status: nextStatus });
    refreshViews();
  }

  async function handleDeleteProject(proj: DomainSyncedEntity<ProjectPayload>) {
    if (!projCtrlRef.current) return;
    const activeLinked = tasks.filter((t) => t.payload.projectId === proj.clientId);
    if (activeLinked.length > 0) {
      setNotice(`No se puede eliminar "${proj.payload.name}": tiene ${activeLinked.length} tarea(s) activa(s). Elimina primero sus tareas.`);
      return;
    }
    setNotice(null);
    await projCtrlRef.current.softDelete(proj.clientId);
    refreshViews();
  }

  async function handleRestoreProject(clientId: string) {
    if (!projCtrlRef.current) return;
    await projCtrlRef.current.restore(clientId);
    refreshViews();
  }

  async function handleCycleTaskStatus(task: DomainSyncedEntity<TaskPayload>) {
    if (!taskCtrlRef.current) return;
    const next = task.payload.status === "todo" ? "in_progress" : task.payload.status === "in_progress" ? "done" : "todo";
    await taskCtrlRef.current.edit(task.clientId, { status: next, isCompleted: next === "done" });
    refreshViews();
  }

  async function handleDeleteTask(clientId: string) {
    if (!taskCtrlRef.current) return;
    await taskCtrlRef.current.softDelete(clientId);
    refreshViews();
  }

  async function handleRestoreTask(clientId: string) {
    if (!taskCtrlRef.current) return;
    await taskCtrlRef.current.restore(clientId);
    refreshViews();
  }

  return (
    <div className="space-y-4 rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 text-xs" data-testid="work-projects-cloud-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-black text-[#3A2E2B]">Proyectos y Tareas (Sincronización en Nube)</h4>
        <span className="rounded-full border border-[#3A2E2B]/30 bg-[#F4EEDC] px-2.5 py-0.5 text-[11px] font-bold">
          {projects.length} proyectos · {tasks.length} tareas · {trashProjects.length + trashTasks.length} en papelera
        </span>
      </div>

      {notice && (
        <div role="alert" className="rounded-xl border border-amber-500 bg-amber-50 px-3 py-2 font-bold text-amber-900">
          {notice}
        </div>
      )}

      <form onSubmit={handleCreateProject} className="flex flex-wrap gap-2">
        <input
          type="text"
          aria-label="Nombre del proyecto"
          placeholder="Nuevo proyecto real..."
          value={newProjName}
          onChange={(e) => setNewProjName(e.target.value)}
          className="flex-1 min-w-[160px] rounded-xl border-2 border-[#3A2E2B] bg-[#F4EEDC] px-3 py-1.5 font-bold"
        />
        <input
          type="date"
          aria-label="Fecha objetivo del proyecto"
          value={newProjDue}
          onChange={(e) => setNewProjDue(e.target.value)}
          className="rounded-xl border-2 border-[#3A2E2B] bg-[#F4EEDC] px-2 py-1.5 font-bold"
        />
        <CozyButton type="submit" size="sm" variant="forest" disabled={busy || !newProjName.trim()}>
          Crear proyecto
        </CozyButton>
      </form>

      <div className="space-y-2">
        {projects.map((p) => {
          const linked = tasks.filter((t) => t.payload.projectId === p.clientId);
          const done = linked.filter((t) => t.payload.status === "done").length;
          const pct = linked.length ? Math.round((done / linked.length) * 100) : (p.payload.progressPercent ?? 0);
          return (
            <div
              key={p.clientId}
              data-project-sync-state={p.syncState}
              className="rounded-xl border border-[#3A2E2B]/30 bg-[#FAF6EE] p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="text-[#3A2E2B]">{p.payload.name}</strong>{" "}
                  <span className="text-[10px] font-bold text-[#795548]">
                    [{p.payload.status}] · {pct}% · v{p.version} · {p.syncState === "SAVED_CLOUD" ? "Guardado en la nube" : p.syncState}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <CozyButton type="button" size="sm" variant="wood" onClick={() => setSelectedProjId(p.clientId)}>
                    Ver tareas ({linked.length})
                  </CozyButton>
                  <CozyButton type="button" size="sm" variant="wood" onClick={() => void handleToggleArchive(p)}>
                    {p.payload.status === "archived" ? "Desarchivar" : "Archivar"}
                  </CozyButton>
                  <CozyButton type="button" size="sm" variant="clay" onClick={() => void handleDeleteProject(p)}>
                    Eliminar
                  </CozyButton>
                </div>
              </div>
              {selectedProjId === p.clientId && (
                <div className="space-y-2 border-t border-[#3A2E2B]/15 pt-2">
                  <form onSubmit={handleCreateTask} className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      aria-label="Nueva tarea vinculada"
                      placeholder="Añadir tarea vinculada..."
                      value={newTaskTitle}
                      onChange={(e) => setNewTaskTitle(e.target.value)}
                      className="flex-1 min-w-[140px] rounded-lg border border-[#3A2E2B] bg-white px-2.5 py-1"
                    />
                    <select
                      aria-label="Prioridad de tarea"
                      value={newTaskPriority}
                      onChange={(e) => setNewTaskPriority(e.target.value as "low" | "medium" | "high")}
                      className="rounded-lg border border-[#3A2E2B] bg-white px-2 py-1"
                    >
                      <option value="low">Baja</option>
                      <option value="medium">Media</option>
                      <option value="high">Alta</option>
                    </select>
                    <CozyButton type="submit" size="sm" variant="forest" disabled={busy || !newTaskTitle.trim()}>
                      Añadir tarea
                    </CozyButton>
                  </form>
                  <ul className="space-y-1">
                    {linked.map((t) => (
                      <li
                        key={t.clientId}
                        data-task-sync-state={t.syncState}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#3A2E2B]/15 bg-white px-2.5 py-1"
                      >
                        <span>
                          <strong>{t.payload.title}</strong> ({t.payload.status} · {t.payload.priority})
                        </span>
                        <div className="flex gap-1.5">
                          <button type="button" className="underline font-bold" onClick={() => void handleCycleTaskStatus(t)}>
                            Cambiar estado
                          </button>
                          <button type="button" className="underline font-bold text-rose-700" onClick={() => void handleDeleteTask(t.clientId)}>
                            Eliminar
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {(trashProjects.length > 0 || trashTasks.length > 0) && (
        <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#F4EEDC] p-3 space-y-1.5">
          <p className="font-black text-[#3A2E2B]">Papelera de Proyectos y Tareas</p>
          {trashProjects.map((p) => (
            <div key={p.clientId} className="flex items-center justify-between">
              <span>Proyecto: {p.payload.name}</span>
              <button type="button" className="underline font-bold" onClick={() => void handleRestoreProject(p.clientId)}>
                Restaurar
              </button>
            </div>
          ))}
          {trashTasks.map((t) => (
            <div key={t.clientId} className="flex items-center justify-between">
              <span>Tarea: {t.payload.title}</span>
              <button type="button" className="underline font-bold" onClick={() => void handleRestoreTask(t.clientId)}>
                Restaurar
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
