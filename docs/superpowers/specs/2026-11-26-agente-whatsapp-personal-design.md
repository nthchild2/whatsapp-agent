# Agente de WhatsApp personal — diseño

Fecha: 2026-11-26 · Estado: listo para aprobación

## 1. Intención y porqué

El repo empezó como bot de pedidos para un restaurante (Papelón con Limón). Ese caso se abandona. Lo que se quiere ahora es un **agente con LLM que vive en un número de WhatsApp propio** (no la cuenta personal del dueño) y que:

1. Recibe órdenes del dueño por WhatsApp y conversa con él.
2. Manda mensajes en nombre del dueño a otras personas desde **su** número.
3. Ejecuta tareas programadas ("todos los días a las 2 mándale X a Maxi").
4. Atiende a las personas que le escriben (en esta versión, solo a contactos conocidos; ver §6.4).

**Primer caso real (define "terminado"):** hoy una tarea programada de Claude busca departamentos en renta en CDMX y le manda el reporte a Maxi usando computer use sobre la app de WhatsApp de la Mac del dueño. Objetivo: que esa tarea mande el reporte al agente por `POST /send`, que el agente se lo entregue a Maxi desde el número del bot, sin depender de la Mac ni de la cuenta personal, y que Maxi pueda hacerle preguntas al bot sobre esos departamentos.

Convertirlo en producto para negocios queda como posibilidad futura, no como objetivo de esta versión.

## 2. Objetivos, no-objetivos y anti-objetivos

**Objetivos**
- Reporte de departamentos entregado a Maxi desde el número del bot, todos los días, sin la Mac.
- Maxi puede preguntar sobre los departamentos del reporte y el bot contesta con lo que dice el reporte.
- El dueño puede, por WhatsApp: mandar un mensaje a un contacto, programar/listar/cancelar tareas, agregar contactos.
- Costo mensual mínimo: modelo gratis (Gemini Flash) + VPS Hetzner (~4 €).
- Siempre encendido en un servidor; sobrevive reinicios sin perder historial, tareas ni sesión de WhatsApp.

**No-objetivos (esta versión)**
- Multi-negocio / multi-tenant, autoservicio, cobro.
- API oficial de WhatsApp (Twilio / Cloud API), plantillas, regla de 24 h.
- Imágenes, audios, documentos (solo texto; ver §6.6).
- Grupos de WhatsApp.
- Panel web / dashboard.
- Confirmación previa del dueño antes de enviar mensajes (siguiente versión; ver §6.2).

**Anti-objetivos (sería un fracaso aunque "funcione")**
- Que el bot mande mensajes que el dueño no pidió, o que un contacto que no es el dueño logre que el bot le escriba a terceros.
- Que el número del bot quede bloqueado por comportamiento tipo spam (ráfagas, muchos contactos desconocidos).
- Que el bot invente datos de departamentos que no están en el reporte.
- Que depender de esto obligue a tener la Mac prendida.

## 3. Restricciones

- **Vía no oficial (Baileys).** Va contra los términos de WhatsApp; el número puede ser bloqueado. Aceptado por el dueño para uso personal. Mitigaciones en §6.5.
- **Número dedicado:** chip/eSIM nuevo en un teléfono físico (puede ser viejo). El servidor se vincula como dispositivo (como WhatsApp Web). El teléfono debe conectarse a internet al menos cada ~14 días o WhatsApp desvincula al servidor.
- **Modelo:** Gemini Flash en plan gratuito. Tiene límites de uso por minuto/día, y en el plan gratuito Google puede usar el contenido para mejorar sus productos (aceptado). Debe poder cambiarse a otro proveedor (Haiku 5.5, DeepSeek, etc.) solo con variables de entorno.
- **Servidor:** Hetzner, el VPS más chico. Un solo proceso Node.
- **`.env` contiene secretos:** nunca se lee, se imprime ni se sube a git.
- Zona horaria de todo lo programado: `America/Mexico_City`.

## 4. Enfoques considerados

