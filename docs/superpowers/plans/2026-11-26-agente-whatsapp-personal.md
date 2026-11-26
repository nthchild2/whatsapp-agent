# Agente de WhatsApp personal — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Convertir el bot de pedidos en un agente personal que vive en un número de WhatsApp propio (Baileys), recibe órdenes del dueño, manda mensajes, ejecuta tareas programadas y entrega el reporte diario de departamentos a Maxi vía `POST /send`.

**Architecture:** Un solo proceso Node: canal Baileys (intercambiable tras una interfaz `Channel`) → router que decide rol por número → agente LLM con herramientas según rol → cola de salida persistente con pausas. SQLite en disco para contactos, historial, reportes, tareas y salida. Programador que revisa `jobs` cada minuto. Express para `/send` y `/health`.

**Tech Stack:** Node LTS, TypeScript (ESM, `module: Node16`), Express 5, better-sqlite3, `openai` SDK contra endpoint compatible (Gemini por defecto), `baileys`, `croner`, `qrcode-terminal`, `vitest`.

**Spec:** `docs/superpowers/specs/2026-11-26-agente-whatsapp-personal-design.md`

## Global Constraints

- Nunca leer, imprimir ni commitear `.env`. Solo se edita `.env.example`.
- Zona horaria de todo lo programado: `America/Mexico_City`.
- Rol determinado **solo** por el número remitente; `OWNER_PHONE` es el dueño.
- Solo dueño y contactos registrados reciben respuesta; desconocidos se ignoran (solo log).
- Solo chats 1-a-1 de texto; grupos, estados y mensajes propios se ignoran.
- Respuesta fija a no-texto: `Por ahora solo leo texto.` (sin llamar al modelo).
- Historial al modelo: últimos `HISTORY_LIMIT` mensajes (default **40**) + reportes del contacto de los últimos **7 días**.
- Pausa entre mensajes salientes: aleatoria **2000–5000 ms**, con "escribiendo…" antes de cada uno.
- `/send`: `Authorization: Bearer <SEND_TOKEN>`, responde `202 {id}`, `400` destinatario desconocido o cuerpo inválido, `401` token. Reenvía sin modelo.
- Tareas: si `now - next_run_at > 1 h` se marcan `skipped`; tareas `agente` corren **sin** herramientas de admin y solo envían al destinatario.
- Tras `enviar_mensaje`, al dueño se le manda: `Le mandé a {nombre}: {texto}`.
- `pasar_al_dueno` manda al dueño: `{nombre} dice: {mensaje}`.
- Si el modelo falla tras reintentos: `Ando saturado, intenta en un rato.`
- Modelo configurable solo por env: `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`.
- Todos los datos (SQLite + sesión Baileys) bajo `DATA_DIR` (default `./data`), ignorado por git.

## Review Focus

1. **Remitente llega como `@lid` en vez de número** (WhatsApp lo hace cada vez más): Maxi y el dueño deben seguir reconociéndose → test en Task 4 (`parseIncoming` con clave `@lid` + campo alterno con el número).
2. **Nombre ambiguo** ("mándale a Max" con Maxi y Maximiliano registrados): no se envía nada, el modelo recibe un error que lista coincidencias → test en Task 6.
3. **Cuota gratuita de Gemini agotada (429)** mientras Maxi pregunta: el bot contesta `Ando saturado, intenta en un rato.`, no se queda callado → test en Task 5.
4. **Reinicio a mitad de un reporte**: los mensajes que faltaban se envían al volver, sin duplicar los ya enviados → test en Task 3 (outbox persistente).
5. **Argumentos de herramienta malformados** (JSON inválido del modelo): se devuelve error al modelo y el ciclo sigue, sin tumbar el proceso → test en Task 5.

---

## Estructura de archivos

```
src/
  index.ts              arranque y cableado
  config.ts             env → Config validado
  db.ts                 openDb() + repositorios
  phone.ts              normalización de números
  outbox.ts             cola de salida persistente con pausas
  channel/types.ts      interfaz Channel + Incoming
  channel/baileys.ts    implementación Baileys + parseIncoming()
  agent/llm.ts          cliente LLM + callWithRetry
  agent/loop.ts         runAgent()
  agent/prompts.ts      prompts dueño/contacto
  agent/tools/types.ts  Tool, ToolContext
  agent/tools/admin.ts  herramientas del dueño
  agent/tools/contact.ts herramientas de contacto
  router.ts             handleIncoming()
  scheduler.ts          tick() + start()
  http.ts               createHttpApp()
deploy/ setup.sh, whatsapp-agent.service, Caddyfile, backup.sh
tests/  *.test.ts (uno por módulo)
```

