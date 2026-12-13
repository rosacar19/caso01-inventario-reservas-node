// Lógica del servicio de Reservas.
//
// Estados:  PENDIENTE -> CONFIRMADA | CANCELADA | EXPIRADA   (los tres son finales)
//
// Todos los cambios de estado son CONDICIONALES ("solo si sigue PENDIENTE"): si dos
// operaciones compiten (confirmar vs. expirar, cancelar vs. expirar), PostgreSQL deja pasar a
// una sola y la otra se entera de que ya no aplica. Las unidades apartadas se liberan en la
// MISMA transacción que cambia el estado.
import { randomUUID } from 'node:crypto';
import { ErrorNegocio } from '../errores.js';
import * as inventario from '../inventario/servicio.js';

const obtener = async (c, id) => (await c.query('SELECT * FROM reserva WHERE id = $1', [id])).rows[0];

// Crea una reserva. Devuelve { reserva, creada }.
//  * Idempotente por `clave` (cabecera Idempotency-Key): repetir la petición devuelve la misma
//    reserva y NO aparta unidades otra vez (creada=false).
//  * Confirmar CONSUME las unidades (baja físico y comprometido, con una SALIDA en el historial).
//  * Sin disponible suficiente lanza 409 y la transacción se deshace completa (no queda ni la
//    reserva ni unidades apartadas).
export async function crear(c, { clave, producto, ubicacion, cantidad, canal, ahora, ttlMs }) {
  if (!(await inventario.obtenerSaldo(c, producto, ubicacion))) {
    throw new ErrorNegocio(404, 'SALDO_NO_ENCONTRADO', 'No hay saldo para ese producto y ubicación.');
  }

  const ins = await c.query(
    `INSERT INTO reserva (id, idempotency_key, producto, ubicacion, cantidad, estado, canal,
                          creada_en, expira_en, actualizada_en)
     VALUES ($1,$2,$3,$4,$5,'PENDIENTE',$6,$7,$8,$7)
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
    [randomUUID(), clave, producto, ubicacion, cantidad, canal, ahora, new Date(ahora.getTime() + ttlMs)],
  );

  if (ins.rowCount === 0) {
    // La clave ya existía (o la usa otra petición en curso, que PostgreSQL esperó).
    const previa = (await c.query('SELECT * FROM reserva WHERE idempotency_key = $1', [clave])).rows[0];
    if (previa.producto !== producto || previa.ubicacion !== ubicacion || previa.cantidad !== cantidad) {
      throw new ErrorNegocio(422, 'CONFLICTO_DE_IDEMPOTENCIA', 'Esa Idempotency-Key ya se usó con una petición distinta.');
    }
    return { reserva: previa, creada: false };
  }

  if (!(await inventario.comprometer(c, producto, ubicacion, cantidad, ahora))) {
    throw new ErrorNegocio(409, 'SIN_DISPONIBILIDAD', 'No hay unidades disponibles suficientes para esta reserva.');
  }
  return { reserva: ins.rows[0], creada: true };
}

export async function consultar(c, id) {
  const fila = await obtener(c, id);
  if (!fila) throw new ErrorNegocio(404, 'RESERVA_NO_ENCONTRADA', 'La reserva no existe.');
  return fila;
}

// Confirma solo si sigue PENDIENTE y no ha vencido. Devuelve { reserva } o { error }.
// El error NO se lanza aquí: si la reserva estaba vencida sin barrer, se expira y esa
// expiración debe quedar confirmada en la base antes de responder 409.
export async function confirmar(c, id, ahora) {
  const r = await c.query(
    `UPDATE reserva SET estado = 'CONFIRMADA', actualizada_en = $1
     WHERE id = $2 AND estado = 'PENDIENTE' AND expira_en > $1 RETURNING *`,
    [ahora, id],
  );
  if (r.rowCount === 1) {
    const f = r.rows[0];
    // Confirmar consume las unidades una sola vez (el UPDATE condicional solo pasa una vez).
    await inventario.consumir(c, {
      producto: f.producto, ubicacion: f.ubicacion, cantidad: f.cantidad, ahora, movimientoId: `RES-${f.id}`,
    });
    return { reserva: f };
  }

  const actual = await obtener(c, id);
  if (!actual) return { error: new ErrorNegocio(404, 'RESERVA_NO_ENCONTRADA', 'La reserva no existe.') };
  if (actual.estado === 'CONFIRMADA') return { reserva: actual }; // idempotente
  if (actual.estado === 'PENDIENTE') {
    await expirarUna(c, id, ahora); // venció por tiempo y el barrido aún no pasó
    return { error: new ErrorNegocio(409, 'RESERVA_EXPIRADA', 'La reserva venció y se liberaron las unidades.') };
  }
  if (actual.estado === 'EXPIRADA') {
    return { error: new ErrorNegocio(409, 'RESERVA_EXPIRADA', 'La reserva venció y se liberaron las unidades.') };
  }
  return { error: new ErrorNegocio(409, 'TRANSICION_INVALIDA', `No se puede confirmar una reserva ${actual.estado}.`) };
}

export async function cancelar(c, id, ahora) {
  const r = await c.query(
    `UPDATE reserva SET estado = 'CANCELADA', actualizada_en = $1
     WHERE id = $2 AND estado = 'PENDIENTE' RETURNING *`,
    [ahora, id],
  );
  if (r.rowCount === 1) {
    const f = r.rows[0];
    await inventario.liberar(c, f.producto, f.ubicacion, f.cantidad, ahora);
    return f;
  }
  const actual = await obtener(c, id);
  if (!actual) throw new ErrorNegocio(404, 'RESERVA_NO_ENCONTRADA', 'La reserva no existe.');
  if (actual.estado === 'CANCELADA') return actual; // idempotente: no libera dos veces
  throw new ErrorNegocio(409, 'TRANSICION_INVALIDA', `No se puede cancelar una reserva ${actual.estado}.`);
}

async function expirarUna(c, id, ahora) {
  const r = await c.query(
    `UPDATE reserva SET estado = 'EXPIRADA', actualizada_en = $1
     WHERE id = $2 AND estado = 'PENDIENTE' AND expira_en <= $1 RETURNING *`,
    [ahora, id],
  );
  if (r.rowCount === 0) return false;
  const f = r.rows[0];
  await inventario.liberar(c, f.producto, f.ubicacion, f.cantidad, ahora);
  return true;
}

// Barrido: expira las reservas PENDIENTES cuyo plazo ya pasó y libera sus unidades.
export async function expirarVencidas(c, ahora) {
  const r = await c.query(
    `UPDATE reserva SET estado = 'EXPIRADA', actualizada_en = $1
     WHERE estado = 'PENDIENTE' AND expira_en <= $1 RETURNING producto, ubicacion, cantidad`,
    [ahora],
  );
  // Orden fijo para que dos barridos o cancelaciones simultáneas no se bloqueen entre sí.
  const filas = [...r.rows].sort((a, b) =>
    a.producto.localeCompare(b.producto) || a.ubicacion.localeCompare(b.ubicacion));
  for (const f of filas) await inventario.liberar(c, f.producto, f.ubicacion, f.cantidad, ahora);
  return filas.length;
}
