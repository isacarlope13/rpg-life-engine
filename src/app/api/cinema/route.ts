import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireShortcutUser } from "@/lib/request-auth";
import {
  applyUniversalSyncRecords,
  createSupabaseUniversalStore,
} from "@/lib/sync/server/universal-sync-server";
import type { CinemaEntry, CinemaEntryStatus, CinemaMediaKind } from "@/lib/sanctuary/cinema-store";

interface DbCinemaRow {
  id: string;
  title: string;
  kind: CinemaMediaKind;
  status: CinemaEntryStatus;
  rating: number | null;
  season: number | null;
  episode: number | null;
  favorite_song_or_scene: string | null;
  notes: string | null;
  watched_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapRowToEntry(row: DbCinemaRow): CinemaEntry {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    status: row.status,
    rating: row.rating ?? undefined,
    season: row.season ?? undefined,
    episode: row.episode ?? undefined,
    favoriteSongOrScene: row.favorite_song_or_scene ?? undefined,
    notes: row.notes || "",
    watchedAt: row.watched_at ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function GET(req: Request) {
  const authCtx = await requireShortcutUser(req);
  if (!authCtx.ok) return authCtx.response;
  const { userId, db, mode } = authCtx;

  if (mode !== "supabase" || !db) {
    return NextResponse.json({ success: true, synced: false, entries: [] });
  }

  const { data, error } = await db
    .from("cinema_entries")
    .select("*")
    .eq("user_id", userId)
    .is("deleted_at", null)
    .order("updated_at", { ascending: false })
    .limit(100);

  if (error) {
    return NextResponse.json({
      success: true,
      synced: false,
      entries: [],
      notice: "Tabla cinema_entries aún pendiente de ejecutar en Supabase.",
    });
  }

  return NextResponse.json({
    success: true,
    synced: true,
    entries: ((data as DbCinemaRow[]) || []).map(mapRowToEntry),
  });
}

export async function POST(req: Request) {
  const authCtx = await requireShortcutUser(req);
  if (!authCtx.ok) return authCtx.response;
  const { userId, db, mode } = authCtx;

  let body: Partial<CinemaEntry>;
  try {
    body = (await req.json()) as Partial<CinemaEntry>;
  } catch {
    return NextResponse.json({ success: false, error: "JSON inválido." }, { status: 400 });
  }

  const title = (body.title || "").trim();
  const kind = body.kind;
  const status: CinemaEntryStatus = body.status || "watchlist";
  if (!title || !kind || !["movie", "series", "musical"].includes(kind)) {
    return NextResponse.json({ success: false, error: "Título y tipo válido requeridos." }, { status: 400 });
  }

  if (mode !== "supabase" || !db) {
    return NextResponse.json({ success: true, synced: false });
  }

  const now = new Date().toISOString();
  const clientId = `cine-api-${randomUUID()}`;
  const store = createSupabaseUniversalStore(db);
  const syncRes = await applyUniversalSyncRecords(store, userId, "cinema_entries", [
    {
      clientId,
      ownerId: userId,
      domain: "cinema_entries",
      version: 1,
      updatedAt: now,
      payload: {
        title,
        kind,
        status,
        rating: body.rating ?? null,
        season: kind === "series" ? body.season ?? 1 : null,
        episode: kind === "series" ? body.episode ?? 0 : null,
        favoriteSongOrScene: body.favoriteSongOrScene || null,
        notes: (body.notes || "").trim(),
        watchedAt: status === "watched" || status === "favorite" ? body.watchedAt || now : null,
        isFavorite: status === "favorite",
      },
    },
  ]);

  if (!syncRes.applied.includes(clientId)) {
    return NextResponse.json({ success: true, synced: false });
  }

  const { data, error } = await db
    .from("cinema_entries")
    .select("*")
    .eq("user_id", userId)
    .eq("client_id", clientId)
    .maybeSingle();

  if (error || !data) {
    return NextResponse.json({ success: true, synced: false });
  }

  return NextResponse.json({
    success: true,
    synced: true,
    entry: mapRowToEntry(data as DbCinemaRow),
  });
}

export async function PATCH(req: Request) {
  const authCtx = await requireShortcutUser(req);
  if (!authCtx.ok) return authCtx.response;
  const { userId, db, mode } = authCtx;

  let body: { id?: string; status?: CinemaEntryStatus; season?: number; episode?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "JSON inválido." }, { status: 400 });
  }