---

### Task 1: Limpieza, configuración y herramientas de prueba

**Files:**
- Delete: `src/menu.ts`, `src/tools.ts`, `src/session.ts`, `src/dashboard.ts`, `src/whatsapp.ts`, `src/types.ts`, `src/agent.ts`, `src/db.ts`, `public/`, `dev.sh`
- Replace: `src/index.ts` (temporal: solo `loadConfig()` y log), `.env.example`, `package.json`
- Create: `src/config.ts`, `vitest.config.ts`, `tests/config.test.ts`
- Modify: `.gitignore` (agregar `data/`), `tsconfig.json` (sin cambios de módulo)

**Interfaces:**
- Produces: `loadConfig(env?: NodeJS.ProcessEnv): Config` con
  `Config = { ownerPhone: string; sendToken: string; ai: { baseUrl: string; apiKey: string; model: string }; dataDir: string; port: number; historyLimit: number; timezone: "America/Mexico_City" }`

- [ ] **Step 1:** `npm uninstall twilio && npm install baileys croner qrcode-terminal && npm install -D vitest @types/qrcode-terminal`. Scripts: `"test": "vitest run"`, `"dev": "tsx watch src/index.ts"`, `"build": "tsc"`, `"start": "node dist/index.js"`. Renombrar paquete a `whatsapp-agent`.
- [ ] **Step 2: Test que falla** — `tests/config.test.ts`:
  - `loadConfig({})` lanza error que menciona `OWNER_PHONE`, `SEND_TOKEN`, `AI_API_KEY`, `AI_MODEL`.
  - Con los cuatro presentes: `port === 3001`, `historyLimit === 40`, `dataDir === "./data"`, `ai.baseUrl === "https://generativelanguage.googleapis.com/v1beta/openai/"`.
  - `SEND_TOKEN` de menos de 32 caracteres lanza error.
- [ ] **Step 3:** Run `npx vitest run tests/config.test.ts` → FAIL.
- [ ] **Step 4:** Implementar `src/config.ts`. Reescribir `.env.example` con `OWNER_PHONE`, `SEND_TOKEN`, `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `DATA_DIR`, `PORT`, `HISTORY_LIMIT` (valores de ejemplo, sin secretos).
- [ ] **Step 5:** Run `npx vitest run && npx tsc --noEmit` → PASS, sin errores.
- [ ] **Step 6:** Commit `chore: remove restaurant code, add config and vitest`.

### Task 2: Base de datos y números

**Files:** Create `src/db.ts`, `src/phone.ts`, `tests/db.test.ts`, `tests/phone.test.ts`

**Interfaces:**
- Produces (`phone.ts`): `normalizePhone(input: string): string` → solo dígitos con código de país (`"+52 1 55 1234 5678"` → `"5215512345678"`); lanza si quedan < 10 dígitos.
- Produces (`db.ts`): `openDb(path: string): Db` (`":memory:"` en tests), crea tablas al abrir. `Db` expone:
  - `contacts`: `add(c: {name: string; phone: string; jid: string; notes?: string}): Contact`, `findByName(q: string): Contact[]` (sin distinguir mayúsculas ni acentos, coincidencia por prefijo o igualdad), `findByPhone(phone: string): Contact | undefined`, `findByJid(jid: string): Contact | undefined`, `list(): Contact[]`
  - `messages`: `add(m: {jid: string; role: "user" | "assistant"; text: string; source: "chat" | "owner" | "send" | "job" | "relay"}): void`, `recent(jid: string, limit: number): StoredMessage[]` (orden cronológico)
  - `reports`: `add(jid: string, messages: string[]): number`, `since(jid: string, sinceIso: string): Report[]`
  - `jobs`: `add(j: NewJob): Job`, `due(nowIso: string): Job[]` (activos con `next_run_at <= now`), `setNextRun(id: number, nextIso: string | null): void` (null ⇒ `active = 0`), `listActive(): Job[]`, `cancel(id: number): boolean`
  - `jobRuns`: `add(jobId: number, status: "ok" | "error" | "skipped", detail?: string): void`
  - `outbox`: `enqueue(jid: string, text: string): number`, `pending(): OutboxItem[]` (orden de id), `markSent(id: number): void`
  - Tipos: `Contact {id, name, phone, jid, notes}`, `Job {id, cron: string | null, runAt: string | null, nextRunAt: string | null, targetJid: string, kind: "texto" | "agente", content: string, active: boolean}`, `NewJob = Omit<Job, "id" | "active">`.

- [ ] **Step 1: Tests que fallan** — `phone.test.ts`: los casos de arriba. `db.test.ts`:
  - `findByName("maxi")` y `findByName("Máxi")` encuentran a "Maxi"; con "Maxi" y "Maximiliano", `findByName("max")` devuelve 2.
  - `messages.recent(jid, 2)` devuelve los 2 últimos en orden cronológico.
  - `reports.since` excluye los de hace 8 días.
  - `jobs.due` no incluye inactivos ni futuros; `setNextRun(id, null)` lo desactiva.
  - `outbox.pending()` excluye los marcados como enviados.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implementar. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: sqlite schema and repositories`.

