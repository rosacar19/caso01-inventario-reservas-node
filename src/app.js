// Aplicación: los dos servicios lógicos (Inventario y Reservas) en un solo despliegue.
//
// Decisión (supuesto S12): en el prototipo se despliegan juntos y comparten UNA base de datos,
// porque reservar exige subir lo comprometido y crear la reserva en una sola transacción
// atómica. Tienen carpetas y contratos OpenAPI separados: Reservas solo toca lo comprometido a
// través de inventario/servicio.js (comprometer / liberar).
import { randomUUID } from 'node:crypto';
import express from 'express';
import { BaseDatos } from './db.js';
import { rutasDemo } from './demo.js';
import { manejadorDeErrores, noEncontrado } from './errores.js';
import { rutasInventario } from './inventario/rutas.js';
import { Reloj } from './reloj.js';
import { rutasReservas } from './reservas/rutas.js';
import * as reservas from './reservas/servicio.js';

export function crearApp(config, reloj = new Reloj()) {
  const db = new BaseDatos(config.databaseUrl, config.poolMax);
  const ctx = { config, db, reloj };

  const app = express();
  app.disable('x-powered-by');
  // Trazabilidad: cada petición lleva un id (el del gateway si viene) que se devuelve y se registra.
  app.use((req, res, next) => {
    const inicio = process.hrtime.bigint();
    req.id = req.get('X-Request-Id') ?? randomUUID();
    res.set('X-Request-Id', req.id);
    if (config.logPeticiones) {
      res.on('finish', () => console.log(JSON.stringify({
        ts: new Date().toISOString(), request_id: req.id, canal: req.get('X-Canal') ?? 'directo',
        metodo: req.method, ruta: req.originalUrl.split('?')[0], status: res.statusCode,
        ms: Math.round(Number(process.hrtime.bigint() - inicio) / 1e5) / 10,
      })));
    }
    next();
  });
  app.use(express.json({ limit: '100kb' }));

  app.get('/salud', (_req, res) => res.json({ estado: 'ok' }));
  app.use('/inventario', rutasInventario(ctx));
  app.use('/reservas', rutasReservas(ctx));
  if (config.modoDemo) app.use('/admin/demo', rutasDemo(ctx));
  app.use(noEncontrado);
  app.use(manejadorDeErrores);

  // Barrido periódico de reservas vencidas. Nunca debe tumbar el servicio.
  let temporizador = null;
  if (config.intervaloBarridoSegundos > 0) {
    temporizador = setInterval(async () => {
      try {
        const n = await db.transaccion((c) => reservas.expirarVencidas(c, reloj.ahora()));
        if (n) console.log(`Barrido: ${n} reservas expiradas`);
      } catch (e) {
        console.error('Falló el barrido de reservas vencidas', e);
      }
    }, config.intervaloBarridoSegundos * 1000);
    temporizador.unref();
  }

  app.cerrar = async () => {
    if (temporizador) clearInterval(temporizador);
    await db.cerrar();
  };
  return app;
}
