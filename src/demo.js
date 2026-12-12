// Endpoints SOLO para la demostración (se montan únicamente con MODO_DEMO=true).
// Permiten reiniciar los datos de prueba y "avanzar" el reloj para comprobar la expiración
// sin esperar 15 minutos. El gateway no los enruta.
import { readFile } from 'node:fs/promises';
import { Router } from 'express';
import { asincrono, validacion } from './errores.js';

export function rutasDemo(ctx) {
  const r = Router();

  r.post('/reiniciar', asincrono(async (_req, res) => {
    const sql = await readFile(ctx.config.seedSql, 'utf8');
    await ctx.db.transaccion((c) => c.query(sql)); // varias sentencias, sin parámetros
    ctx.reloj.reiniciar();
    res.json({ estado: 'datos de prueba cargados', ahora: ctx.reloj.ahora() });
  }));

  r.get('/reloj', (_req, res) => res.json({ ahora: ctx.reloj.ahora() }));

  r.post('/reloj/avanzar', (req, res) => {
    const m = req.body?.minutos;
    if (typeof m !== 'number' || !(m > 0) || m > 1440) throw validacion('minutos debe ser un número entre 0 y 1440.');
    res.json({ ahora: ctx.reloj.avanzar(m) });
  });

  return r;
}
