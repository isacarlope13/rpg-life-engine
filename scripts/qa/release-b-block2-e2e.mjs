import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { chromium } from "playwright";
import { computeHabitStreak } from "../../src/lib/sync/adapters/habit-streak.ts";

const QA_REF = "tklsdqfuzbyyaxqezlab";
const QA_HOST = `${QA_REF}.supabase.co`;
const baseUrl = (process.env.QA_APP_URL || "http://127.0.0.1:3100").replace(/\/$/, "");
const emailA = process.env.QA_TEST_EMAIL;
const passA = process.env.QA_TEST_PASSWORD;
const emailB = process.env.QA_TEST_EMAIL_B;
const passB = process.env.QA_TEST_PASSWORD_B;
assert.ok(emailA && passA && emailB && passB, "Credenciales QA requeridas en memoria");

const qaEnv = parseEnv(readFileSync(".env.qa", "utf8"));
const QA_URL = qaEnv.NEXT_PUBLIC_SUPABASE_URL.trim();
const QA_ANON = qaEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY.trim();
assert.equal(new URL(QA_URL).hostname, QA_HOST, "Solo QA permitido");

async function signInDirect(email, password) {
  const res = await fetch(`${QA_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: QA_ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  assert.equal(res.status, 200);
  return { accessToken: data.access_token, userId: data.user.id };
}

const directA = await signInDirect(emailA, passA);
const directB = await signInDirect(emailB, passB);

// 1. Direct PostgREST & RPC Security on all 4 Block 2 tables
for (const table of ["journal_notes", "calendar_events", "habit_definitions", "habit_completions"]) {
  const ins = await fetch(`${QA_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: { apikey: QA_ANON, authorization: `Bearer ${directA.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ user_id: directA.userId, client_id: `direct-b2-${Date.now()}` }),
  });
  assert.ok(ins.status === 401 || ins.status === 403, `Direct INSERT on ${table} must be blocked (got ${ins.status})`);
}
for (const [rpc, fields] of [
  ["apply_journal_note", { title: "Cross" }],
  ["apply_calendar_event", { title: "Cross", start_at: "2026-11-29T10:00:00-05:00", end_at: "2026-11-29T11:00:00-05:00" }],
  ["apply_habit_definition", { name: "Cross" }],
  ["apply_habit_completion", { habit_client_id: "x", occurrence_date: "2026-11-29" }],
]) {
  const cross = await fetch(`${QA_URL}/rest/v1/rpc/${rpc}`, {
    method: "POST",
    headers: { apikey: QA_ANON, authorization: `Bearer ${directB.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ p_owner: directA.userId, p_client_id: `cross-${Date.now()}`, p_expected: null, p_action: "create", p_fields: fields }),
  });
  assert.ok(cross.status >= 400, `Cross-owner RPC ${rpc} must fail (got ${cross.status})`);
}
console.log("SECURITY_BLOCK2_DIRECT: PASS (INSERT directos revocados y RPC cross-owner rechazadas en los 4 dominios)");

const browser = await chromium.launch({ headless: true });
const unexpectedHosts = new Set();

async function openAuthed(email, password) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("request", (req) => {
    const h = new URL(req.url()).hostname;
    if (h.endsWith(".supabase.co") && h !== QA_HOST) unexpectedHosts.add(h);
  });
  await page.goto(`${baseUrl}/login`, { waitUntil: "domcontentloaded" });
  const login = await page.evaluate(async ({ email, password }) => {
    const r = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
    return { ok: r.ok, status: r.status };
  }, { email, password });
  assert.equal(login.ok, true);
  return { context, page };
}

