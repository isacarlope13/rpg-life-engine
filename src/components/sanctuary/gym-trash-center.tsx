"use client";

import { useEffect, useState } from "react";
import { TrashCenterPanel } from "@/components/cozy/trash-center-panel";
import type { GymSyncController, GymSyncSnapshot } from "@/lib/sync/adapters/gym-pilot";
import type { SyncRecordEnvelope } from "@/lib/sync/universal-sync-engine";

export function GymTrashCenter({ controller, snapshot, onSnapshot }: {
  controller: GymSyncController;
  snapshot: GymSyncSnapshot;
  onSnapshot: (snapshot: GymSyncSnapshot) => void;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"newest" | "oldest">("newest");
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string | null>(null);
  const [records, setRecords] = useState<SyncRecordEnvelope[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    const timer = setTimeout(() => {
      void controller.loadTrashPage({ query, sort, cursor, signal: request.signal })
        .then((page) => {
          if (request.signal.aborted) return;
          setRecords((previous) => {
            const distinct = new Map((cursor ? previous : []).map((record) => [record.clientId, record]));
            for (const record of page.records) distinct.set(record.clientId, record);
            return [...distinct.values()];
          });
          setNext(page.nextCursor);
        })
        .catch(() => {
          if (!request.signal.aborted) setError("Papelera remota no disponible. Puedes reintentar la consulta.");
        })
        .finally(() => {
          if (!request.signal.aborted) setLoading(false);
        });
    }, 200);
    return () => { clearTimeout(timer); request.abort(); };
  }, [controller, cursor, query, sort, revision]);

  function resetPage() {
    setLoading(true);
    setError("");
    setRecords([]);
    setNext(null);
    setCursor(undefined);
    setRevision((current) => current + 1);
  }

  return (
    <div className="space-y-2">
      <TrashCenterPanel
        remoteSearch={{
          query, sort,
          onQuery: (value) => { setQuery(value); resetPage(); },
          onSort: (value) => { setSort(value); resetPage(); },
        }}
        items={records.map((record) => ({
          ...record, kind: "gym_sets", state: "DELETED", lastAction: "DELETE",
          title: String(record.payload.exerciseName), deletedAt: record.deletedAt ?? null,
          archivedAt: null, purgedAt: null,
          dependencies: typeof record.payload.sessionId === "string" ? [record.payload.sessionId] : [],
        }))}
        syncStatusLabel={snapshot.label}
        onRestore={async (item) => {
          const result = await controller.restoreSet(item.clientId);
          onSnapshot(result);
          setRecords((previous) => previous.filter((record) => record.clientId !== item.clientId));
        }}
      />
      {loading && <p role="status">Cargando bajas...</p>}
      {error && <p role="alert">{error} <button type="button" onClick={resetPage} className="underline">Reintentar</button></p>}
      {next && !loading && !error && (
        <button type="button" className="underline" onClick={() => { setLoading(true); setCursor(next); }}>
          Cargar mas bajas
        </button>
      )}
    </div>
  );
}