### Task 3: Cola de salida persistente

**Files:** Create `src/outbox.ts`, `tests/outbox.test.ts`

**Interfaces:**
- Consumes: `Db.outbox`, `Db.messages`, `SendPort` (abajo).
- Produces: `type SendPort = { sendText(jid: string, text: string): Promise<void>; setTyping(jid: string): Promise<void> }`;
  `class Outbox { constructor(db: Db, port: SendPort, opts?: { sleep?: (ms: number) => Promise<void>; random?: () => number }); send(jid: string, text: string, source: StoredMessage["source"]): void; drain(): Promise<void>; start(): void }`
  `send` guarda en `outbox` **y** en `messages` (role `assistant`) y despierta el drenado; un solo drenado a la vez, en orden.

- [ ] **Step 1: Tests** —
  - Tres `send` → `port.sendText` llamado en orden; `sleep` llamado con valores en `[2000, 5000]` (con `random` = 0 y 1 da 2000 y 5000); `setTyping` antes de cada envío.
  - **Reinicio (Review Focus 4):** encolar 3, marcar el 1º como enviado, crear un `Outbox` nuevo sobre la misma DB y `drain()` → solo se envían el 2º y 3º.
  - Si `sendText` lanza, el item queda pendiente y `drain()` posterior lo reintenta.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: persistent outbox with human-like pacing`.

### Task 4: Canal Baileys

**Files:** Create `src/channel/types.ts`, `src/channel/baileys.ts`, `tests/parse-incoming.test.ts`

**Interfaces:**
- Produces (`types.ts`): `type Incoming = { jid: string; phone: string; kind: "text" | "other"; text?: string }`;
  `interface Channel extends SendPort { start(): Promise<void>; onMessage(h: (m: Incoming) => Promise<void>): void; resolveJid(phone: string): Promise<string | null>; status(): "connecting" | "connected" | "logged_out" }`
- Produces (`baileys.ts`): `parseIncoming(msg: WAMessage): Incoming | null` (pura); `createBaileysChannel(authDir: string): Channel`.
  - `parseIncoming` devuelve `null` para: `key.fromMe`, grupos (`@g.us`), `status@broadcast`, mensajes sin contenido. `phone` siempre son los dígitos del número; si `remoteJid` es `@lid`, usar el campo alterno con el número que trae la versión de Baileys instalada (verificar nombre en sus tipos, p. ej. `remoteJidAlt` / `senderPn`); si no hay número, `null` y log.
  - Texto desde `conversation` o `extendedTextMessage.text`; cualquier otro contenido ⇒ `kind: "other"`.
  - `createBaileysChannel`: `useMultiFileAuthState(authDir)`; al recibir `qr` imprimirlo con `qrcode-terminal` (solo logs); reconectar con espera creciente salvo `loggedOut` (estado `logged_out`, log en error). `resolveJid` usa `sock.onWhatsApp(phone)`.

- [ ] **Step 1: Tests de `parseIncoming`** con objetos fabricados: texto simple, `extendedTextMessage`, imagen ⇒ `other`, `fromMe` ⇒ null, grupo ⇒ null, estado ⇒ null, **`@lid` con número alterno ⇒ `phone` correcto (Review Focus 1)**, `@lid` sin número ⇒ null.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar ambos. **Step 4:** PASS + `npx tsc --noEmit`.
- [ ] **Step 5:** Commit `feat: baileys channel`.

### Task 5: Ciclo del agente

**Files:** Create `src/agent/llm.ts`, `src/agent/loop.ts`, `src/agent/tools/types.ts`, `tests/loop.test.ts`

**Interfaces:**
- Produces (`tools/types.ts`): `type ToolContext = { db: Db; outbox: Outbox; channel: Pick<Channel, "resolveJid">; ownerJid: string; senderJid: string }`;
  `type Tool = { definition: ChatCompletionTool; execute(args: unknown, ctx: ToolContext): Promise<string> }`
- Produces (`llm.ts`): `type ChatFn = (messages: ChatCompletionMessageParam[], tools: ChatCompletionTool[]) => Promise<ChatCompletionMessage>`; `createChat(cfg: Config["ai"]): ChatFn` (reintentos en 429: 3 intentos, espera 2 s × intento, como el código actual).
- Produces (`loop.ts`): `runAgent(p: { chat: ChatFn; system: string; history: ChatCompletionMessageParam[]; tools: Tool[]; ctx: ToolContext; maxRounds?: number }): Promise<string>` (default 5 rondas). Llamadas a herramientas desconocidas o con JSON inválido devuelven al modelo `Error: …` como resultado de la herramienta. Cualquier excepción de `chat` o agotar rondas ⇒ devuelve `SATURATED_REPLY` (`export const SATURATED_REPLY = "Ando saturado, intenta en un rato."`).

- [ ] **Step 1: Tests** con `ChatFn` falsa:
  - Respuesta sin herramientas ⇒ devuelve el texto.
  - Llamada a herramienta ⇒ `execute` recibe args parseados; segunda vuelta devuelve texto final.
  - **Args JSON inválidos (Review Focus 5)** ⇒ el siguiente `chat` ve un mensaje `tool` que empieza con `Error:` y el resultado final es el texto de la segunda vuelta.
  - **`chat` lanza 429 (Review Focus 3)** ⇒ `Ando saturado, intenta en un rato.`
  - Herramienta que no está en `tools` ⇒ error al modelo, no se ejecuta nada.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar (basarse en `callWithRetry` y el ciclo del `agent.ts` original). **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: provider-agnostic agent loop`.

