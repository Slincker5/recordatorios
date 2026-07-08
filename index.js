require("dotenv").config();
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const Database = require("better-sqlite3");

const PORT = process.env.PORT || 3010;
const API_KEY = process.env.API_KEY;
const NTFY_SERVER = process.env.NTFY_SERVER || "https://ntfy.sh";

if (!API_KEY) {
  console.error("Falta API_KEY en el archivo .env");
  process.exit(1);
}

const db = new Database(path.join(__dirname, "cobros.db"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS usuarios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dui TEXT UNIQUE NOT NULL,
    topic TEXT UNIQUE NOT NULL,
    creado_en TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    ultimo_registro TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )
`);

const app = express();
app.use(express.json());

// Rate limit en memoria: máximo 20 registros por hora por IP
const intentos = new Map();
function rateLimit(req, res, next) {
  const ip = req.ip;
  const ahora = Date.now();
  const reg = intentos.get(ip) || { n: 0, desde: ahora };
  if (ahora - reg.desde > 60 * 60 * 1000) {
    reg.n = 0;
    reg.desde = ahora;
  }
  reg.n++;
  intentos.set(ip, reg);
  if (reg.n > 20) {
    return res.status(429).json({ error: "Demasiados intentos, espere una hora" });
  }
  next();
}

function requiereKey(req, res, next) {
  if (req.headers["x-api-key"] !== API_KEY) {
    return res.status(401).json({ error: "API key inválida" });
  }
  next();
}

const DUI_RE = /^\d{8}-\d$/;

// La APK envía el DUI y recibe su topic (siempre el mismo para el mismo DUI).
// El topic es aleatorio: el DUI nunca viaja a ntfy.sh y nadie puede adivinarlo.
app.post("/api/registrar", rateLimit, (req, res) => {
  const dui = String(req.body?.dui || "").trim();
  if (!DUI_RE.test(dui)) {
    return res.status(400).json({ error: "DUI inválido, formato esperado: 00000000-0" });
  }
  let fila = db.prepare("SELECT topic FROM usuarios WHERE dui = ?").get(dui);
  if (fila) {
    db.prepare(
      "UPDATE usuarios SET ultimo_registro = datetime('now','localtime') WHERE dui = ?"
    ).run(dui);
  } else {
    const topic = "cb_" + crypto.randomBytes(10).toString("hex");
    db.prepare("INSERT INTO usuarios (dui, topic) VALUES (?, ?)").run(dui, topic);
    fila = { topic };
  }
  res.json({ topic: fila.topic, server: NTFY_SERVER });
});

// Publicación JSON a ntfy (soporta tildes y ñ sin problemas de encoding)
async function publicar(topic, titulo, mensaje) {
  const res = await fetch(NTFY_SERVER, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      topic,
      title: titulo,
      message: mensaje,
      priority: 4,
      tags: ["moneybag"],
    }),
  });
  if (!res.ok) {
    throw new Error(`ntfy respondió ${res.status}: ${await res.text()}`);
  }
}

// El admin notifica por DUI (o a todos); nunca maneja topics
app.post("/api/notificar", requiereKey, async (req, res) => {
  const { dui, todos, titulo, mensaje } = req.body || {};
  if (!titulo || !mensaje) {
    return res.status(400).json({ error: "Faltan titulo y/o mensaje" });
  }

  let destinos;
  if (todos === true) {
    destinos = db.prepare("SELECT dui, topic FROM usuarios").all();
    if (destinos.length === 0) {
      return res.status(404).json({ error: "No hay usuarios registrados" });
    }
  } else {
    const fila = db
      .prepare("SELECT dui, topic FROM usuarios WHERE dui = ?")
      .get(String(dui || "").trim());
    if (!fila) return res.status(404).json({ error: "Ese DUI no está registrado" });
    destinos = [fila];
  }

  const resultados = [];
  for (const d of destinos) {
    try {
      await publicar(d.topic, titulo, mensaje);
      resultados.push({ dui: d.dui, enviado: true });
    } catch (e) {
      resultados.push({ dui: d.dui, enviado: false, error: e.message });
    }
  }
  res.json({ enviados: resultados.filter((r) => r.enviado).length, resultados });
});

app.get("/api/usuarios", requiereKey, (_req, res) => {
  res.json(
    db
      .prepare("SELECT dui, creado_en, ultimo_registro FROM usuarios ORDER BY creado_en DESC")
      .all()
  );
});

app.get("/admin", (_req, res) => res.sendFile(path.join(__dirname, "admin.html")));

app.listen(PORT, () => {
  console.log(`API de cobros escuchando en http://localhost:${PORT}`);
});
