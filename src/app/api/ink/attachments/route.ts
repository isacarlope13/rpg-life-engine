import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { requireShortcutUser } from "@/lib/request-auth";

const BUCKET = "ink-attachments";
const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp", "application/pdf", "text/plain"]);

function safeSegment(raw: string, fallback: string) {
  const clean = raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  return clean.length > 0 ? clean : fallback;
}

function isOwnedPath(userId: string, storagePath: string): boolean {
  if (!storagePath || storagePath.includes("..") || storagePath.startsWith("/")) return false;
  return storagePath.startsWith(`${userId}/`);
}

export async function POST(req: Request) {
  const auth = await requireShortcutUser(req);
  if (!auth.ok) return auth.response;
  const { userId, db, mode } = auth;
  if (mode !== "supabase" || !db) {
    return NextResponse.json({ success: false, error: "Almacenamiento privado no disponible sin Supabase." }, { status: 503 });
  }

  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ success: false, error: "Formulario multipart inválido." }, { status: 400 });

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ success: false, error: "Archivo requerido." }, { status: 400 });
  }
  if (file.size <= 0 || file.size > MAX_BYTES) {
    return NextResponse.json({ success: false, error: "Tamaño de archivo fuera de rango (1B–10MB)." }, { status: 400 });
  }
  const mimeType = (file.type || "application/octet-stream").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_MIME.has(mimeType)) {
    return NextResponse.json({ success: false, error: `Tipo MIME no permitido: ${mimeType}` }, { status: 415 });
  }

  const notebookId = safeSegment(String(form.get("notebookId") ?? "notebook"), "notebook");
  const pageId = safeSegment(String(form.get("pageId") ?? "page"), "page");
  const fileName = safeSegment(file.name || "attachment.bin", "attachment.bin");
  const storagePath = `${userId}/${notebookId}/${pageId}/${Date.now()}-${fileName}`;

  const bytes = Buffer.from(await file.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const { error } = await db.storage.from(BUCKET).upload(storagePath, bytes, {
    contentType: mimeType,
    upsert: false,
  });
  if (error) {
    return NextResponse.json({ success: false, error: error.message || "Error subiendo adjunto." }, { status: 502 });
  }

  return NextResponse.json({
    success: true,
    bucket: BUCKET,
    path: storagePath,
    fileName,
    mimeType,
    sizeBytes: bytes.byteLength,
    sha256,
  }, { status: 201 });
}

export async function GET(req: Request) {
  const auth = await requireShortcutUser(req);
  if (!auth.ok) return auth.response;
  const { userId, db, mode } = auth;
  if (mode !== "supabase" || !db) {
    return NextResponse.json({ success: false, error: "Almacenamiento privado no disponible." }, { status: 503 });
  }

  const url = new URL(req.url);
  const storagePath = (url.searchParams.get("path") || "").trim();
  if (!isOwnedPath(userId, storagePath)) {
    return NextResponse.json({ success: false, error: "Acceso denegado a adjunto de otro propietario." }, { status: 403 });
  }

  const slashIdx = storagePath.lastIndexOf("/");
  const folder = slashIdx > 0 ? storagePath.slice(0, slashIdx) : "";
  const fileName = slashIdx > 0 ? storagePath.slice(slashIdx + 1) : storagePath;
  const { data: listed } = await db.storage.from(BUCKET).list(folder, { search: fileName, limit: 10 });
  if (!Array.isArray(listed) || !listed.some((item) => item.name === fileName)) {
    return NextResponse.json({ success: false, error: "Adjunto no encontrado." }, { status: 404 });
  }

  const { data, error } = await db.storage.from(BUCKET).download(storagePath);
  if (error || !data) {
    return NextResponse.json({ success: false, error: "Adjunto no encontrado." }, { status: 404 });
  }
  const bytes = Buffer.from(await data.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      "content-type": data.type || "application/octet-stream",
      "cache-control": "private, no-store",
      "x-oakhaven-sha256": sha256,
    },
  });
}

export async function DELETE(req: Request) {
  const auth = await requireShortcutUser(req);
  if (!auth.ok) return auth.response;
  const { userId, db, mode } = auth;
  if (mode !== "supabase" || !db) {
    return NextResponse.json({ success: false, error: "Almacenamiento privado no disponible." }, { status: 503 });
  }

  const url = new URL(req.url);
  const storagePath = (url.searchParams.get("path") || "").trim();
  if (!isOwnedPath(userId, storagePath)) {
    return NextResponse.json({ success: false, error: "No autorizado para eliminar este adjunto." }, { status: 403 });
  }

  const { data: activePages } = await db
    .from("ink_pages")
    .select("client_id, attachments")
    .eq("user_id", userId)
    .is("deleted_at", null);

  const referencedByPages = (activePages ?? [])
    .filter((row: { client_id?: string; attachments?: unknown }) => {
      const atts = Array.isArray(row.attachments) ? row.attachments : [];
      return atts.some((a) => (a as { path?: string })?.path === storagePath);
    })
    .map((row: { client_id?: string }) => String(row.client_id ?? ""));

  if (referencedByPages.length > 0) {
    return NextResponse.json(
      {
        success: false,
        code: "ATTACHMENT_REFERENCED",
        error: "El adjunto sigue referenciado por páginas históricas activas; no se elimina para evitar pérdida irreversible.",
        referencedByPages,
      },
      { status: 409 }
    );
  }

  const { error } = await db.storage.from(BUCKET).remove([storagePath]);
  if (error) {
    return NextResponse.json({ success: false, error: error.message || "Error eliminando adjunto." }, { status: 502 });
  }
  return NextResponse.json({ success: true, deletedPath: storagePath });
}