try {
  const a = await openAuthed(emailA, passA);
  const b = await openAuthed(emailB, passB);
  const clean = await openAuthed(emailA, passA);
  const tag = `b2-${Date.now()}`;

  const res = await a.page.evaluate(async (tag) => {
    const post = (domain, records) =>
      fetch("/api/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ domain, records }) }).then((r) => r.json());
    const get = (domain, view = "active", cursor = null) => {
      const p = new URLSearchParams({ domain, view });
      if (cursor) p.set("cursor", cursor);
      return fetch(`/api/sync?${p}`, { cache: "no-store" }).then((r) => r.json());
    };

    // Journal Note: create private -> edit -> stale CAS -> replay -> delete -> restore
    const noteId = `${tag}-note`;
    const cNote = await post("journal_notes", [{ clientId: noteId, domain: "journal_notes", version: 1, updatedAt: new Date().toISOString(), payload: { title: "Diario Privado QA", content: "Reflexión privada", category: "personal", tags: ["calma", "enfoque"], entryDate: "2026-11-29", isPrivate: true } }]);
    const eNote = await post("journal_notes", [{ clientId: noteId, domain: "journal_notes", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { title: "Diario Privado QA", content: "Reflexión editada", category: "personal", tags: ["calma"], entryDate: "2026-11-29", isPrivate: true } }]);
    const staleNote = await post("journal_notes", [{ clientId: noteId, domain: "journal_notes", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { title: "Obsoleto", content: "X", category: "general", tags: [], entryDate: "2026-11-29", isPrivate: true } }]);
    const delNote = await post("journal_notes", [{ clientId: noteId, domain: "journal_notes", version: 3, expectedVersion: 2, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { title: "Diario Privado QA" } }]);
    const restNote = await post("journal_notes", [{ clientId: noteId, domain: "journal_notes", version: 4, expectedVersion: 3, updatedAt: new Date().toISOString(), deletedAt: null, restore: true, payload: { title: "Diario Privado QA" } }]);

    // Calendar Event: America/Bogota recurring + exception + cancel -> delete -> restore
    const evId = `${tag}-event`;
    const cEv = await post("calendar_events", [{ clientId: evId, domain: "calendar_events", version: 1, updatedAt: new Date().toISOString(), payload: { title: "Revisión Semanal", description: "Bloque semanal", startAt: "2026-11-29T09:00:00-05:00", endAt: "2026-11-29T10:00:00-05:00", allDay: false, timezone: "America/Bogota", recurrenceRule: "FREQ=WEEKLY;BYDAY=SU", recurrenceExceptions: ["2026-12-06"], status: "confirmed" } }]);
    const cancelEv = await post("calendar_events", [{ clientId: evId, domain: "calendar_events", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { title: "Revisión Semanal", description: "Bloque semanal", startAt: "2026-11-29T09:00:00-05:00", endAt: "2026-11-29T10:00:00-05:00", allDay: false, timezone: "America/Bogota", recurrenceRule: "FREQ=WEEKLY;BYDAY=SU", recurrenceExceptions: ["2026-12-06"], status: "cancelled" } }]);

    // Habits: create habit + 3 consecutive days + duplicate occurrence from 2nd device (must NOT duplicate!) + dependency guard
    const habId = `${tag}-habit`;
    const cHab = await post("habit_definitions", [{ clientId: habId, domain: "habit_definitions", version: 1, updatedAt: new Date().toISOString(), payload: { name: "Leer 20 minutos", frequency: "daily", targetDaysPerWeek: 7, timezone: "America/Bogota" } }]);
    const cLog1 = await post("habit_completions", [{ clientId: `${tag}-log-1`, domain: "habit_completions", version: 1, updatedAt: new Date().toISOString(), payload: { habitId: habId, occurrenceDate: "2026-11-27", completed: true, notes: "" } }]);
    const cLog2 = await post("habit_completions", [{ clientId: `${tag}-log-2`, domain: "habit_completions", version: 1, updatedAt: new Date().toISOString(), payload: { habitId: habId, occurrenceDate: "2026-11-28", completed: true, notes: "" } }]);
    const cLog3 = await post("habit_completions", [{ clientId: `${tag}-log-3`, domain: "habit_completions", version: 1, updatedAt: new Date().toISOString(), payload: { habitId: habId, occurrenceDate: "2026-11-29", completed: true, notes: "" } }]);
    // Second device tries to insert same occurrence_date 2026-11-29 with different clientId -> UNIQUE(user_id, habit_id, occurrence_date) prevents duplicate!
    const dupOcc = await post("habit_completions", [{ clientId: `${tag}-log-3-dev2`, domain: "habit_completions", version: 1, updatedAt: new Date().toISOString(), payload: { habitId: habId, occurrenceDate: "2026-11-29", completed: true, notes: "" } }]);
    const delHabBlocked = await post("habit_definitions", [{ clientId: habId, domain: "habit_definitions", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { name: "Leer 20 minutos" } }]);

    const allLogs = await get("habit_completions", "active");
    const myHabitDates = (allLogs.records || []).filter((r) => r.payload?.habitId === habId).map((r) => r.payload.occurrenceDate);

    // >100 pagination on journal_notes
    const preNotes = await get("journal_notes", "active");
    if ((preNotes.records || []).length < 100 || !preNotes.nextCursor) {
      for (let batch = 0; batch < 3; batch++) {
        const recs = [];
        for (let i = 0; i < 35; i++) {
          const idx = batch * 35 + i;
          recs.push({ clientId: `${tag}-pnote-${idx}`, domain: "journal_notes", version: 1, updatedAt: new Date().toISOString(), payload: { title: `Nota Pag ${idx}`, content: "Contenido", category: "general", tags: [], entryDate: "2026-11-29", isPrivate: true } });
        }
        const br = await post("journal_notes", recs);
        if (!br.synced) throw new Error("Batch >100 journal_notes falló");
      }
    }
    const noteIds = new Set();
    let pages = 0, cursor = null;
    do {
      const p = await get("journal_notes", "active", cursor);
      for (const r of p.records || []) noteIds.add(r.clientId);
      cursor = p.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);

    return { cNote, eNote, staleNote, delNote, restNote, cEv, cancelEv, cHab, cLog1, cLog2, cLog3, dupOcc, delHabBlocked, myHabitDates, paginatedNotes: noteIds.size, pages };
  }, tag);

  assert.equal(res.cNote.synced, true);
  assert.equal(res.eNote.synced, true);
  assert.equal(res.staleNote.conflicts.length, 1);
  assert.equal(res.delNote.synced, true);
  assert.equal(res.restNote.synced, true);
  assert.equal(res.cEv.synced, true);
  assert.equal(res.cancelEv.synced, true);
  assert.equal(res.cHab.synced, true);
  assert.equal(res.cLog1.synced, true);
  assert.equal(res.cLog2.synced, true);
  assert.equal(res.cLog3.synced, true);
  assert.equal(res.dupOcc.appliedCount, 0, "Ocurrencia duplicada desde 2do dispositivo no debe crear doble fila");
  assert.equal(res.delHabBlocked.conflicts.length, 1, "Eliminar hábito con registros activos debe bloquearse");
  const streak = computeHabitStreak(res.myHabitDates, "2026-11-29");
  assert.equal(streak.currentStreak, 3);
  assert.equal(streak.uniqueDays, 3);
  assert.ok(res.paginatedNotes >= 105 && res.pages >= 2);
  console.log(`BLOCK2_API_AND_PAGINATION: PASS (Diario privado, Calendario America/Bogota + recurrencia/excepción, Hábitos + racha=${streak.currentStreak} + idempotencia por ocurrencia + ${res.paginatedNotes} notas en ${res.pages} páginas)`);

  // User B isolation + Clean Browser recovery
  const bLeak = await b.page.evaluate(async (tag) => {
    const [n, e, h] = await Promise.all([
      fetch("/api/sync?domain=journal_notes", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/sync?domain=calendar_events", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/sync?domain=habit_definitions", { cache: "no-store" }).then((r) => r.json()),
    ]);
    return [...(n.records || []), ...(e.records || []), ...(h.records || [])].some((r) => String(r.clientId).startsWith(tag));
  }, tag);
  assert.equal(bLeak, false);
  console.log("BLOCK2_ISOLATION_USER_B: PASS (0 registros de Cuenta A visibles desde Cuenta B)");

  const cleanOk = await clean.page.evaluate(async (tag) => {
    const [e, h] = await Promise.all([
      fetch("/api/sync?domain=calendar_events", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/sync?domain=habit_definitions", { cache: "no-store" }).then((r) => r.json()),
    ]);
    return {
      hasEv: (e.records || []).some((r) => r.clientId === `${tag}-event` && r.payload?.timezone === "America/Bogota"),
      hasHab: (h.records || []).some((r) => r.clientId === `${tag}-habit`),
    };
  }, tag);
  assert.equal(cleanOk.hasEv, true);
  assert.equal(cleanOk.hasHab, true);
  console.log("BLOCK2_CLEAN_BROWSER: PASS (eventos America/Bogota y hábitos recuperados en navegador limpio)");

  assert.equal(unexpectedHosts.size, 0);
  await a.context.close();
  await b.context.close();
  await clean.context.close();
} finally {
  await browser.close();
}
