// API gateway SIMULADO (prototipo local).
//
// Hace tres cosas, como el gateway propuesto:
//   1. Autentica al canal con una API key (tabla fija de canales).
//   2. Autoriza: cada canal solo puede llamar a ciertas rutas (matriz de permisos).
//   3. Reenvía al SIR agregando X-Canal y X-Request-Id.
// Además responde una IDENTIDAD FIJA por canal en GET /gateway/identidad.
// No implementa autenticación real, TLS ni límite de tasa real (ver README).
import { randomUUID } from 'node:crypto';
import express from 'express';

const UUID = '[0-9a-fA-F-]{36}';
const CONSULTAS = [['GET', '/inventario/disponibilidad'], ['GET', '/inventario/saldos']];
const RESERVAS = [
  ['POST', '/reservas'],
  ['GET', `/reservas/${UUID}`],
  ['POST', `/reservas/${UUID}/confirmar`],
  ['POST', `/reservas/${UUID}/cancelar`],
];
const MOVIMIENTOS = [['POST', '/inventario/movimientos'], ['GET', '/inventario/movimientos']];

const definir = (id, nombre, apiKey, limitePorMinuto, permisos) => ({
  id, nombre, apiKey, limitePorMinuto,
  permisos: permisos.map(([metodo, ruta]) => [metodo, new RegExp(`^${ruta}$`)]),
});

export const CANALES = [
  definir('saas-web', 'SaaS de e-commerce (tienda web)', 'demo-saas-key', 600, [...CONSULTAS, ...RESERVAS]),
  definir('pos-tienda', 'POS de tiendas', 'demo-pos-key', 300, [...CONSULTAS, ...RESERVAS, ...MOVIMIENTOS]),
  definir('wms-centros', 'WMS de centros de distribución', 'demo-wms-key', 120, [...CONSULTAS, ...MOVIMIENTOS]),
];
const porApiKey = new Map(CANALES.map((c) => [c.apiKey, c]));
const permite = (canal, metodo, ruta) => canal.permisos.some(([m, re]) => m === metodo && re.test(ruta));

// Respuesta fija por canal (GET /gateway/identidad).
export const IDENTIDAD_FIJA = {
  'saas-web': { canal: 'saas-web', descripcion: 'SaaS de e-commerce (tienda web)',
    puede: ['consultar disponibilidad', 'reservar, confirmar y cancelar'],
    no_puede: ['reportar movimientos de stock físico'] },
  'pos-tienda': { canal: 'pos-tienda', descripcion: 'POS de tiendas',
    puede: ['consultar disponibilidad', 'reservar, confirmar y cancelar', 'reportar ventas y devoluciones (movimientos)'],
    no_puede: [] },
  'wms-centros': { canal: 'wms-centros', descripcion: 'WMS de centros de distribución',
    puede: ['consultar disponibilidad', 'reportar entradas y salidas (movimientos)'],
    no_puede: ['crear o cancelar reservas'] },
};

// Cabeceras que no se reenvían (salto a salto) y las que el gateway fija él mismo.
const NO_REENVIAR = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'x-api-key', 'x-canal', 'keep-alive']);
const NO_DEVOLVER = new Set(['content-length', 'connection', 'transfer-encoding', 'content-encoding', 'keep-alive']);

const error = (res, status, codigo, mensaje, rid) =>
  res.status(status).set('X-Request-Id', rid).json({ error: { codigo, mensaje } });

// `fetchImpl` es inyectable para las pruebas (simula al SIR).
export function crearGateway({ serviciosUrl = process.env.SERVICIOS_URL ?? 'http://localhost:8000', fetchImpl = fetch } = {}) {
  const destino = serviciosUrl.replace(/\/$/, '');
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (_req, res) => res.json({ estado: 'ok' }));

  const autenticar = (req, res, next) => {
    req.rid = req.get('X-Request-Id') ?? randomUUID();
    req.canal = porApiKey.get(req.get('X-API-Key') ?? '');
    if (!req.canal) return error(res, 401, 'NO_AUTENTICADO', 'Falta una API key válida (cabecera X-API-Key).', req.rid);
    next();
  };

  app.get('/gateway/identidad', autenticar, (req, res) =>
    res.set('X-Request-Id', req.rid).json(IDENTIDAD_FIJA[req.canal.id]));

  // Todo lo demás: autenticar, autorizar y reenviar. El cuerpo se pasa tal cual (sin parsear).
  app.use(autenticar, express.raw({ type: () => true, limit: '100kb' }), async (req, res) => {
    const ruta = req.path;
    if (!permite(req.canal, req.method, ruta)) {
      return error(res, 403, 'SIN_PERMISO', `El canal ${req.canal.id} no puede hacer ${req.method} ${ruta}.`, req.rid);
    }
    const cabeceras = {};
    for (const [k, v] of Object.entries(req.headers)) if (!NO_REENVIAR.has(k)) cabeceras[k] = v;
    cabeceras['x-canal'] = req.canal.id; // lo fija el gateway: el cliente no puede falsificarlo
    cabeceras['x-request-id'] = req.rid;
    const conCuerpo = !['GET', 'HEAD'].includes(req.method) && Buffer.isBuffer(req.body) && req.body.length > 0;
    let r;
    try {
      r = await fetchImpl(destino + req.originalUrl, {
        method: req.method,
        headers: cabeceras,
        body: conCuerpo ? req.body : undefined,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return error(res, 502, 'SERVICIO_NO_DISPONIBLE', 'El SIR no respondió.', req.rid);
    }
    r.headers.forEach((v, k) => { if (!NO_DEVOLVER.has(k)) res.set(k, v); });
    res.set('X-Request-Id', req.rid);
    res.set('X-RateLimit-Limit', String(req.canal.limitePorMinuto)); // informativo
    res.status(r.status).send(Buffer.from(await r.arrayBuffer()));
  });

  return app;
}
