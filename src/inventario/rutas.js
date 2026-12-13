import { Router } from 'express';
import { ErrorNegocio, asincrono, entero, texto, validacion } from '../errores.js';
import * as servicio from './servicio.js';

export function rutasInventario(ctx) {
  const r = Router();

  // GET /inventario/disponibilidad?producto&ubicacion
  r.get('/disponibilidad', asincrono(async (req, res) => {
    const producto = texto(req.query.producto, 'producto');
    const ubicacion = texto(req.query.ubicacion, 'ubicacion');
    const saldo = await ctx.db.transaccion((c) => servicio.obtenerSaldo(c, producto, ubicacion));
    if (!saldo) throw new ErrorNegocio(404, 'SALDO_NO_ENCONTRADO', 'No hay saldo para ese producto y ubicación.');
    res.json(saldo);
  }));

  // GET /inventario/saldos?producto
  r.get('/saldos', asincrono(async (req, res) => {
    const producto = texto(req.query.producto, 'producto');
    res.json(await ctx.db.transaccion((c) => servicio.saldosDeProducto(c, producto)));
  }));

  // GET /inventario/movimientos?producto&ubicacion&limite  (historial)
  r.get('/movimientos', asincrono(async (req, res) => {
    const producto = texto(req.query.producto, 'producto');
    const ubicacion = req.query.ubicacion === undefined ? undefined : texto(req.query.ubicacion, 'ubicacion');
    const limite = req.query.limite === undefined ? 50 : Number(req.query.limite);
    if (!Number.isInteger(limite) || limite < 1 || limite > 200) throw validacion('limite debe ser un entero entre 1 y 200.');
    res.json(await ctx.db.transaccion((c) => servicio.historial(c, { producto, ubicacion, limite })));
  }));

  // POST /inventario/movimientos  (idempotente por id)
  r.post('/movimientos', asincrono(async (req, res) => {
    const b = req.body ?? {};
    const mov = {
      id: texto(b.id, 'id', { min: 8, max: 100 }),
      producto: texto(b.producto, 'producto'),
      ubicacion: texto(b.ubicacion, 'ubicacion'),
      tipo: b.tipo,
      cantidad: entero(b.cantidad, 'cantidad', { max: 1_000_000 }),
    };
    if (mov.tipo !== 'ENTRADA' && mov.tipo !== 'SALIDA') throw validacion('tipo debe ser ENTRADA o SALIDA.');
    const origen = req.get('X-Canal') ?? 'directo';
    const out = await ctx.db.transaccion((c) =>
      servicio.registrarMovimiento(c, { ...mov, origen, ahora: ctx.reloj.ahora() }));
    if (!out.creado) res.set('Idempotent-Replayed', 'true');
    res.status(out.creado ? 201 : 200).json({ movimiento: out.movimiento, saldo: out.saldo });
  }));

  return r;
}
