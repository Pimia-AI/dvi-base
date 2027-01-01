#!/usr/bin/env node

// src/executor.ts
import { spawn, execFile } from "node:child_process";
import { closeSync, existsSync, fstatSync, fsyncSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { readdirSync } from "node:fs";
var EXECUTOR_VERSION = "1.0.0";
function loadConfig(path) {
  const c = JSON.parse(readFileSync(path, "utf8"));
  const u = new URL(c.dvi_url);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname))) {
    throw new Error("dvi_url tiene que ser https:// (http:// solo hacia loopback, para pruebas)");
  }
  if (!c.token_file || !c.diary_file || typeof c.modules !== "object" || c.modules === null) throw new Error("faltan token_file, diary_file o modules");
  for (const [key, m] of Object.entries(c.modules)) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(key)) throw new Error(`modules.${key}: clave de m\xF3dulo no v\xE1lida`);
    if (!m.container || !Array.isArray(m.hook) || m.hook.length === 0 || m.hook.some((a) => typeof a !== "string")) {
      throw new Error(`modules.${key}: container y hook (vector de argumentos) son obligatorios`);
    }
    if (m.image === void 0 !== (m.migrations_dir === void 0)) throw new Error(`modules.${key}: image y migrations_dir van juntos (modo de imagen local)`);
  }
  return c;
}
function readToken(path) {
  const fd = openSync(path, "r");
  try {
    const st = fstatSync(fd);
    if ((st.mode & 63) !== 0) throw new Error(`el fichero del token no puede ser legible por el grupo ni por otros (permisos ${(st.mode & 511).toString(8)}): chmod 600`);
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new Error("el fichero del token no es del usuario que ejecuta el ejecutor");
    const t = readFileSync(fd, "utf8").trim();
    if (!/^dvi_p_[A-Za-z0-9_-]{20,}$/.test(t)) throw new Error("el fichero del token no contiene un token de principal (dvi_p_\u2026)");
    return t;
  } finally {
    closeSync(fd);
  }
}
var LINEA_SECRETA = /(password|passwd|secret|token|api[_-]?key|apikey|authorization|cookie|credential|private)/i;
var FORMA_SECRETA = [
  /eyJ[A-Za-z0-9_-]{5,}\.eyJ/,
  /dvi_[a-z]_/i,
  /gh[pousr]_[A-Za-z0-9]{10,}/,
  /github_pat_/,
  /bearer\s/i,
  /-----BEGIN/,
  /[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*@/i,
  // La misma regla que la base (texto_sin_credencial): lo que ella rechaza no sale de aquí. Incluye una imagen <host>:<puerto>/<ruta>@<digest>.
  /([^\s/@:]+|\/\/):[^\s/@][^\s@]*@/
];
var ENV_LINE = /^\s*(export\s+)?[A-Za-z_][A-Za-z0-9_]*=/;
function sanitizeLog(raw, maxLines = 60, maxChars = 3800) {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""));
  const clean = lines.map((l) => ENV_LINE.test(l) || LINEA_SECRETA.test(l) || FORMA_SECRETA.some((r) => r.test(l)) ? "[l\xEDnea retirada]" : l);
  while (clean.length > 0 && clean[clean.length - 1] === "") clean.pop();
  let tail = clean.slice(-maxLines).join("\n");
  if (tail.length > maxChars) tail = tail.slice(tail.length - maxChars);
  return tail.length === 0 ? null : tail;
}
var corto = (s) => sanitizeLog(s, 1, 200) ?? "";
var DviError = class extends Error {
  constructor(status, code, detalle) {
    super(`DVI ${status} ${code}`);
    this.status = status;
    this.code = code;
    this.detalle = detalle;
  }
  status;
  code;
  detalle;
};
var Dvi = class {
  constructor(base, tokenFile, fetchImpl = fetch) {
    this.base = base;
    this.tokenFile = tokenFile;
    this.fetchImpl = fetchImpl;
  }
  base;
  tokenFile;
  fetchImpl;
  async req(method, path, body) {
    const token = readToken(this.tokenFile);
    const r = await this.fetchImpl(this.base.replace(/\/$/, "") + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(3e4),
      headers: { authorization: `Bearer ${token}`, ...body !== void 0 ? { "content-type": "application/json" } : {} },
      body: body !== void 0 ? JSON.stringify(body) : void 0
    });
    const text = await r.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    if (r.status >= 400) throw new DviError(r.status, String(json.error ?? "error"), json.detalle);
    return { status: r.status, json };
  }
  self() {
    return this.req("GET", "/installation").then((r) => r.json.installation);
  }
  queue() {
    return this.req("GET", "/installation/queue").then((r) => r.json);
  }
  claim(entrega_id, claim_key) {
    return this.req("POST", "/installation/claims", { entrega_id, claim_key }).then((r) => r.json);
  }
  renew(claim) {
    return this.req("POST", `/installation/claims/${claim}/renewal`, {}).then((r) => r.json.claim);
  }
  intention(claim, b) {
    return this.req("POST", `/installation/claims/${claim}/intention`, b).then((r) => r.json);
  }
  report(claim, b) {
    return this.req("POST", `/installation/claims/${claim}/report`, b).then((r) => r.json);
  }
  /** §23: el estado de la credencial del registro (nunca la credencial). */
  registryCredential(b) {
    return this.req("POST", "/installation/registry-credentials", b).then((r) => r.json);
  }
};
function run(bin, args, timeoutMs = 6e4) {
  return new Promise((res) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      res({ code: err ? typeof err.code === "number" ? err.code : 1 : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}
async function inspectImage(docker, ref) {
  const r = await run(docker, ["image", "inspect", "--format", "{{json .}}", ref]);
  if (r.code !== 0) return null;
  const j = JSON.parse(r.stdout.trim().split("\n")[0]);
  return { id: j.Id, revision: j.Config?.Labels?.["org.opencontainers.image.revision"] ?? null, repoDigests: Array.isArray(j.RepoDigests) ? j.RepoDigests.filter((x) => typeof x === "string") : [] };
}
async function pullImage(docker, ref) {
  const r = await run(docker, ["pull", "--quiet", ref], 6e5);
  return { ok: r.code === 0, motivo: corto(r.stderr || r.stdout), authFailure: r.code !== 0 && isRegistryAuthFailure(`${r.stderr}
${r.stdout}`) };
}
var REGISTRY_HOST = /^[a-z0-9.-]+\.[a-z0-9-]+(:[0-9]{1,5})?$/;
var GITHUB_API_USER = "https://api.github.com/user";
var REGISTRY_RECHECK_MS = 6 * 36e5;
function dockerConfigPath(dir) {
  return join(dir ?? process.env.DOCKER_CONFIG ?? join(process.env.HOME ?? homedir(), ".docker"), "config.json");
}
function readRegistryAuths(path) {
  const out = /* @__PURE__ */ new Map();
  let j;
  try {
    j = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return out;
  }
  if (typeof j !== "object" || j === null) return out;
  const host = (k) => {
    try {
      return (k.includes("://") ? new URL(k).host : k.split("/")[0]).toLowerCase();
    } catch {
      return "";
    }
  };
  const ayudante = typeof j.credsStore === "string" && j.credsStore !== "";
  for (const [k, v] of Object.entries(j.auths ?? {})) {
    const h = host(k);
    if (!REGISTRY_HOST.test(h)) continue;
    let token = null;
    if (!ayudante && v && typeof v.auth === "string") {
      const t = Buffer.from(v.auth, "base64").toString("utf8");
      const i = t.indexOf(":");
      if (i > 0 && i < t.length - 1) token = t.slice(i + 1);
    }
    out.set(h, token);
  }
  for (const k of Object.keys(j.credHelpers ?? {})) {
    const h = host(k);
    if (REGISTRY_HOST.test(h)) out.set(h, null);
  }
  return out;
}
function parseGithubExpiration(v) {
  if (v === null || v.trim() === "") return null;
  const m = v.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)\s*(UTC|Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return void 0;
  const tz = !m[3] || m[3] === "UTC" || m[3] === "Z" ? "Z" : m[3].includes(":") ? m[3] : `${m[3].slice(0, 3)}:${m[3].slice(3)}`;
  const d = /* @__PURE__ */ new Date(`${m[1]}T${m[2].length === 5 ? `${m[2]}:00` : m[2]}${tz}`);
  return Number.isNaN(d.getTime()) ? void 0 : d.toISOString();
}
async function checkRegistryCredential(registry, token, fetchImpl = fetch) {
  const checked_at = (/* @__PURE__ */ new Date()).toISOString();
  if (registry !== "ghcr.io" || !token) return { registry, status: "unknown", expires_at: null, checked_at };
  let r;
  try {
    r = await fetchImpl(GITHUB_API_USER, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(15e3),
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "dvi-executor", "x-github-api-version": "2022-11-28" }
    });
  } catch {
    return null;
  }
  try {
    await r.body?.cancel();
  } catch {
  }
  if (r.status === 401) return { registry, status: "rejected", expires_at: null, checked_at };
  if (r.status !== 200) return null;
  const expires = parseGithubExpiration(r.headers.get("github-authentication-token-expiration"));
  return expires === void 0 ? { registry, status: "unknown", expires_at: null, checked_at } : { registry, status: "ok", expires_at: expires, checked_at };
}
function isRegistryAuthFailure(output) {
  if (/docker daemon socket|docker\.sock/i.test(output)) return false;
  return /unauthorized|denied|authentication required|no basic auth credentials|\b401\b|403 forbidden/i.test(output);
}
function registryText(c) {
  if (c.status === "rejected") return `credencial del registro ${c.registry}: el registro la rechaza; hay que repetir el docker login con un token nuevo`;
  if (c.status === "unknown") return `credencial del registro ${c.registry}: no se puede saber su caducidad desde aqu\xED`;
  return `credencial del registro ${c.registry}: vale${c.expires_at ? `; caduca el ${c.expires_at}` : "; sin caducidad"}`;
}
async function inspectContainer(docker, name) {
  const r = await run(docker, ["container", "inspect", "--format", "{{json .}}", name]);
  if (r.code !== 0) return null;
  const j = JSON.parse(r.stdout.trim().split("\n")[0]);
  const h = j.State?.Health?.Status;
  return { image: j.Image, running: j.State?.Running === true, health: h === "healthy" || h === "unhealthy" || h === "starting" ? h : "none" };
}
function runHook(argv, vars, timeoutS) {
  const args = argv.map((a) => a.replaceAll("{commit}", vars.commit).replaceAll("{image}", vars.image));
  return new Promise((res) => {
    const env = { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", DVI_ENTREGA_ID: vars.entrega, DVI_COMMIT: vars.commit, DVI_IMAGE: vars.image };
    if (process.env.HOME) env.HOME = process.env.HOME;
    if (process.env.DOCKER_CONFIG) env.DOCKER_CONFIG = process.env.DOCKER_CONFIG;
    if (vars.registry) {
      env.DVI_IMAGE_REPOSITORY = vars.registry.repository;
      env.DVI_IMAGE_DIGEST = vars.registry.digest;
    }
    const child = spawn(args[0], args.slice(1), { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    const add = (b) => {
      out = (out + b.toString("utf8")).slice(-64e3);
    };
    child.stdout.on("data", add);
    child.stderr.on("data", (b) => {
      add(b);
      err = (err + b.toString("utf8")).slice(-4e3);
    });
    let timedOut = false;
    const t = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5e3).unref();
    }, timeoutS * 1e3);
    child.on("error", (e) => {
      clearTimeout(t);
      res({ code: null, timedOut: false, output: `no se pudo lanzar el gancho: ${e.message}`, stderr: "" });
    });
    child.on("close", (code) => {
      clearTimeout(t);
      res({ code: timedOut ? null : code, timedOut, output: out, stderr: err });
    });
  });
}
function hookFailure(code, stderr) {
  const last = sanitizeLog(stderr.trimEnd(), 1, 190)?.trim();
  return last && last !== "[l\xEDnea retirada]" ? `${code}: ${last}` : String(code);
}
var Diary = class {
  constructor(path) {
    this.path = path;
  }
  path;
  append(e) {
    const fd = openSync(this.path, "a", 384);
    try {
      writeSync(fd, JSON.stringify({ ts: (/* @__PURE__ */ new Date()).toISOString(), ...e }) + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  entries() {
    if (!existsSync(this.path)) return [];
    return readFileSync(this.path, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  }
  /** El último paso de cada intento que no está cerrado (reported o abandoned). */
  open() {
    const last = /* @__PURE__ */ new Map();
    const merged = /* @__PURE__ */ new Map();
    for (const e of this.entries()) {
      merged.set(e.attempt_id, { ...merged.get(e.attempt_id) ?? {}, ...e });
      last.set(e.attempt_id, merged.get(e.attempt_id));
    }
    return [...last.values()].filter((e) => e.step !== "reported" && e.step !== "abandoned");
  }
};
function acquireLock(diaryFile) {
  const lock = join(dirname(diaryFile), ".dvi-executor.lock");
  const take = () => {
    const fd = openSync(lock, "wx", 384);
    writeSync(fd, String(process.pid));
    closeSync(fd);
  };
  try {
    take();
  } catch {
    const pid = Number(readFileSync(lock, "utf8").trim());
    let vivo = false;
    try {
      if (pid > 0) {
        process.kill(pid, 0);
        vivo = true;
      }
    } catch {
      vivo = false;
    }
    if (vivo && pid !== process.pid) throw new Error(`otro dvi-executor (pid ${pid}) ya usa este diario`);
    unlinkSync(lock);
    take();
  }
  return () => {
    try {
      unlinkSync(lock);
    } catch {
    }
  };
}
function listMigrations(dir) {
  return readdirSync(dir).filter((f) => /^[0-9]{4}_[a-z0-9][a-z0-9_-]{0,62}\.sql$/.test(f)).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}
var KEY_REJECTED = "el taller no acepta la clave de este ejecutor (caducada, cambiada o retirada): no se recogen entregas. Pide una \xABClave nueva\xBB en \xABServidores\xBB, en \xABVer el instalador\xBB, y ponla en token_file; no hace falta reiniciar";
var Executor = class {
  constructor(cfg, dvi, diary, log = (m) => console.log(m), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), opts = {}) {
    this.cfg = cfg;
    this.dvi = dvi;
    this.diary = diary;
    this.log = log;
    this.sleep = sleep;
    this.opts = opts;
    this.docker = cfg.docker_bin ?? "docker";
  }
  cfg;
  dvi;
  diary;
  log;
  sleep;
  opts;
  docker;
  /** §23: la última comprobación, la marca del config.json de Docker y lo último informado al DVI por registro. */
  reg = { lastCheck: 0, mtime: -1, reported: /* @__PURE__ */ new Map() };
  /** §23: comprueba la credencial de cada registro del config.json de Docker al arrancar, cada registryRecheckMs y en cuanto
   *  el fichero cambia (un docker login nuevo); nunca en cada sondeo. Informa al DVI de cada resultado. Nunca falla el ciclo. */
  async checkRegistries(force = false) {
    const path = dockerConfigPath(this.opts.dockerConfigDir);
    let mtime = 0;
    try {
      mtime = statSync(path).mtimeMs;
    } catch {
      mtime = 0;
    }
    const cada = this.opts.registryRecheckMs ?? REGISTRY_RECHECK_MS;
    if (!force && this.reg.lastCheck !== 0 && Date.now() - this.reg.lastCheck < cada && mtime === this.reg.mtime) return;
    this.reg.lastCheck = Date.now();
    this.reg.mtime = mtime;
    for (const [registry, token] of readRegistryAuths(path)) {
      const c = await checkRegistryCredential(registry, token, this.opts.githubFetch ?? fetch);
      if (!c) {
        this.log(`credencial del registro ${registry}: no se pudo comprobar ahora; se reintentar\xE1`);
        this.reg.lastCheck = Date.now() - cada + Math.min(cada, 15 * 6e4);
        continue;
      }
      await this.reportRegistry(c);
    }
  }
  /** §23: informa al DVI. Un DVI anterior (404) no lo recibe: se anota y se sigue entregando. */
  async reportRegistry(c) {
    this.log(registryText(c));
    try {
      await this.dvi.registryCredential(c);
      this.reg.reported.set(c.registry, c.status);
    } catch (err) {
      if (err instanceof DviError && err.status === 404) {
        this.reg.reported.set(c.registry, c.status);
        this.log("este DVI todav\xEDa no recibe el estado de la credencial del registro");
        return;
      }
      this.log(`no se pudo informar al DVI del estado de la credencial de ${c.registry} (${err instanceof DviError ? err.code : "red"})`);
    }
  }
  /** §23: el pull falló por la credencial: rechazada desde ya (una vez, no en cada sondeo). */
  async registryRejected(registry) {
    if (!REGISTRY_HOST.test(registry) || this.reg.reported.get(registry) === "rejected") return;
    await this.reportRegistry({ registry, status: "rejected", expires_at: null, checked_at: (/* @__PURE__ */ new Date()).toISOString() });
  }
  /** §23: el pull funcionó después de un rechazo (repitieron el docker login): se comprueba otra vez enseguida. */
  async registryPulled(registry) {
    if (this.reg.reported.get(registry) !== "rejected") return;
    if (readRegistryAuths(dockerConfigPath(this.opts.dockerConfigDir)).has(registry)) {
      await this.checkRegistries(true);
      return;
    }
    await this.reportRegistry({ registry, status: "unknown", expires_at: null, checked_at: (/* @__PURE__ */ new Date()).toISOString() });
  }
  /** Prepara antes de reclamar. Con una construcción con imagen (§22.3): descarga <repository>@<digest> del registro y comprueba
   *  su revisión; el digest y las migraciones son los del DVI. Sin ella (§20.7): la imagen local de ese commit, su etiqueta y
   *  las migraciones de migrations_dir. null si no se puede empezar (y la entrega sigue en la cola). */
  async prepare(item) {
    const m = this.cfg.modules[item.module.key];
    if (!m) {
      this.log(`entrega ${item.entrega_id}: el m\xF3dulo ${item.module.key} no est\xE1 configurado en este servidor; se ignora`);
      return null;
    }
    const b = item.image;
    if (b) {
      const ok = typeof b.repository === "string" && /^[a-z0-9.-]+\.[a-z0-9-]+(:[0-9]{1,5})?(\/[a-z0-9]+([._-][a-z0-9]+)*)+$/.test(b.repository) && typeof b.digest === "string" && /^sha256:[0-9a-f]{64}$/.test(b.digest) && Array.isArray(b.migraciones) && b.migraciones.every((x) => typeof x === "string");
      if (!ok) {
        this.log(`entrega ${item.entrega_id}: la imagen de la cola no tiene forma; no se empieza`);
        return null;
      }
      const ref = `${b.repository}@${b.digest}`;
      const p = await pullImage(this.docker, ref);
      const registro = b.repository.split("/")[0];
      if (!p.ok) {
        this.log(`entrega ${item.entrega_id}: no se pudo descargar ${ref} (${p.motivo || "sin detalle"}); no se reclama`);
        if (p.authFailure) await this.registryRejected(registro);
        return null;
      }
      await this.registryPulled(registro);
      const info2 = await inspectImage(this.docker, ref);
      if (!info2) {
        this.log(`entrega ${item.entrega_id}: ${ref} no est\xE1 tras descargarla; no se empieza`);
        return null;
      }
      if (info2.revision !== item.commit) {
        this.log(`entrega ${item.entrega_id}: la imagen ${ref} declara la revisi\xF3n ${info2.revision ?? "(ninguna)"}, no ${item.commit}; no se empieza`);
        return null;
      }
      return { m, image: ref, expected: b.digest, migraciones: b.migraciones, registry: true };
    }
    if (!m.image || !m.migrations_dir) {
      this.log(`entrega ${item.entrega_id}: la versi\xF3n no tiene construcci\xF3n con imagen y el m\xF3dulo no tiene image ni migrations_dir; no se empieza`);
      return null;
    }
    const image = `${m.image}:${item.commit}`;
    const info = await inspectImage(this.docker, image);
    if (!info) {
      this.log(`entrega ${item.entrega_id}: no existe la imagen local ${image}; constr\xFAyela desde el commit y vuelve a intentarlo`);
      return null;
    }
    if (info.revision !== item.commit) {
      this.log(`entrega ${item.entrega_id}: la imagen ${image} declara la revisi\xF3n ${info.revision ?? "(ninguna)"}, no ${item.commit}; no se empieza`);
      return null;
    }
    if (!/^sha256:[0-9a-f]{64}$/.test(info.id)) {
      this.log(`entrega ${item.entrega_id}: el Id de la imagen no es un digest sha256`);
      return null;
    }
    return { m, image, expected: info.id, migraciones: listMigrations(m.migrations_dir), registry: false };
  }
  /** El digest en marcha: el Image del contenedor; con una imagen del registro, si no coincide (almacén clásico de Docker, donde
   *  Image es el id de la configuración), el digest del registro cuando la imagen que corre lo tiene entre sus RepoDigests. */
  async runningDigest(c, expected, imageRef) {
    if (c.image === expected || !imageRef || !imageRef.includes("@")) return c.image;
    const info = await inspectImage(this.docker, c.image);
    return info && info.repoDigests.includes(imageRef) ? expected : c.image;
  }
  async verify(m, expected, exitCode, timedOut, output, imageRef, stderr = "") {
    const base = { log_excerpt: sanitizeLog(output), hook_exit_code: exitCode };
    if (timedOut || exitCode === null) {
      const c2 = await inspectContainer(this.docker, m.container);
      return {
        ...base,
        outcome: "unknown",
        running_digest: c2?.image ?? null,
        health: c2?.health ?? null,
        mismatch: { field: "hook", expected: "el gancho terminado", observed: timedOut ? "tiempo agotado" : "no termin\xF3" }
      };
    }
    if (exitCode !== 0) {
      const c2 = await inspectContainer(this.docker, m.container);
      return { ...base, outcome: "error", running_digest: c2?.image ?? null, health: c2?.health ?? null, mismatch: { field: "hook", expected: "0", observed: hookFailure(exitCode, stderr) } };
    }
    const limite = Date.now() + (m.health_timeout_seconds ?? 120) * 1e3;
    let c = await inspectContainer(this.docker, m.container);
    while (c && c.running && c.health === "starting" && Date.now() < limite) {
      await this.sleep(2e3);
      c = await inspectContainer(this.docker, m.container);
    }
    if (!c || !c.running) return { ...base, outcome: "error", running_digest: c?.image ?? null, health: c?.health ?? null, mismatch: { field: "container_running", expected: "running", observed: c ? "parado" : "no existe" } };
    const running = await this.runningDigest(c, expected, imageRef);
    if (running !== expected) return { ...base, outcome: "error", running_digest: running, health: c.health, mismatch: { field: "image_digest", expected, observed: running } };
    if (c.health === "unhealthy") return { ...base, outcome: "error", running_digest: running, health: c.health, mismatch: { field: "container_health", expected: "healthy", observed: "unhealthy" } };
    if (c.health === "starting") return { ...base, outcome: "unknown", running_digest: running, health: c.health, mismatch: { field: "container_health", expected: "healthy", observed: "starting" } };
    return { ...base, outcome: "ok", running_digest: running, health: c.health, mismatch: null };
  }
  claimKey(attempt) {
    return `x:${attempt.slice(0, 8)}:${randomUUID()}`;
  }
  /** Desde la intención (pasos 4 a 8), con una reclamación viva. */
  async fromIntention(e, claim) {
    const m = this.cfg.modules[e.module_key];
    let intent;
    try {
      intent = await this.dvi.intention(claim.id, { clave_idempotente: e.clave, attempt_id: e.attempt_id, expected_digest: e.expected_digest, migraciones: e.migraciones });
    } catch (err) {
      if (err instanceof DviError && err.status === 409) {
        this.log(`entrega ${e.entrega_id}: la intenci\xF3n no entr\xF3 (${err.code}); no se ejecuta el gancho`);
        return;
      }
      throw err;
    }
    this.diary.append({ ...e, step: "intention_registered", claim_id: claim.id, ejecucion_id: intent.ejecucion_id });
    await this.fromHook({ ...e, claim_id: claim.id, ejecucion_id: intent.ejecucion_id }, claim);
  }
  async fromHook(e, claim) {
    const m = this.cfg.modules[e.module_key];
    if (new Date(claim.expires_at).getTime() - Date.now() < 18e4) {
      try {
        claim = await this.dvi.renew(claim.id);
      } catch (err) {
        this.log(`entrega ${e.entrega_id}: no se pudo renovar la reclamaci\xF3n (${err instanceof DviError ? err.code : "red"}); no se ejecuta el gancho`);
        return;
      }
    }
    this.diary.append({ ...e, step: "hook_started" });
    const image = e.image_ref ?? `${m.image}:${e.commit}`;
    const registry = e.image_ref?.includes("@") ? { repository: e.image_ref.slice(0, e.image_ref.indexOf("@")), digest: e.expected_digest } : void 0;
    const h = await runHook(m.hook, { commit: e.commit, image, entrega: e.entrega_id, registry }, m.hook_timeout_seconds ?? 600);
    this.diary.append({ ...e, step: "hook_finished", exit_code: h.code, timed_out: h.timedOut });
    const report = await this.verify(m, e.expected_digest, h.code, h.timedOut, h.output, e.image_ref, h.stderr);
    this.diary.append({ ...e, step: "verified", report });
    await this.sendReport(e, report);
  }
  async sendReport(e, report) {
    const body = {
      attempt_id: e.attempt_id,
      ejecucion_id: e.ejecucion_id,
      outcome: report.outcome,
      running_digest: report.running_digest ?? null,
      mismatch: report.mismatch ?? null,
      hook_exit_code: report.hook_exit_code ?? null,
      health: report.health ?? null,
      log_excerpt: report.log_excerpt ?? null
    };
    const r = await this.dvi.report(e.claim_id, body);
    this.diary.append({ ...e, step: "reported", report });
    this.log(`entrega ${e.entrega_id}: informe ${report.outcome}${r.repetida ? " (repetido)" : ""}${r.report?.applied === false ? " (hecho tard\xEDo: no cambia el resultado)" : ""}`);
  }
  /** Reconciliar tras un corte (§20.7), por cada intento abierto del diario. Nunca repite el gancho por inferencia. */
  async reconcile() {
    for (const e of this.diary.open()) {
      const { ts: _ts, step, ...base } = e;
      this.log(`reconciliando el intento ${e.attempt_id} (entrega ${e.entrega_id}, \xFAltimo paso ${step})`);
      if (step === "verified") {
        await this.sendReport(base, e.report);
        continue;
      }
      if (step === "hook_finished") {
        const m = this.cfg.modules[e.module_key];
        const report = await this.verify(m, e.expected_digest, e.exit_code ?? null, e.timed_out ?? false, "", e.image_ref);
        this.diary.append({ ...base, step: "verified", report });
        await this.sendReport(base, report);
        continue;
      }
      if (step === "hook_started") {
        const m = this.cfg.modules[e.module_key];
        const c = m ? await inspectContainer(this.docker, m.container) : null;
        const report = {
          outcome: "unknown",
          running_digest: c ? await this.runningDigest(c, e.expected_digest, e.image_ref) : null,
          health: c?.health ?? null,
          hook_exit_code: null,
          log_excerpt: null,
          mismatch: { field: "hook_interrupted", expected: "el gancho terminado", observed: "interrumpido; no se repite" }
        };
        this.diary.append({ ...base, step: "verified", report });
        await this.sendReport(base, report);
        continue;
      }
      const q = await this.dvi.queue();
      const item = q.items.find((i) => i.entrega_id === e.entrega_id);
      if (!item) {
        this.diary.append({ ...base, step: "abandoned", motivo: "la entrega ya no est\xE1 en la cola" });
        continue;
      }
      let claim;
      try {
        claim = (await this.dvi.claim(e.entrega_id, this.claimKey(e.attempt_id))).claim;
      } catch (err) {
        if (err instanceof DviError && err.status === 409) {
          this.log(`intento ${e.attempt_id}: no se pudo reclamar (${err.code}); se reintentar\xE1`);
          continue;
        }
        throw err;
      }
      await this.fromIntention(base, claim);
    }
  }
  /** Un sondeo: si el destino está libre, la primera entrega preparable de la cola. */
  async pollOnce() {
    const q = await this.dvi.queue();
    if (q.busy || q.claim) return "busy";
    for (const item of q.items) {
      if (item.blocked_by || item.estado !== "autorizada") continue;
      const p = await this.prepare(item);
      if (!p) continue;
      const attempt = randomUUID();
      let claim;
      try {
        claim = (await this.dvi.claim(item.entrega_id, this.claimKey(attempt))).claim;
      } catch (err) {
        if (err instanceof DviError && err.status === 409) {
          this.log(`entrega ${item.entrega_id}: no se pudo reclamar (${err.code})`);
          return "busy";
        }
        throw err;
      }
      const e = {
        attempt_id: attempt,
        entrega_id: item.entrega_id,
        module_key: item.module.key,
        commit: item.commit,
        clave: `executor:${attempt}`,
        expected_digest: p.expected,
        migraciones: p.migraciones,
        claim_id: claim.id,
        ...p.registry ? { image_ref: p.image } : {}
      };
      this.diary.append({ ...e, step: "intention_pending" });
      await this.fromIntention(e, claim);
      return "done";
    }
    return "idle";
  }
  /** Hasta que se pide parar. Lo que está a medias termina antes: con KillMode=mixed, systemd deja acabar la instalación. */
  async loop(signal) {
    const stopped = new Promise((r) => {
      if (signal.aborted) r();
      else signal.addEventListener("abort", () => r(), { once: true });
    });
    let espera = (this.cfg.poll_seconds ?? 30) * 1e3;
    while (!signal.aborted) {
      try {
        await this.checkRegistries();
        await this.reconcile();
        await this.pollOnce();
        espera = (this.cfg.poll_seconds ?? 30) * 1e3;
      } catch (err) {
        if (err instanceof DviError && err.status === 401) this.log(KEY_REJECTED);
        else this.log(`error: ${err instanceof DviError ? `${err.message}` : err instanceof Error ? err.message : "desconocido"}; se reintentar\xE1`);
        espera = Math.min(espera * 2, 3e5);
      }
      await Promise.race([this.sleep(espera), stopped]);
    }
  }
};
async function main(argv) {
  if (argv.includes("--version")) {
    console.log(EXECUTOR_VERSION);
    return 0;
  }
  const i = argv.indexOf("--config");
  if (i < 0 || !argv[i + 1]) {
    console.error("uso: dvi-executor --config /etc/dvi-executor/config.json [--check | --once]");
    return 2;
  }
  const cfg = loadConfig(argv[i + 1]);
  readToken(cfg.token_file);
  const dvi = new Dvi(cfg.dvi_url, cfg.token_file);
  if (argv.includes("--check")) {
    const inst = await dvi.self();
    const registries = [];
    for (const [registry, token] of readRegistryAuths(dockerConfigPath())) {
      const c = await checkRegistryCredential(registry, token);
      registries.push(c ? { registry, status: c.status, expires_at: c.expires_at } : { registry, status: null, expires_at: null });
    }
    console.log(JSON.stringify({ installation: { id: inst.id, name: inst.name, vertical: inst.vertical_clave, destino: inst.entorno_referencia }, modules: Object.keys(cfg.modules), registries }));
    return 0;
  }
  const release = acquireLock(cfg.diary_file);
  try {
    const ex = new Executor(cfg, dvi, new Diary(cfg.diary_file));
    if (argv.includes("--once")) {
      await ex.checkRegistries();
      await ex.reconcile();
      await ex.pollOnce();
      return 0;
    }
    console.log(`dvi-executor ${EXECUTOR_VERSION} en marcha: pregunta al taller cada ${cfg.poll_seconds ?? 30} segundos por ${Object.keys(cfg.modules).join(", ")}`);
    const ac = new AbortController();
    process.on("SIGTERM", () => ac.abort());
    process.on("SIGINT", () => ac.abort());
    await ex.loop(ac.signal);
    return 0;
  } finally {
    release();
  }
}
var esPrincipal = process.argv[1] && (process.argv[1].endsWith("dvi-executor.mjs") || process.argv[1].endsWith("executor.ts"));
if (esPrincipal) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
    console.error(`dvi-executor: ${e instanceof Error ? e.message : "error"}`);
    process.exit(1);
  });
}
export {
  Diary,
  Dvi,
  DviError,
  EXECUTOR_VERSION,
  Executor,
  KEY_REJECTED,
  REGISTRY_RECHECK_MS,
  acquireLock,
  checkRegistryCredential,
  dockerConfigPath,
  hookFailure,
  inspectContainer,
  inspectImage,
  isRegistryAuthFailure,
  listMigrations,
  loadConfig,
  main,
  parseGithubExpiration,
  pullImage,
  readRegistryAuths,
  readToken,
  registryText,
  runHook,
  sanitizeLog
};
