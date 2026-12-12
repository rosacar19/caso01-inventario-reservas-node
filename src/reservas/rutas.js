import { Router } from 'express';
import { asincrono, entero, texto, uuid, validacion } from '../errores.js';
import * as servicio from './servicio.js';

// La clave de idempotencia es interna: no forma parte del contrato.
const publica = ({ idempotency_key, ...resto }) => resto;

export function rutasReservas(ctx) {
  const r = Router();

  // POST /reservas  (requiere Idempotency-Key)
  r.post('/', asincrono(async (req, res) => {
    const clave = req.get('Idempotency-Key');
    if (!clave) throw validacion('Falta la cabecera Idempotency-Key.');
    texto(clave, 'Idempotency-Key', { min: 8, max: 100 });
    const b = req.body ?? {};
    const datos = {
      producto: texto(b.producto, 'producto'),
      ubicacion: texto(b.ubicacion, 'ubicacion'),
      cantidad: entero(b.cantidad, 'cantidad', { max: 10_000 }),
    };
    const { reserva, creada } = await ctx.db.transaccion((c) =>
      servicio.crear(c, {
        clave, ...datos,
        canal: req.get('X-Canal') ?? 'directo',
        ahora: ctx.reloj.ahora(),
        ttlMs: ctx.config.ttlReservaMinutos * 60_000,
      }));
    if (creada) {
      res.set('Location', `/reservas/${reserva.id}`);
    } else {
      res.set('Idempotent-Replayed', 'true');
    }
    res.status(creada ? 201 : 200).json(publica(reserva));
  }));

  // POST /reservas/expirar  (barrido; tarea interna, el gateway no lo expone)
  r.post('/expirar', asincrono(async (_req, res) => {
    const expiradas = await ctx.db.transaccion((c) => servicio.expirarVencidas(c, ctx.reloj.ahora()));
    res.json({ expiradas });
  }));

  r.get('/:id', asincrono(async (req, res) => {
    const id = uuid(req.params.id, 'id');
    res.json(publica(await ctx.db.transaccion((c) => servicio.consultar(c, id))));
  }));

  r.post('/:id/confirmar', asincrono(async (req, res) => {
    const id = uuid(req.params.id, 'id');
    const { reserva, error } = await ctx.db.transaccion((c) => servicio.confirmar(c, id, ctx.reloj.ahora()));
    if (error) throw error; // se lanza tras confirmar la transacción (la expiración queda guardada)
    res.json(publica(reserva));
  }));

  r.post('/:id/cancelar', asincrono(async (req, res) => {
    const id = uuid(req.params.id, 'id');
    res.json(publica(await ctx.db.transaccion((c) => servicio.cancelar(c, id, ctx.reloj.ahora()))));
  }));

  return r;
}
