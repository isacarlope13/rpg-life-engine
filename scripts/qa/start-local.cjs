const { existsSync, readFileSync } = require("node:fs");
const { spawn } = require("node:child_process");
const { parseEnv } = require("node:util");

const origin = "https://tklsdqfuzbyyaxqezlab.supabase.co";

if (require.main === module) {
  const path = ".env.qa";
  if (!existsSync(path)) {
    console.error("Falta .env.qa. Consulta docs/audit/QA_ACCOUNT_SETUP.md.");
    process.exit(2);
  }
  const qa = parseEnv(readFileSync(path, "utf8"));
  const publicKey = qa.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const serviceKey = qa.SUPABASE_SERVICE_ROLE_KEY?.trim();
  function isProjectJwt(key, role) {
    try {
      const jwt = JSON.parse(Buffer.from(key?.split(".")[1] ?? "", "base64url").toString());
      return jwt.ref === "tklsdqfuzbyyaxqezlab" && jwt.role === role;
    } catch {
      return false;
    }
  }
  if (qa.NEXT_PUBLIC_SUPABASE_URL !== origin ||
      !(publicKey?.startsWith("sb_publishable_") || isProjectJwt(publicKey, "anon"))) {
    console.error("Configura la URL exacta de QA y su clave pública.");
    process.exit(2);
  }

  if (serviceKey && !isProjectJwt(serviceKey, "service_role") && !serviceKey.startsWith("sb_secret_")) {
    console.error("La clave de servidor debe pertenecer a QA.");
    process.exit(2);
  }

  if (process.argv.includes("--certify-preflight")) {
    if (!serviceKey) {
      console.error("Falta la clave de servidor QA requerida para certificar Filet.");
      process.exit(2);
    }
    const probe = require("node:net").createServer();
    probe.once("error", (error) => {
      console.error(error.code === "EADDRINUSE" ? "El puerto 3100 ya esta ocupado." : "No se pudo confirmar el acceso al puerto 3100.");
      process.exitCode = 2;
    });
    probe.listen(3100, "127.0.0.1", () => probe.close());
    return;
  }

  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(NEXT_PUBLIC_|SUPABASE_|OAKHAVEN_|DEFAULT_PLAYER_|SHORTCUTS_|QA_)/i.test(key)) delete env[key];
  }
  for (const filename of [".env", ".env.local", ".env.development", ".env.development.local"]) {
    if (!existsSync(filename)) continue;
    for (const key of Object.keys(parseEnv(readFileSync(filename, "utf8")))) {
      if (!(key in env)) env[key] = "";
    }
  }
  Object.assign(env, {
    NODE_ENV: "development",
    NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3100",
    NEXT_PUBLIC_SUPABASE_URL: origin,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: publicKey,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey ?? "",
    OAKHAVEN_OWNER_USER_ID: "",
    OAKHAVEN_PUBLIC_SIGNUP_ENABLED: "false",
    OAKHAVEN_SYNC_ENABLED: "true",
    OAKHAVEN_QA_RUNTIME: "1",
  });
  const child = spawn(process.execPath, [
    "--require", __filename, require.resolve("next/dist/bin/next"),
    "dev", "--hostname", "127.0.0.1", "--port", "3100",
  ], { env, stdio: "inherit" });
  child.on("exit", (code) => { process.exitCode = code ?? 1; });
} else {
  const originalFetch = globalThis.fetch;
  const observed = new Set();
  globalThis.fetch = function (input, init) {
    const url = URL.parse(input instanceof Request ? input.url : String(input));
    if (url?.hostname.endsWith(".supabase.co")) {
      if (url.origin !== origin) throw new Error("Conexión Supabase fuera de QA bloqueada.");
      const service = url.pathname.split("/")[1];
      if (!observed.has(service)) {
        observed.add(service);
        console.info("[QA backend] " + origin + "/" + service);
      }
      return originalFetch.call(this, input, { ...init, redirect: "error" });
    }
    return originalFetch.call(this, input, init);
  };
}