| Enfoque | Qué implica | Por qué sí / no |
|---|---|---|
| **A. Reusar este repo y reorganizarlo** ✅ elegido | Conservar Express, SQLite, el ciclo de herramientas y el cliente `openai` (endpoint compatible); quitar el restaurante y Twilio; agregar Baileys | Lo más rápido; la base ya funciona; deja la capa de envío intercambiable para pasar a la vía oficial después |
| B. Repo nuevo desde cero | Reescribir todo | Más limpio, pero rehace lo que sirve; el repo es pequeño (1 commit, ~1.4k líneas) |
| C. Usar un agente existente (OpenClaw u otro) | Casi sin código | Sin control del comportamiento ni camino a producto propio |

Otras decisiones con alternativas descartadas:
- **Baileys vs whatsapp-web.js:** Baileys (WebSocket directo, sin Chromium, cabe en el VPS más chico). whatsapp-web.js necesita un Chrome sin interfaz.
- **Hosting:** Hetzner (elegido por el dueño) vs Oracle Always Free (gratis pero puede reclamar servidores ociosos) vs Railway (~5 USD, más cómodo).
- **Modelo:** Gemini Flash gratis (elegido) vs Claude Haiku 5.5 (~1 USD/mes, fiable, no entrena con datos) vs Groq gratis vs DeepSeek. Se arranca gratis y se cambia por configuración si falla con herramientas o topa límites.
- **Base de datos:** SQLite en el disco del VPS. Neon/Postgres no hace falta para un solo proceso y un solo dueño.

## 5. Arquitectura

```
src/
  index.ts          arranque: DB → canal → programador → HTTP
  config.ts         lee y valida variables de entorno
  channel/
    types.ts        interfaz Channel: start(), send(to, text), onMessage(handler)
    baileys.ts      implementación con Baileys (sesión persistida en disco)
  agent/
    agent.ts        ciclo de herramientas (basado en el actual), elige herramientas según rol
    prompts.ts      prompt para el dueño y prompt para contactos
    tools/
      admin.ts      herramientas solo del dueño
      contact.ts    herramientas de contactos
  scheduler/
    scheduler.ts    revisa la tabla jobs cada minuto y ejecuta las vencidas
  db/
    db.ts           SQLite (better-sqlite3), migraciones simples al arrancar
  http/
    server.ts       POST /send, GET /health
```

Se eliminan: `menu.ts`, `tools.ts` del restaurante, `session.ts` (memoria), `dashboard.ts`, `whatsapp.ts` (Twilio), `public/`, `dev.sh` (ngrok/Twilio), la dependencia `twilio`. `.env.example` se reescribe.

### Flujo de un mensaje entrante
1. Baileys recibe un mensaje de texto 1-a-1 → `onMessage(from, text)`.
2. Se ignoran: grupos, estados, mensajes propios, no-texto (§6.6), y números que no son el dueño ni un contacto registrado (§6.4).
3. Se guarda en `messages`.
4. Se carga el historial reciente de ese número (§6.3) y se llama al agente con el prompt y las herramientas de su rol.
5. La respuesta se guarda y se envía.

## 6. Decisiones de comportamiento

### 6.1 Roles
- **Dueño:** el número en `OWNER_PHONE`. Único con herramientas de admin.
- **Contacto:** número registrado en `contacts`. Solo herramientas de contacto.
- El rol se determina **solo por el número remitente**, nunca por lo que diga el texto. Ninguna herramienta de contacto puede mandar mensajes a terceros ni programar tareas.

### 6.2 Herramientas
Dueño (`admin.ts`):
- `enviar_mensaje(contacto, texto)` — `contacto` es nombre o número; si el nombre es ambiguo o no existe, el agente pregunta en vez de adivinar. **Decidido por el dueño:** el modelo redacta el mensaje a partir de la orden y lo manda de inmediato, sin pedir confirmación. **Decisión del autor:** después de enviarlo, el bot le dice al dueño el texto exacto que mandó ("Le mandé a Maxi: …"), para que cualquier error se vea al momento. La confirmación previa (borrador → "¿va?" → envío) queda para una versión posterior; el código debe dejar un punto claro donde insertarla.
- `programar_tarea(cuando, destinatario, tipo, contenido)` — `cuando` es una expresión cron o una fecha/hora única; el LLM la traduce desde lenguaje natural y el agente **confirma al dueño en texto claro** ("Todos los días a las 14:00, a Maxi: …") al crearla.
- `listar_tareas()`, `cancelar_tarea(id)`.
- `agregar_contacto(nombre, telefono, notas?)`, `listar_contactos()`.