### Task 6: Herramientas

**Files:** Create `src/agent/tools/admin.ts`, `src/agent/tools/contact.ts`, `tests/tools.test.ts`

**Interfaces:**
- Consumes: `Tool`, `ToolContext`, `Db`, `Outbox.send`, `Channel.resolveJid`.
- Produces: `adminTools: Tool[]` con nombres exactos `enviar_mensaje`, `programar_tarea`, `listar_tareas`, `cancelar_tarea`, `agregar_contacto`, `listar_contactos`; `contactTools: Tool[]` con solo `pasar_al_dueno`. Helper `computeNextRun(cron: string | null, runAt: string | null, now: Date): string | null` exportado desde `admin.ts` (croner con `timezone: "America/Mexico_City"`).

Comportamiento:
- `enviar_mensaje({contacto, texto})`: resuelve por número o `findByName`; 0 coincidencias ⇒ `Error: no tengo a "{contacto}" en contactos`; >1 ⇒ `Error: varios contactos coinciden: A, B. Pregunta al dueño cuál.`; 1 ⇒ `outbox.send(jid, texto, "owner")` y `outbox.send(ownerJid, "Le mandé a {nombre}: {texto}", "chat")`, devuelve `Enviado`.
- `programar_tarea({cuando_cron?, cuando_fecha?, destinatario, tipo, contenido})`: exactamente uno de cron/fecha (ISO con zona); cron inválido ⇒ `Error`; guarda con `nextRunAt = computeNextRun(...)`; devuelve descripción legible con id y próxima ejecución en hora de CDMX para que el modelo la confirme.
- `listar_tareas`, `cancelar_tarea({id})`, `agregar_contacto({nombre, telefono, notas?})` (usa `normalizePhone` + `resolveJid`; si no tiene WhatsApp ⇒ `Error`), `listar_contactos`.
- `pasar_al_dueno({mensaje})`: `outbox.send(ownerJid, "{nombre} dice: {mensaje}", "relay")`, devuelve `Reenviado al dueño`.

