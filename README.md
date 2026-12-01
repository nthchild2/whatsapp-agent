# Agente de WhatsApp personal

Un agente con IA que vive en un número de WhatsApp propio (no tu cuenta personal). Recibe tus órdenes por WhatsApp, manda mensajes en tu nombre, ejecuta tareas programadas y entrega reportes que le mandan otros sistemas por `POST /send`.

Diseño: [docs/superpowers/specs/2026-11-26-agente-whatsapp-personal-design.md](docs/superpowers/specs/2026-11-26-agente-whatsapp-personal-design.md)

> **Aviso:** usa una conexión no oficial a WhatsApp (Baileys). Va contra los términos de WhatsApp y el número puede ser bloqueado. Úsalo con un chip dedicado, poco volumen y solo con contactos que conocen el número.

## Qué necesitas

1. Un chip o eSIM nuevo **sin** WhatsApp, y un teléfono (puede ser viejo) para instalar WhatsApp con ese número. El teléfono tiene que conectarse a internet al menos cada 14 días o WhatsApp desvincula al servidor.
2. Un VPS (Hetzner, el más chico) con Ubuntu LTS, y un subdominio apuntando a su IP (para el HTTPS de `/send`).
3. Una llave de API de Gemini (Google AI Studio). Cualquier proveedor compatible con la API de OpenAI sirve (ver "Cambiar de modelo").

## Variables de entorno

Ver [.env.example](.env.example). Las obligatorias: `OWNER_PHONE`, `SEND_TOKEN` (32+ caracteres), `AI_API_KEY`, `AI_MODEL`.

## Desarrollo local

```bash
npm install
npm test
cp .env.example .env   # y llénalo
npm run dev
```

La primera vez aparece un QR en la terminal: en el teléfono del chip, WhatsApp → Ajustes → Dispositivos vinculados → Vincular dispositivo.

## Instalar en el VPS

```bash
ssh root@tu-vps
git clone https://github.com/<tu-usuario>/whatsapp-agent.git /opt/whatsapp-agent
cd /opt/whatsapp-agent
sudo bash deploy/setup.sh agente.tudominio.com
sudo nano /opt/whatsapp-agent/.env          # OWNER_PHONE, AI_API_KEY, AI_MODEL
sudo systemctl start whatsapp-agent
sudo journalctl -u whatsapp-agent -f        # escanea el QR que aparece
```

Cuando veas `[agente] listo`, escríbele al número del bot desde tu teléfono.

Revisa el estado: `curl https://agente.tudominio.com/health` → `{"whatsapp":"connected",...}`.

Actualizar a una versión nueva:

```bash
cd /opt/whatsapp-agent && sudo -u agent git pull && sudo -u agent npm ci && sudo -u agent npm run build && sudo systemctl restart whatsapp-agent
```

## Qué le puedes pedir (desde tu número)

- "Agrega a Maxi, +52 1 55 1234 5678"
- "Dile a Maxi que llego a las 8" → lo manda y te muestra el texto exacto que envió.
- "Todos los días a las 2 mándale a Maxi: ¿ya viste los deptos?" → crea una tarea y te confirma cuándo corre.
- "Mañana a las 9:30 recuérdame llamar al doctor"
- "¿Qué tareas tengo?" / "Cancela la tarea 3"

Tus contactos solo pueden preguntar sobre los reportes que recibieron; todo lo demás te lo reenvía como "Maxi dice: …". Los números que no están en tus contactos se ignoran.

## Mandar un reporte con `POST /send`

```bash
curl -X POST https://agente.tudominio.com/send \
  -H "Authorization: Bearer $(cat ~/.config/whatsapp-agent/token)" \
  -H "Content-Type: application/json" \
  -d '{"to":"Maxi","messages":["Hoy encontré 3 departamentos:","1) Roma Norte…","2) Condesa…"]}'
```

- `to`: nombre del contacto o su número.
- `messages`: de 1 a 30 textos; se mandan tal cual, en orden, con pausas de 2–5 s.
- Respuesta `202 {"id": N}`. El reporte queda guardado y el bot puede contestar preguntas sobre él durante 7 días.

## Cambiar de modelo

Solo cambia `.env` y reinicia:

| Proveedor | `AI_BASE_URL` | `AI_MODEL` |
|---|---|---|
| Gemini (gratis) | `https://generativelanguage.googleapis.com/v1beta/openai/` | el Flash más reciente de tu plan (revísalo en AI Studio) |
| Claude vía OpenRouter | `https://openrouter.ai/api/v1` | el ID que OpenRouter muestra para Claude Haiku 5.5 |
| Cualquier otro compatible con OpenAI | su URL | su modelo |

Si el plan gratuito se queda sin cuota, el bot contesta "Ando saturado, intenta en un rato."

## Killswitch de la IA

Dos frenos para que el bot nunca gaste de más ni insista contra un proveedor saturado:

- **Tope diario** (`AI_DAILY_LIMIT`, 200 por defecto; `0` lo apaga): cuenta cada llamada a la IA, con reintentos. Al llegar al tope, el bot deja de llamar a la IA hasta la medianoche de Ciudad de México, contesta "Llegué a mi límite de hoy. Vuelvo mañana." y le avisa al dueño una sola vez. La cuenta se guarda en la base de datos, así que sobrevive reinicios.
- **Pausa de 5 minutos**: si el proveedor rechaza por límite (429) tres veces seguidas, el bot no lo vuelve a intentar durante 5 minutos y contesta "Ando saturado, intenta en un rato."

Con la IA en pausa siguen funcionando `POST /send` y las tareas programadas de tipo "texto". Las de tipo "agente" fallan y se le avisa al dueño.

Para que Gemini nunca cobre, la llave tiene que estar en un proyecto de Google **sin facturación activada**.

## Respaldos

`setup.sh` instala un respaldo diario (3:30 am) de la base de datos y la sesión en `/var/backups/whatsapp-agent`, guardando 7 días.

## Problemas comunes

- **`/health` dice `logged_out`:** WhatsApp desvinculó el servidor. `sudo systemctl stop whatsapp-agent && sudo rm -rf /var/lib/whatsapp-agent/auth && sudo systemctl start whatsapp-agent` y vuelve a escanear el QR.
- **El bot no contesta a alguien:** tiene que estar en tus contactos ("agrega a …").
- **No llegó una tarea:** si el servidor estuvo apagado más de 1 hora después de la hora programada, esa ejecución se salta (queda registrada) y la siguiente corre normal.