Contacto (`contact.ts`):
- `pasar_al_dueno(mensaje)` — reenvía al dueño el mensaje del contacto **textual**, con su nombre ("Maxi dice: ¿a qué hora llegas?").

**Decidido por el dueño:** el bot solo contesta por su cuenta lo que está en los reportes (departamentos). Todo lo demás (respuestas a mensajes que el dueño ordenó, preguntas personales, peticiones) lo pasa al dueño con `pasar_al_dueno` y al contacto le dice algo como "le paso tu mensaje". Nunca inventa una respuesta en nombre del dueño. El dueño contesta, si quiere, con `enviar_mensaje`.

Que el bot razone qué puede contestar solo y para qué necesita autorización del dueño queda en el roadmap (§12).

### 6.3 Historial
- Tabla `messages` persistente (no expira).
- Al llamar al modelo se envían los **últimos 40 mensajes** de ese número (decisión del autor; ajustable por env). El reporte del día (~intro + 6–10 mensajes) cabe holgado.
- **Reportes guardados aparte (decisión del autor):** cada `POST /send` también se guarda en una tabla `reports` (destinatario, fecha, mensajes). Al contestar a un contacto, además de la ventana de 40 mensajes, se incluyen sus reportes de los **últimos 7 días**, así Maxi puede preguntar por departamentos de días anteriores aunque ya no estén en la ventana.
- El prompt de contactos indica: "responde sobre departamentos solo con lo que está en los reportes; si no está, dilo".

### 6.4 Quién puede hablar con el bot
**Decisión del autor:** solo el dueño y contactos registrados. Los números desconocidos se ignoran en silencio (se registran en logs). Razón: menos riesgo de bloqueo, no gasta la cuota gratuita del modelo, evita que extraños manipulen al bot. El dueño registra a Maxi con `agregar_contacto` (o se precarga al desplegar).

### 6.5 Envío y mitigación de bloqueo
- Toda salida pasa por una cola única con **pausa de 2–5 s aleatoria** entre mensajes y "escribiendo…" antes de cada uno.
- Sin mensajes masivos; solo a dueño y contactos registrados.
- Reconexión automática de Baileys; si la sesión queda desvinculada, se registra en logs y `/health` lo reporta.

### 6.6 Mensajes no-texto
Imágenes/audios/documentos: el bot contesta una vez "por ahora solo leo texto" y no llama al modelo.

### 6.7 `POST /send`
- Autenticación: header `Authorization: Bearer <SEND_TOKEN>`.
- Cuerpo:
  ```json
  { "to": "Maxi" | "+52155…", "messages": ["intro", "depto 1", "…"] }
  ```
- Los mensajes se envían **tal cual, sin pasar por el modelo**, en orden, con la pausa de §6.5, y se guardan en el historial de ese contacto como mensajes del bot (marcados `source = 'send'`).
- Responde `202` con un id; errores `400` (destinatario desconocido o cuerpo inválido) / `401`.
- Se expone por HTTPS (Caddy como proxy con certificado automático, o el mecanismo que elija el builder).

### 6.8 Tareas programadas
Tabla `jobs`: `id, cron | run_at, destinatario, tipo, contenido, activo, ultima_ejecucion, creado_en`.
- `tipo = 'texto'`: manda `contenido` tal cual (sin modelo).
- `tipo = 'agente'`: corre el agente con `contenido` como instrucción y manda el resultado al destinatario. **Decisión del autor:** en esta ejecución el agente no tiene herramientas de admin (no puede mandar a otros ni crear tareas); usa el historial del destinatario como contexto y su salida va solo a ese destinatario.
- El programador revisa cada minuto; una tarea vencida se ejecuta una sola vez aunque el proceso haya estado caído (si se perdió la hora por más de 1 h, se salta y se registra).
- Al terminar o fallar, se registra en `job_runs`. Los fallos se avisan al dueño por WhatsApp si el canal está conectado.