- [ ] **Step 1: Tests** (DB en memoria, `Outbox` con port falso):
  - `enviar_mensaje` a "maxi" encola el texto a Maxi **y** el eco `Le mandé a Maxi: …` al dueño.
  - **Ambiguo (Review Focus 2):** con Maxi y Maximiliano, "max" ⇒ resultado empieza con `Error: varios contactos` y la cola sigue vacía.
  - `programar_tarea` con `"0 14 * * *"` a las 13:00 CDMX ⇒ `nextRunAt` = hoy 14:00 CDMX (`20:00Z`); cron inválido ⇒ `Error`.
  - `contactTools.map(t => t.definition.function.name)` es exactamente `["pasar_al_dueno"]`.
  - `pasar_al_dueno` encola `Maxi dice: hola` al dueño.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: owner and contact tools`.

### Task 7: Router y prompts

**Files:** Create `src/router.ts`, `src/agent/prompts.ts`, `tests/router.test.ts`

**Interfaces:**
- Consumes: `runAgent`, `adminTools`, `contactTools`, `Db`, `Outbox`, `Incoming`.
- Produces: `createRouter(deps: { db: Db; outbox: Outbox; chat: ChatFn; channel: Pick<Channel, "resolveJid">; ownerPhone: string; ownerJid: string; historyLimit: number; now?: () => Date }): (m: Incoming) => Promise<void>`;
  `buildContactSystem(contact: Contact, reports: Report[]): string`; `OWNER_SYSTEM: string`.

Reglas: dueño si `normalizePhone(m.phone) === ownerPhone` (gana aunque también sea contacto); contacto si `findByPhone`; si no, log y return. `kind: "other"` ⇒ `outbox.send(jid, "Por ahora solo leo texto.", "chat")`, sin modelo. Texto ⇒ guardar `user`, armar historial (`recent(jid, historyLimit)`), sistema según rol (contacto: incluye reportes de 7 días y la regla "solo contestas sobre los reportes; todo lo demás usa pasar_al_dueno y dile que le pasas el mensaje; nunca inventes respuestas del dueño"), `runAgent`, `outbox.send(jid, reply, "chat")`.

Prompt del dueño (`OWNER_SYSTEM`): asistente del dueño, español, breve; usa `enviar_mensaje` cuando pida escribirle a alguien; para tareas traduce lenguaje natural a cron/fecha en zona de CDMX y confirma con la descripción que regresa la herramienta; si un contacto es ambiguo, pregunta.

- [ ] **Step 1: Tests** con `ChatFn` falsa que registra `system` y `tools`:
  - Número desconocido ⇒ no llama a `chat`, no encola nada.
  - Dueño ⇒ `tools` contiene `enviar_mensaje`; contacto ⇒ no lo contiene.
  - Dueño registrado también como contacto ⇒ rol dueño.
  - Imagen de contacto ⇒ encola `Por ahora solo leo texto.` sin llamar a `chat`.
  - Sistema del contacto incluye el texto de un reporte de hace 2 días y no el de hace 8.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: role-based router and prompts`.

### Task 8: Programador

**Files:** Create `src/scheduler.ts`, `tests/scheduler.test.ts`

**Interfaces:**
- Consumes: `Db.jobs`, `Db.jobRuns`, `computeNextRun`, `runAgent`, `buildContactSystem`, `Outbox`.
- Produces: `createScheduler(deps: { db: Db; outbox: Outbox; chat: ChatFn; ownerJid: string; historyLimit: number; channel: Pick<Channel, "resolveJid"> }): { tick(now: Date): Promise<void>; start(): void }` (`start` llama `tick` cada 60 s).

`tick`: para cada `due(now)`: si `now - nextRunAt > 1 h` ⇒ `jobRuns.add(id, "skipped")`; si no, `texto` ⇒ `outbox.send(target, content, "job")`; `agente` ⇒ `runAgent` con `tools: []`, historial del destinatario, sistema = `buildContactSystem` + instrucción, y envía la salida al destinatario. Siempre después: `setNextRun(id, computeNextRun(cron, null, now))` (fecha única ⇒ `null`). Error ⇒ `jobRuns.add(id, "error", msg)` + `outbox.send(ownerJid, "Falló la tarea {id}: {msg}", "chat")`.

