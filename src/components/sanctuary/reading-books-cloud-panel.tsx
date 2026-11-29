"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { CozyButton } from "@/components/cozy/ui";
import { useSessionIdentity } from "@/lib/sanctuary/session-identity";
import { safeLocalStorage } from "@/lib/storage-safe";
import { detectDuplicateBooks } from "@/lib/sync/adapters/projects-library-adapters";
import {
  createBrowserDomainController,
  type DomainSyncedEntity,
  type UniversalDomainSyncController,
} from "@/lib/sync/adapters/universal-domain-controller";

type BookPayload = {
  title: string;
  author: string;
  category?: string;
  totalPages: number;
  pagesRead: number;
  status: "wishlist" | "reading" | "finished" | "archived";
  readingNotes: Array<{ id: string; text: string; page?: number; createdAt: string }>;
};

export function ReadingBooksCloudPanel({ onCloudMutated }: { onCloudMutated?: () => Promise<void> | void } = {}) {
  const ownerId = useSessionIdentity();
  const ctrlRef = useRef<UniversalDomainSyncController<BookPayload> | null>(null);
  const [books, setBooks] = useState<DomainSyncedEntity<BookPayload>[]>([]);
  const [trashBooks, setTrashBooks] = useState<DomainSyncedEntity<BookPayload>[]>([]);
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [totalPages, setTotalPages] = useState("250");
  const [noteByBook, setNoteByBook] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    if (!ctrlRef.current) return;
    setBooks(ctrlRef.current.listActive());
    setTrashBooks(ctrlRef.current.listTrash());
  };

  useEffect(() => {
    if (!ownerId) return;
    let cancelled = false;
    (async () => {
      const ctrl = await createBrowserDomainController<BookPayload>(ownerId, "reading_books", safeLocalStorage);
      if (cancelled) return;
      ctrlRef.current = ctrl;
      refresh();
      await ctrl.pullFromCloud();
      if (!cancelled) refresh();
    })();
    const onOnline = () => {
      void ctrlRef.current?.flush().then(refresh);
    };
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      window.removeEventListener("online", onOnline);
    };
  }, [ownerId]);

  const duplicates = useMemo(
    () => detectDuplicateBooks(books.map((b) => ({ clientId: b.clientId, title: b.payload.title, author: b.payload.author }))),
    [books]
  );

  if (!ownerId) {
    return (
      <div className="rounded-2xl border-2 border-[#3A2E2B]/30 bg-[#FAF6EE] p-4 text-xs font-bold text-[#5C4B3B]">
        Inicia sesión para gestionar tu Biblioteca sincronizada en la nube.
      </div>
    );
  }

  async function handleAddBook(e: React.FormEvent) {
    e.preventDefault();
    if (!ctrlRef.current || !title.trim()) return;
    setBusy(true);
    try {
      const cid = `book-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      await ctrlRef.current.create(cid, {
        title: title.trim(),
        author: author.trim(),
        category: "General",
        totalPages: Math.max(1, Number(totalPages) || 100),
        pagesRead: 0,
        status: "reading",
        readingNotes: [],
      });
      setTitle("");
      setAuthor("");
      refresh();
      await onCloudMutated?.();
    } finally {
      setBusy(false);
    }
  }

  async function handleAdvancePages(book: DomainSyncedEntity<BookPayload>, delta: number) {
    if (!ctrlRef.current) return;
    const nextPages = Math.min(book.payload.totalPages, Math.max(0, book.payload.pagesRead + delta));
    const nextStatus = nextPages >= book.payload.totalPages && book.payload.totalPages > 0 ? "finished" : book.payload.status;
    await ctrlRef.current.edit(book.clientId, { pagesRead: nextPages, status: nextStatus });
    refresh();
    await onCloudMutated?.();
  }

  async function handleAddNote(book: DomainSyncedEntity<BookPayload>) {
    const text = (noteByBook[book.clientId] ?? "").trim();
    if (!ctrlRef.current || !text) return;
    const nextNotes = [
      ...(book.payload.readingNotes ?? []),
      { id: `note-${Date.now()}`, text, page: book.payload.pagesRead, createdAt: new Date().toISOString() },
    ];
    await ctrlRef.current.edit(book.clientId, { readingNotes: nextNotes });
    setNoteByBook((prev) => ({ ...prev, [book.clientId]: "" }));
    refresh();
    await onCloudMutated?.();
  }

  async function handleToggleArchive(book: DomainSyncedEntity<BookPayload>) {
    if (!ctrlRef.current) return;
    const nextStatus = book.payload.status === "archived" ? "reading" : "archived";
    await ctrlRef.current.edit(book.clientId, { status: nextStatus });
    refresh();
    await onCloudMutated?.();
  }

  async function handleDelete(clientId: string) {
    if (!ctrlRef.current) return;
    await ctrlRef.current.softDelete(clientId);
    refresh();
    await onCloudMutated?.();
  }

  async function handleRestore(clientId: string) {
    if (!ctrlRef.current) return;
    await ctrlRef.current.restore(clientId);
    refresh();
    await onCloudMutated?.();
  }

  return (
    <div className="space-y-4 rounded-2xl border-2 border-[#3A2E2B] bg-[#FFFDF8] p-4 text-xs" data-testid="reading-books-cloud-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-black text-[#3A2E2B]">Biblioteca Personal (Sincronización en Nube)</h4>
        <span className="rounded-full border border-[#3A2E2B]/30 bg-[#F4EEDC] px-2.5 py-0.5 text-[11px] font-bold">
          {books.length} libros · {trashBooks.length} en papelera
        </span>
      </div>

      {duplicates.length > 0 && (
        <div role="status" className="rounded-xl border border-amber-500 bg-amber-50 px-3 py-2 font-bold text-amber-900">
          Duplicados detectados (sin fusión automática):{" "}
          {duplicates.map((d) => `"${d.title}" (${d.clientIds.length} registros)`).join(", ")}
        </div>
      )}

      <form onSubmit={handleAddBook} className="flex flex-wrap gap-2">
        <input
          type="text"
          aria-label="Título del libro"
          placeholder="Título del libro..."
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="flex-1 min-w-[140px] rounded-xl border-2 border-[#3A2E2B] bg-[#F4EEDC] px-3 py-1.5 font-bold"
        />
        <input
          type="text"
          aria-label="Autor del libro"
          placeholder="Autor..."
          value={author}
          onChange={(e) => setAuthor(e.target.value)}
          className="w-36 rounded-xl border-2 border-[#3A2E2B] bg-[#F4EEDC] px-3 py-1.5 font-bold"
        />
        <input
          type="number"
          min={1}
          aria-label="Total de páginas"
          value={totalPages}
          onChange={(e) => setTotalPages(e.target.value)}
          className="w-24 rounded-xl border-2 border-[#3A2E2B] bg-[#F4EEDC] px-2 py-1.5 font-bold"
        />
        <CozyButton type="submit" size="sm" variant="forest" disabled={busy || !title.trim()}>
          Registrar libro
        </CozyButton>
      </form>

      <div className="space-y-2">
        {books.map((b) => (
          <div
            key={b.clientId}
            data-book-sync-state={b.syncState}
            className="rounded-xl border border-[#3A2E2B]/30 bg-[#FAF6EE] p-3 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <strong>{b.payload.title}</strong> {b.payload.author ? `— ${b.payload.author}` : ""}{" "}
                <span className="text-[10px] font-bold text-[#795548]">
                  [{b.payload.status}] · {b.payload.pagesRead}/{b.payload.totalPages} págs · v{b.version} ·{" "}
                  {b.syncState === "SAVED_CLOUD" ? "Guardado en la nube" : b.syncState}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <CozyButton type="button" size="sm" variant="forest" onClick={() => void handleAdvancePages(b, 20)}>
                  +20 págs
                </CozyButton>
                <CozyButton type="button" size="sm" variant="wood" onClick={() => void handleToggleArchive(b)}>
                  {b.payload.status === "archived" ? "Desarchivar" : "Archivar"}
                </CozyButton>
                <CozyButton type="button" size="sm" variant="clay" onClick={() => void handleDelete(b.clientId)}>
                  Eliminar
                </CozyButton>
              </div>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                aria-label={`Nota para ${b.payload.title}`}
                placeholder="Añadir anotación de lectura..."
                value={noteByBook[b.clientId] ?? ""}
                onChange={(e) => setNoteByBook((prev) => ({ ...prev, [b.clientId]: e.target.value }))}
                className="flex-1 rounded-lg border border-[#3A2E2B]/40 bg-white px-2.5 py-1"
              />
              <button type="button" className="underline font-bold" onClick={() => void handleAddNote(b)}>
                Guardar nota ({(b.payload.readingNotes ?? []).length})
              </button>
            </div>
          </div>
        ))}
      </div>

      {trashBooks.length > 0 && (
        <div className="rounded-xl border border-[#3A2E2B]/25 bg-[#F4EEDC] p-3 space-y-1.5">
          <p className="font-black text-[#3A2E2B]">Papelera de Biblioteca</p>
          {trashBooks.map((b) => (
            <div key={b.clientId} className="flex items-center justify-between">
              <span>{b.payload.title}</span>
              <button type="button" className="underline font-bold" onClick={() => void handleRestore(b.clientId)}>
                Restaurar
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
