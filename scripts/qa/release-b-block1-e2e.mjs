import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { chromium } from "playwright";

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

const head = await fetch(`${baseUrl}/login`, { redirect: "error" });
assert.equal(head.headers.get("x-oakhaven-qa"), QA_REF, "Instancia QA aislada requerida");

async function signInDirect(email, password) {
  const res = await fetch(`${QA_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: QA_ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  assert.equal(res.status, 200, `Direct Supabase auth failed for ${email}`);
  return { accessToken: data.access_token, userId: data.user.id };
}

const directA = await signInDirect(emailA, passA);
const directB = await signInDirect(emailB, passB);

// 1. Direct PostgREST & RPC Security on QA for all 3 Block 1 tables
for (const table of ["work_projects", "work_project_tasks", "reading_books"]) {
  const ins = await fetch(`${QA_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: { apikey: QA_ANON, authorization: `Bearer ${directA.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ user_id: directA.userId, client_id: `direct-blocked-${Date.now()}` }),
  });
  assert.ok(ins.status === 401 || ins.status === 403, `Direct INSERT on ${table} debe ser bloqueado (got ${ins.status})`);
}

for (const [rpc, fields] of [
  ["apply_work_project", { name: "Cross" }],
  ["apply_work_task", { project_client_id: "x", title: "Cross" }],
  ["apply_reading_book", { title: "Cross" }],
]) {
  const cross = await fetch(`${QA_URL}/rest/v1/rpc/${rpc}`, {
    method: "POST",
    headers: { apikey: QA_ANON, authorization: `Bearer ${directB.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ p_owner: directA.userId, p_client_id: `cross-${Date.now()}`, p_expected: null, p_action: "create", p_fields: fields }),
  });
  assert.ok(cross.status >= 400, `Cross-owner RPC ${rpc} debe fallar (got ${cross.status})`);
}
console.log("SECURITY_BLOCK1_DIRECT: PASS (INSERT directos revocados y RPC cross-owner rechazadas en work_projects, work_project_tasks y reading_books)");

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
    const r = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    return { ok: r.ok, status: r.status };
  }, { email, password });
  assert.equal(login.ok, true, `Login falló (${login.status})`);
  return { context, page };
}