  if (!body.id) {
    return NextResponse.json({ success: false, error: "id requerido." }, { status: 400 });
  }

  if (mode !== "supabase" || !db || body.id.startsWith("cine-")) {
    return NextResponse.json({ success: true, synced: false });
  }

  const { data: existing, error: selErr } = await db
    .from("cinema_entries")
    .select("*")
    .eq("id", body.id)
    .eq("user_id", userId)
    .maybeSingle();

  if (selErr || !existing) {
    return NextResponse.json({ success: true, synced: false });
  }

  const now = new Date().toISOString();
  const nextStatus = body.status ?? existing.status;
  const clientId = String(existing.client_id ?? existing.id);
  const expectedVersion = Math.max(1, Number(existing.version ?? 1));
  const store = createSupabaseUniversalStore(db);
  const syncRes = await applyUniversalSyncRecords(store, userId, "cinema_entries", [
    {
      clientId,
      ownerId: userId,
      domain: "cinema_entries",
      expectedVersion,
      version: expectedVersion + 1,
      updatedAt: now,
      payload: {
        title: existing.title,
        kind: existing.kind,
        status: nextStatus,
        rating: existing.rating ?? null,
        season: typeof body.season === "number" ? body.season : existing.season ?? null,
        episode: typeof body.episode === "number" ? body.episode : existing.episode ?? null,
        favoriteSongOrScene: existing.favorite_song_or_scene ?? null,
        notes: existing.notes ?? "",
        watchedAt: nextStatus === "watched" || nextStatus === "favorite" ? existing.watched_at || now : existing.watched_at ?? null,
        isFavorite: nextStatus === "favorite" || Boolean(existing.is_favorite),
      },
    },
  ]);

  return NextResponse.json({ success: true, synced: syncRes.applied.includes(clientId) });
}

export async function DELETE(req: Request) {
  const authCtx = await requireShortcutUser(req);
  if (!authCtx.ok) return authCtx.response;
  const { userId, db, mode } = authCtx;

  const url = new URL(req.url);
  const id = url.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ success: false, error: "id requerido." }, { status: 400 });
  }

  if (mode !== "supabase" || !db || id.startsWith("cine-")) {
    return NextResponse.json({ success: true, synced: false });
  }

  const { data: existing, error: selErr } = await db
    .from("cinema_entries")
    .select("*")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();

  if (selErr || !existing) {
    return NextResponse.json({ success: true, synced: false });
  }

  const now = new Date().toISOString();
  const clientId = String(existing.client_id ?? existing.id);
  const expectedVersion = Math.max(1, Number(existing.version ?? 1));
  const store = createSupabaseUniversalStore(db);
  const syncRes = await applyUniversalSyncRecords(store, userId, "cinema_entries", [
    {
      clientId,
      ownerId: userId,
      domain: "cinema_entries",
      expectedVersion,
      version: expectedVersion + 1,
      deletedAt: now,
      updatedAt: now,
      payload: {
        title: existing.title,
        kind: existing.kind,
        status: existing.status,
        rating: existing.rating ?? null,
        season: existing.season ?? null,
        episode: existing.episode ?? null,
        favoriteSongOrScene: existing.favorite_song_or_scene ?? null,
        notes: existing.notes ?? "",
        watchedAt: existing.watched_at ?? null,
        isFavorite: Boolean(existing.is_favorite),
      },
    },
  ]);

  return NextResponse.json({ success: true, synced: syncRes.applied.includes(clientId) });
}