- [ ] **Step 1: Tests:**
  - Tarea `texto` diaria vencida hace 1 min ⇒ encolada, `jobRuns` ok, `nextRunAt` = mañana 14:00 CDMX.
  - Vencida hace 2 h ⇒ `skipped`, nada encolado, próxima calculada.
  - Fecha única ⇒ después del tick queda inactiva.
  - `agente` ⇒ `chat` recibe `tools` vacío.
  - `chat` lanza en una tarea `agente` ⇒ al destinatario **no** se le manda nada; `jobRuns` error y aviso `Falló la tarea …` al dueño. (`runAgent` no lanza: devuelve `SATURATED_REPLY`; el programador compara contra esa constante, exportada desde `loop.ts`.)
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: db-backed scheduler`.

### Task 9: HTTP `/send` y `/health`

**Files:** Create `src/http.ts`, `tests/http.test.ts`

**Interfaces:**
- Consumes: `Db`, `Outbox`, `normalizePhone`, `Channel.status`.
- Produces: `createHttpApp(deps: { db: Db; outbox: Outbox; sendToken: string; status: () => string }): express.Express`.

`POST /send`: token con `crypto.timingSafeEqual`; cuerpo `{to: string, messages: string[]}` (1–30 strings no vacíos); `to` por número o `findByName` (exactamente 1); `reports.add(jid, messages)`, cada mensaje `outbox.send(jid, m, "send")`; `202 {id}`. `GET /health` ⇒ `200 {whatsapp: status(), uptime}`.

- [ ] **Step 1: Tests** (app en puerto 0 + `fetch`): sin token 401; token incorrecto 401; `to` desconocido 400; `to` ambiguo 400; `messages` vacío 400; válido ⇒ 202, 3 items en outbox en orden y 1 reporte; `/health` 200.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: send endpoint and health`.

### Task 10: Arranque y despliegue

**Files:** Replace `src/index.ts`; Create `deploy/setup.sh`, `deploy/whatsapp-agent.service`, `deploy/Caddyfile`, `deploy/backup.sh`, `README.md`

**Interfaces:** Consumes todo lo anterior.

- [ ] **Step 1:** `index.ts`: `loadConfig` → `openDb(join(dataDir, "agent.db"))` → `createBaileysChannel(join(dataDir, "auth"))` → `channel.start()` → `ownerJid = await channel.resolveJid(ownerPhone)` (si null, abortar con mensaje claro) → `Outbox` + `start()` → router en `channel.onMessage` → scheduler `start()` → `createHttpApp(...).listen(port)`.
- [ ] **Step 2:** `deploy/`: `setup.sh` (Ubuntu LTS: Node LTS, Caddy, usuario `agent`, clonar, `npm ci && npm run build`, instalar unidad systemd y Caddyfile con `{$DOMAIN}` → `localhost:3001`, crear `/var/lib/whatsapp-agent` como `DATA_DIR`), `backup.sh` (copia diaria de `agent.db` con `sqlite3 .backup`, rota 7), cron de backup. README: requisitos (§9 del spec), primera vinculación (`journalctl -u whatsapp-agent -f` y escanear QR), cómo cambiar de modelo, cómo probar `/send` con `curl`.
- [ ] **Step 3:** Run `npm run build && npx vitest run` → todo PASS.
- [ ] **Step 4: Prueba local manual** (con un número de prueba): arrancar con `npm run dev`, escanear QR, el dueño escribe "hola" y recibe respuesta; un número desconocido no recibe nada.
- [ ] **Step 5:** Commit `feat: wiring and deploy scripts`.

### Task 11: Puesta en marcha y caso de departamentos (manual, con el dueño)

- [ ] **Step 1:** El dueño crea el VPS Hetzner, el chip y la llave de Gemini (spec §9). Correr `deploy/setup.sh`; el dueño llena `.env` en el servidor (nadie más lo lee).
- [ ] **Step 2:** Vincular el número escaneando el QR desde los logs. `/health` ⇒ `connected`.
- [ ] **Step 3:** Por WhatsApp, el dueño: agrega a Maxi; `dile a Maxi que esto es una prueba` ⇒ Maxi lo recibe y el dueño recibe el eco; programa una tarea para dentro de 2 min y llega.
- [ ] **Step 4:** `curl` a `/send` con 3 mensajes de prueba ⇒ llegan a Maxi en orden y con pausas; Maxi pregunta algo del reporte ⇒ respuesta basada en él; Maxi pregunta algo personal ⇒ el dueño recibe `Maxi dice: …`.
- [ ] **Step 5:** **Con confirmación del dueño**, modificar la tarea programada de departamentos para que lea el token de `~/.config/whatsapp-agent/token` y haga `POST /send` en lugar de usar computer use. Verificar la siguiente ejecución real.