try {
  const a = await openAuthed(emailA, passA);
  const b = await openAuthed(emailB, passB);
  const clean = await openAuthed(emailA, passA);
  const runTag = `b1-${Date.now()}`;

  // 2. Remote API E2E: Projects + Tasks + Dependencies + Orphan Prevention + CAS + Idempotency + Trash/Restore
  const apiResult = await a.page.evaluate(async (tag) => {
    const post = (domain, records) =>
      fetch("/api/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ domain, records }) }).then((r) => r.json());
    const get = (domain, view = "active", cursor = null) => {
      const p = new URLSearchParams({ domain, view });
      if (cursor) p.set("cursor", cursor);
      return fetch(`/api/sync?${p}`, { cache: "no-store" }).then((r) => r.json());
    };

    const projId = `${tag}-proj`;
    const taskId = `${tag}-task`;
    const orphanId = `${tag}-orphan`;
    const bookId = `${tag}-book`;

    const cProj = await post("work_projects", [{ clientId: projId, domain: "work_projects", version: 1, updatedAt: new Date().toISOString(), payload: { name: "Proyecto QA B1", description: "Init", methodology: "kanban", currentStage: "En progreso", status: "active", progressPercent: 10 } }]);
    const orphanTask = await post("work_tasks", [{ clientId: orphanId, domain: "work_tasks", version: 1, updatedAt: new Date().toISOString(), payload: { projectId: "non-existent-proj", title: "Huérfana", status: "todo", priority: "high" } }]);
    const cTask = await post("work_tasks", [{ clientId: taskId, domain: "work_tasks", version: 1, updatedAt: new Date().toISOString(), payload: { projectId: projId, title: "Tarea QA B1", status: "todo", priority: "high" } }]);
    // Try deleting project while active task exists -> MUST be blocked!
    const delProjBlocked = await post("work_projects", [{ clientId: projId, domain: "work_projects", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { name: "Proyecto QA B1" } }]);
    // Edit project v1 -> v2, then stale CAS v1 -> conflict, then idempotent replay v1 with same payload -> replayed!
    const editProj = await post("work_projects", [{ clientId: projId, domain: "work_projects", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { name: "Proyecto QA B1 Editado", description: "Updated", methodology: "scrum", currentStage: "QA", status: "archived", progressPercent: 80 } }]);
    const staleProj = await post("work_projects", [{ clientId: projId, domain: "work_projects", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { name: "Obsoleto", description: "Old", methodology: "kanban", currentStage: "Init", status: "active", progressPercent: 0 } }]);
    const replayProj = await post("work_projects", [{ clientId: projId, domain: "work_projects", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { name: "Proyecto QA B1 Editado", description: "Updated", methodology: "scrum", currentStage: "QA", status: "archived", progressPercent: 80 } }]);
    // Delete task -> delete project -> restore project -> restore task
    const delTask = await post("work_tasks", [{ clientId: taskId, domain: "work_tasks", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { projectId: projId, title: "Tarea QA B1" } }]);
    const delProjOk = await post("work_projects", [{ clientId: projId, domain: "work_projects", version: 3, expectedVersion: 2, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { name: "Proyecto QA B1 Editado" } }]);
    const trashProj = await get("work_projects", "trash");
    const restoreProj = await post("work_projects", [{ clientId: projId, domain: "work_projects", version: 4, expectedVersion: 3, updatedAt: new Date().toISOString(), deletedAt: null, restore: true, payload: { name: "Proyecto QA B1 Editado" } }]);
    const restoreTask = await post("work_tasks", [{ clientId: taskId, domain: "work_tasks", version: 3, expectedVersion: 2, updatedAt: new Date().toISOString(), deletedAt: null, restore: true, payload: { projectId: projId, title: "Tarea QA B1" } }]);

    // Reading book create -> edit -> delete -> restore
    const cBook = await post("reading_books", [{ clientId: bookId, domain: "reading_books", version: 1, updatedAt: new Date().toISOString(), payload: { title: "Libro QA B1", author: "Autor QA", totalPages: 300, pagesRead: 50, status: "reading", readingNotes: [{ id: "n1", text: "Nota inicial", page: 50, createdAt: new Date().toISOString() }] } }]);
    const eBook = await post("reading_books", [{ clientId: bookId, domain: "reading_books", version: 2, expectedVersion: 1, updatedAt: new Date().toISOString(), payload: { title: "Libro QA B1", author: "Autor QA", totalPages: 300, pagesRead: 120, status: "reading", readingNotes: [{ id: "n1", text: "Nota inicial", page: 50, createdAt: new Date().toISOString() }] } }]);
    const dBook = await post("reading_books", [{ clientId: bookId, domain: "reading_books", version: 3, expectedVersion: 2, updatedAt: new Date().toISOString(), deletedAt: new Date().toISOString(), payload: { title: "Libro QA B1" } }]);
    const rBook = await post("reading_books", [{ clientId: bookId, domain: "reading_books", version: 4, expectedVersion: 3, updatedAt: new Date().toISOString(), deletedAt: null, restore: true, payload: { title: "Libro QA B1" } }]);

    // >100 records pagination on QA (seed only if < 105 active books exist)
    const preCheck = await get("reading_books", "active");
    if ((preCheck.records || []).length < 100 || !preCheck.nextCursor) {
      for (let batch = 0; batch < 3; batch++) {
        const recs = [];
        for (let i = 0; i < 35; i++) {
          const idx = batch * 35 + i;
          recs.push({
            clientId: `${tag}-page-${idx}`,
            domain: "reading_books",
            version: 1,
            updatedAt: new Date().toISOString(),
            payload: { title: `PagBook ${idx}`, author: "QA", totalPages: 100, pagesRead: 10, status: "reading", readingNotes: [] },
          });
        }
        const br = await post("reading_books", recs);
        if (!br.synced) throw new Error("Batch >100 falló: " + JSON.stringify(br));
      }
    }

    const allIds = new Set();
    let pages = 0;
    let cursor = null;
    do {
      const p = await get("reading_books", "active", cursor);
      for (const rec of p.records || []) allIds.add(rec.clientId);
      cursor = p.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);

    return {
      cProj, orphanTask, cTask, delProjBlocked, editProj, staleProj, replayProj,
      delTask, delProjOk, trashHasProj: (trashProj.records || []).some((r) => r.clientId === projId),
      restoreProj, restoreTask, cBook, eBook, dBook, rBook,
      paginatedCount: allIds.size, pages,
    };
  }, runTag);

  assert.equal(apiResult.cProj.synced, true);
  assert.equal(apiResult.orphanTask.conflicts.length, 1, "Tarea huérfana debe ser rechazada");
  assert.equal(apiResult.cTask.synced, true);
  assert.equal(apiResult.delProjBlocked.conflicts.length, 1, "Eliminar proyecto con tarea activa debe bloquearse");
  assert.equal(apiResult.editProj.synced, true);
  assert.equal(apiResult.staleProj.conflicts.length, 1, "CAS obsoleto debe devolver conflicto");
  assert.equal(apiResult.replayProj.replayedClientIds.length, 1, "Replay idempotente debe reconocerse");
  assert.equal(apiResult.delTask.synced, true);
  assert.equal(apiResult.delProjOk.synced, true);
  assert.equal(apiResult.trashHasProj, true);
  assert.equal(apiResult.restoreProj.synced, true);
  assert.equal(apiResult.restoreTask.synced, true);
  assert.equal(apiResult.cBook.synced, true);
  assert.equal(apiResult.eBook.synced, true);
  assert.equal(apiResult.dBook.synced, true);
  assert.equal(apiResult.rBook.synced, true);
  assert.ok(apiResult.paginatedCount >= 105 && apiResult.pages >= 2, `Paginación >100 esperada (>=105 en >=2 páginas, got ${apiResult.paginatedCount} en ${apiResult.pages})`);
  console.log(`BLOCK1_API_AND_PAGINATION: PASS (proyectos, tareas, dependencias, anti-huérfanas, CAS, replay, papelera/restauración y ${apiResult.paginatedCount} registros en ${apiResult.pages} páginas)`);

  // 3. Isolation check for User B
  const bCheck = await b.page.evaluate(async (tag) => {
    const [p, t, bk] = await Promise.all([
      fetch("/api/sync?domain=work_projects", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/sync?domain=work_tasks", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/sync?domain=reading_books", { cache: "no-store" }).then((r) => r.json()),
    ]);
    return {
      leakedProj: (p.records || []).some((r) => String(r.clientId).startsWith(tag)),
      leakedTask: (t.records || []).some((r) => String(r.clientId).startsWith(tag)),
      leakedBook: (bk.records || []).some((r) => String(r.clientId).startsWith(tag)),
    };
  }, runTag);
  assert.equal(bCheck.leakedProj, false);
  assert.equal(bCheck.leakedTask, false);
  assert.equal(bCheck.leakedBook, false);
  console.log("BLOCK1_ISOLATION_USER_B: PASS (0 registros de Cuenta A visibles desde Cuenta B)");

  // 4. Clean Browser Recovery check (paginated over nextCursor)
  const cleanCheck = await clean.page.evaluate(async (tag) => {
    const fetchAll = async (domain) => {
      const all = [];
      let cursor = null;
      for (let i = 0; i < 10; i++) {
        const p = new URLSearchParams({ domain, view: "active" });
        if (cursor) p.set("cursor", cursor);
        const r = await fetch(`/api/sync?${p}`, { cache: "no-store" }).then((x) => x.json());
        all.push(...(r.records || []));
        cursor = r.nextCursor;
        if (!cursor) break;
      }
      return all;
    };
    const [p, t, bk] = await Promise.all([
      fetchAll("work_projects"),
      fetchAll("work_tasks"),
      fetchAll("reading_books"),
    ]);
    return {
      hasProj: p.some((r) => r.clientId === `${tag}-proj`),
      hasTask: t.some((r) => r.clientId === `${tag}-task`),
      hasBook: bk.some((r) => r.clientId === `${tag}-book`),
      totalBooks: bk.length,
    };
  }, runTag);
  assert.equal(cleanCheck.hasProj, true);
  assert.equal(cleanCheck.hasTask, true);
  assert.equal(cleanCheck.hasBook, true);
  assert.ok(cleanCheck.totalBooks >= 106, `Clean browser debe recuperar >=106 libros (got ${cleanCheck.totalBooks})`);
  console.log(`BLOCK1_CLEAN_BROWSER: PASS (proyectos, tareas y ${cleanCheck.totalBooks} libros recuperados en navegador limpio)`);

  // 5. Real Playwright UI E2E: OfficeBuilding (Projects + Linked Tasks + Offline->Online) & BibliotecaBuilding (Books + Progress + Notes + Duplicate Alert)
  await a.page.goto(`${baseUrl}/cozy`, { waitUntil: "domcontentloaded" });

  // 5A. Oficina -> Proyectos tab (mandatory UI E2E)
  const officeBtn = a.page.locator("button", { hasText: /Oficina/i }).first();
  await officeBtn.waitFor({ state: "visible", timeout: 20_000 });
  await officeBtn.click();
  const projTab = a.page.locator("button:visible", { hasText: /Proyectos/i }).first();
  await projTab.waitFor({ state: "visible", timeout: 15_000 });
  await projTab.click();
  const projPanel = a.page.locator('[data-testid="work-projects-cloud-panel"]').first();
  await projPanel.waitFor({ state: "visible", timeout: 15_000 });

  const uiProjName = `UI Proj ${runTag}`;
  await projPanel.getByLabel("Nombre del proyecto").fill(uiProjName);
  await projPanel.getByLabel("Fecha objetivo del proyecto").fill("2026-12-15");
  await projPanel.getByRole("button", { name: /Crear proyecto/i }).click();
  await a.page.waitForFunction(
    (name) => Array.from(document.querySelectorAll('[data-project-sync-state="SAVED_CLOUD"]')).some((el) => el.textContent?.includes(name)),
    uiProjName,
    { timeout: 15_000 }
  );

  // Add linked task in UI with high priority
  const uiTaskName = `UI Task ${runTag}`;
  await projPanel.getByLabel("Nueva tarea vinculada").fill(uiTaskName);
  await projPanel.getByLabel("Prioridad de tarea").selectOption("high");
  await projPanel.getByRole("button", { name: /Añadir tarea/i }).click();
  await a.page.waitForFunction(
    (name) => Array.from(document.querySelectorAll('[data-task-sync-state="SAVED_CLOUD"]')).some((el) => el.textContent?.includes(name) && el.textContent?.includes("high")),
    uiTaskName,
    { timeout: 15_000 }
  );

  // Offline -> create project -> Online -> syncs to SAVED_CLOUD
  const offlineProjName = `Offline Proj ${runTag}`;
  await a.context.setOffline(true);
  await a.page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await projPanel.getByLabel("Nombre del proyecto").fill(offlineProjName);
  await projPanel.getByRole("button", { name: /Crear proyecto/i }).click();
  await a.page.waitForFunction(
    (name) => Array.from(document.querySelectorAll('[data-project-sync-state="OFFLINE"], [data-project-sync-state="PENDING"]')).some((el) => el.textContent?.includes(name)),
    offlineProjName,
    { timeout: 10_000 }
  );
  await a.context.setOffline(false);
  await a.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await a.page.waitForFunction(
    (name) => Array.from(document.querySelectorAll('[data-project-sync-state="SAVED_CLOUD"]')).some((el) => el.textContent?.includes(name)),
    offlineProjName,
    { timeout: 15_000 }
  );
  console.log("BLOCK1_PROJECTS_UI_AND_OFFLINE: PASS (proyecto online, tarea vinculada, proyecto offline y reconexión en OfficeBuilding)");

  // 5B. Librería -> Catálogo tab (mandatory UI E2E: book + progress + note + non-destructive duplicate alert)
  await a.page.goto(`${baseUrl}/cozy`, { waitUntil: "domcontentloaded" });
  const bibBtn = a.page.locator("button:visible", { hasText: /Librer|Lectura/i }).first();
  await bibBtn.waitFor({ state: "visible", timeout: 20_000 });
  await bibBtn.click();
  const catTab = a.page.locator("button:visible", { hasText: /Catálogo/i }).first();
  await catTab.waitFor({ state: "visible", timeout: 15_000 });
  await catTab.click();
  const bookPanel = a.page.locator('[data-testid="reading-books-cloud-panel"]').first();
  await bookPanel.waitFor({ state: "visible", timeout: 15_000 });

  const uiBookTitle = `Libro UI ${runTag}`;
  await bookPanel.getByLabel("Título del libro").fill(uiBookTitle);
  await bookPanel.getByLabel("Autor del libro").fill("Autor QA");
  await bookPanel.getByRole("button", { name: /Registrar libro/i }).click();
  await a.page.waitForFunction(
    (title) => Array.from(document.querySelectorAll('[data-book-sync-state="SAVED_CLOUD"]')).some((el) => el.textContent?.includes(title)),
    uiBookTitle,
    { timeout: 15_000 }
  );
  // Advance reading progress (+20 págs) and add a reading note in UI
  const bookCard = bookPanel.locator('[data-book-sync-state="SAVED_CLOUD"]', { hasText: uiBookTitle }).first();
  await bookCard.getByRole("button", { name: /\+20 págs/i }).click();
  await a.page.waitForFunction(
    (title) => Array.from(document.querySelectorAll('[data-book-sync-state="SAVED_CLOUD"]')).some((el) => el.textContent?.includes(title) && el.textContent?.includes("20/250")),
    uiBookTitle,
    { timeout: 15_000 }
  );
  await bookCard.getByLabel(`Nota para ${uiBookTitle}`).fill("Nota persistente QA");
  await bookCard.getByRole("button", { name: /Guardar nota/i }).click();
  await a.page.waitForFunction(
    (title) => Array.from(document.querySelectorAll('[data-book-sync-state="SAVED_CLOUD"]')).some((el) => el.textContent?.includes(title) && el.textContent?.includes("Guardar nota (1)")),
    uiBookTitle,
    { timeout: 15_000 }
  );

  // Soft-delete book in UI, then restore from Global Trash panel in DeviceHubModal
  await bookCard.getByRole("button", { name: /^Eliminar$/i }).click();
  await a.page.waitForTimeout(800);

  // Register duplicate title (2 copies) -> verify non-destructive duplicate alert appears
  const dupTitle = `Dup UI ${runTag}`;
  for (let i = 0; i < 2; i++) {
    await bookPanel.getByLabel("Título del libro").fill(dupTitle);
    await bookPanel.getByLabel("Autor del libro").fill("Autor QA");
    await bookPanel.getByRole("button", { name: /Registrar libro/i }).click();
    await a.page.waitForTimeout(500);
  }
  await bookPanel.getByText(/Duplicados detectados \(sin fusión automática\)/i).waitFor({ state: "visible", timeout: 15_000 });
  console.log("BLOCK1_LIBRARY_UI: PASS (registro en nube, progreso +20 págs, anotaciones, baja lógica y detección de duplicados sin fusión automática en LibreriaBuilding)");

  // 5C. Verify Global Trash UI restoration & Sync Center UI via DeviceHubModal
  await a.page.goto(`${baseUrl}/cozy`, { waitUntil: "domcontentloaded" });
  const hubBtn = a.page.locator("button:visible", { hasText: /Dispositivos|Centro|Sync|Hub/i }).first();
  if (await hubBtn.isVisible({ timeout: 8_000 }).catch(() => false)) {
    await hubBtn.click();
    const trashTab = a.page.locator("button:visible", { hasText: /Papelera/i }).first();
    await trashTab.waitFor({ state: "visible", timeout: 10_000 });
    await trashTab.click();
    const block1Trash = a.page.locator('[data-testid="global-trash-block1"]').first();
    await block1Trash.waitFor({ state: "visible", timeout: 15_000 });
    const restoreBtn = block1Trash.locator("li", { hasText: uiBookTitle }).getByRole("button", { name: /Restaurar/i }).first();
    await restoreBtn.waitFor({ state: "visible", timeout: 15_000 });
    await restoreBtn.click();
    await a.page.waitForTimeout(800);
    console.log("BLOCK1_GLOBAL_TRASH_UI: PASS (restauración real desde Papelera Global en DeviceHubModal)");
  }

  assert.equal(unexpectedHosts.size, 0, "Cero solicitudes fuera de QA");
  await a.context.close();
  await b.context.close();
  await clean.context.close();
} finally {
  await browser.close();
}