### 6.9 Modelo de IA
- Cliente `openai` con endpoint compatible, configurado por `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`. Por defecto: Gemini Flash vía su endpoint compatible con OpenAI.
- Reintento con espera en 429 (ya existe). Si se agotan los reintentos, el bot contesta "ando saturado, intenta en un rato" en vez de quedarse callado.

## 7. Despliegue

- VPS Hetzner más chico, Ubuntu LTS, Node LTS.
- Proceso gestionado con systemd (reinicio automático); `data/` (SQLite + sesión de Baileys) fuera del directorio de código y con respaldo diario simple (copia local rotada).
- **Vinculación inicial:** al arrancar sin sesión, Baileys imprime el QR en los logs (`journalctl`) o usa código de emparejamiento; el dueño lo escanea con el teléfono del chip. No se expone el QR por HTTP.
- Script `deploy/setup.sh` para instalar todo en un VPS limpio, y documentación en el README.

## 8. Cambio a la tarea de departamentos (fuera del repo)

La tarea corre en la Mac del dueño (necesita su Chrome), así que puede llamar a internet con `curl`; el token se guarda en un archivo local fuera de la tarea (p. ej. `~/.config/whatsapp-agent/token`), no dentro del texto de la tarea. Una vez desplegado: modificar la tarea programada de Claude para que, en lugar de usar computer use, haga un `POST /send` con el token y la lista de mensajes (intro + uno por departamento). Prueba de punta a punta: reporte llega a Maxi desde el número del bot; Maxi pregunta "¿el de Roma acepta mascotas?" y el bot responde con base en el reporte.

## 9. Lo que el dueño tiene que conseguir

1. Chip/eSIM nuevo sin WhatsApp + teléfono para registrarlo.
2. Cuenta Hetzner con el VPS creado.
3. Llave de API de Gemini (Google AI Studio).
4. Número de Maxi (para registrarlo como contacto).
5. Un dominio o subdominio apuntando al VPS para el HTTPS de `/send` (o usar la IP con el mecanismo que se elija).

## 10. Decisiones del autor (revisar)

- Solo dueño y contactos registrados pueden hablar con el bot (§6.4).
- Historial: últimos 40 mensajes (§6.3).
- Pausa aleatoria de 2–5 s entre mensajes salientes (§6.5).
- `/send` reenvía sin modelo (§6.7).
- Tareas perdidas por más de 1 h se saltan (§6.8).
- QR por logs, no por web (§7).
- Se elimina el dashboard y todo lo del restaurante (§5).
- Tras `enviar_mensaje`, el bot le muestra al dueño el texto exacto que mandó (§6.2).
- Tareas `tipo = 'agente'` sin herramientas de admin (§6.8).
- Reportes guardados en tabla aparte; se usan los de los últimos 7 días (§6.3).
- Token de `/send` en un archivo local de la Mac (§8).

(Confirmado por el dueño: el reporte actual es solo texto, así que la v1 solo texto cubre el caso.)

## 11. Lo que queda al builder

- Librería de cron (p. ej. `croner`) y forma exacta de las migraciones.
- Proxy HTTPS (Caddy recomendado) y si usar dominio o no.
- Formato exacto de logs.
- Pruebas: unitarias para el programador, roles/permisos de herramientas y `/send`; prueba manual de punta a punta con el número real.

## 12. Roadmap (después de esta versión)

- **Confirmación antes de enviar:** el bot muestra el borrador al dueño y solo manda tras su "sí".
- **Autonomía con criterio:** el bot decide qué puede contestar solo a un contacto y para qué tiene que pedir autorización al dueño (p. ej. contesta horarios ya conocidos, pero pregunta antes de comprometer al dueño a algo).
- Imágenes y otros medios.
- Vía oficial (API de WhatsApp) como canal alternativo, si se convierte en producto para negocios.
