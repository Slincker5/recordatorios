# Cobros ntfy — Recordatorios de cobro por notificación push

Sistema de recordatorios de cobros con [ntfy.sh](https://ntfy.sh), sin Firebase ni Play Store:

- **`api/`** — API Node/Express + SQLite. Mapea cada **DUI** a un **topic secreto** de ntfy y publica los recordatorios.
- **`android/`** — APK Kotlin nativa. El cliente escribe su DUI, concede el permiso de notificaciones y queda suscrito a su topic.

## Cómo funciona la identificación por topic

En ntfy, **el nombre del topic es la seguridad**: cualquiera que lo conozca puede leer los mensajes.
Por eso el DUI **nunca** se usa como topic (sería adivinable). En su lugar:

1. La APK envía el DUI a `POST /api/registrar`.
2. La API genera un topic aleatorio (`cb_` + 20 hex) y guarda `dui ↔ topic` en SQLite.
3. La APK se suscribe a ese topic por WebSocket. El DUI nunca viaja a ntfy.sh.
4. El admin notifica por DUI en `/admin`; la API busca el topic y publica.
5. Si el cliente reinstala la app con el mismo DUI, recibe el mismo topic.

## API

```bash
cd api
cp .env.example .env       # editar API_KEY (ya se generó una en la instalación)
npm install
npm start                  # http://localhost:3010
```

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| POST | `/api/registrar` | — | `{"dui":"00000000-0"}` → `{"topic","server"}` |
| POST | `/api/notificar` | `x-api-key` | `{"dui","titulo","mensaje"}` o `{"todos":true,...}` |
| GET | `/api/usuarios` | `x-api-key` | DUIs registrados |
| GET | `/admin` | key en el form | Página para enviar recordatorios desde el navegador |

Prueba rápida:

```bash
curl -X POST http://localhost:3010/api/registrar -H "Content-Type: application/json" -d '{"dui":"04123456-7"}'
curl -X POST http://localhost:3010/api/notificar -H "Content-Type: application/json" -H "x-api-key: LA_KEY_DEL_ENV" -d '{"dui":"04123456-7","titulo":"Recordatorio","mensaje":"Pago pendiente"}'
```

Deploy en el VPS igual que los otros servicios: `pm2 start index.js --name cobros-api` y el
subdominio `https://recordatorios.multimarcas.app` con proxy inverso hacia el puerto 3010.

## APK Android

Abrir `android/` en Android Studio, o por línea de comandos:

```powershell
cd android
$env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-21.0.9.10-hotspot"
.\gradlew.bat assembleDebug     # → app\build\outputs\apk\debug\app-debug.apk
```

**URL de la API:** está en `android/app/build.gradle.kts` como `buildConfigField`:
- `debug` → `http://10.0.2.2:3010` (localhost de la PC visto desde el **emulador**; para un
  teléfono real en la misma WiFi usar la IP de la PC, ej. `http://192.168.1.10:3010`)
- `release` → apunta a `https://recordatorios.multimarcas.app` (el dominio de producción).

### Firmar la release

```powershell
keytool -genkeypair -v -keystore cobros.jks -alias cobros -keyalg RSA -keysize 2048 -validity 10000
```

Crear `android/keystore.properties`:

```properties
storeFile=cobros.jks
storePassword=********
keyAlias=cobros
keyPassword=********
```

Luego `.\gradlew.bat assembleRelease` → `app\build\outputs\apk\release\app-release.apk`.
Esa APK se distribuye directo (WhatsApp, web, etc.); el cliente debe permitir
"instalar apps desconocidas".

### Cómo recibe las notificaciones (sin Firebase)

- `NtfyService` — foreground service con WebSocket a `wss://ntfy.sh/<topic>/ws`,
  reconexión con backoff y `since=<último id>` para recuperar mensajes perdidos.
- `PollWorker` — respaldo cada 15 min vía `GET /<topic>/json?poll=1`.
- `BootReceiver` — rearranca el servicio al encender el teléfono.
- El botón "Quitar restricción de batería" es importante: sin eso, algunos fabricantes
  (Xiaomi, Huawei, Samsung) matan el servicio a los minutos.

## Seguridad / limitaciones

- Los mensajes pasan por ntfy.sh (terceros). **No incluir montos ni datos sensibles**;
  usar textos genéricos: "Tiene un cobro pendiente, comuníquese al…".
- Para migrar a ntfy self-hosted solo se cambia `NTFY_SERVER` en `api/.env` — la APK
  recibe el servidor al registrarse, no hay que recompilarla (los ya registrados deben
  volver a tocar "Registrarme").
- `/api/registrar` tiene rate limit (20/hora por IP).
