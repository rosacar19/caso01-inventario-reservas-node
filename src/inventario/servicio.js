// Lógica del servicio de Inventario.
//
// Regla de propiedad ("un dato, un dueño"):
//   * fisico       -> lo cambian los movimientos que reportan los sistemas dueños.
//   * comprometido -> lo cambia SOLO Reservas, mediante comprometer() y liberar().
//   * disponible   -> nunca se guarda: se calcula como fisico - comprometido.
import { ErrorNegocio } from '../errores.js';

function conDisponible(f) {
  if (!f) return null;
  const disponible = f.fisico - f.comprometido;
  return {
    producto: f.producto,
    ubicacion: f.ubicacion,
    fisico: f.fisico,
    comprometido: f.comprometido,
    disponible,
    alerta: disponible < 0,
  };
}

export async function obtenerSaldo(c, producto, ubicacion) {
  const { rows } = await c.query(
    'SELECT producto, ubicacion, fisico, comprometido FROM saldo WHERE producto = $1 AND ubicacion = $2',
    [producto, ubicacion],
  );
  return conDisponible(rows[0]);
}

export async function saldosDeProducto(c, producto) {
  const p = await c.query('SELECT 1 FROM producto WHERE codigo = $1', [producto]);
  if (p.rowCount === 0) throw new ErrorNegocio(404, 'PRODUCTO_NO_ENCONTRADO', `El producto ${producto} no existe.`);
  const { rows } = await c.query(
    'SELECT producto, ubicacion, fisico, comprometido FROM saldo WHERE producto = $1 ORDER BY ubicacion',
    [producto],
  );
  return rows.map(conDisponible);
}

async function validarExistencia(c, producto, ubicacion) {
  // En producción, un código desconocido iría a cuarentena (Homologación, solo diseñada).
  if ((await c.query('SELECT 1 FROM producto WHERE codigo = $1', [producto])).rowCount === 0)
    throw new ErrorNegocio(404, 'PRODUCTO_NO_ENCONTRADO', `El producto ${producto} no existe.`);
  if ((await c.query('SELECT 1 FROM ubicacion WHERE codigo = $1', [ubicacion])).rowCount === 0)
    throw new ErrorNegocio(404, 'UBICACION_NO_ENCONTRADA', `La ubicación ${ubicacion} no existe.`);
}

// Idempotente por id: el mismo movimiento con los mismos datos no cambia el saldo (creado=false).
export async function registrarMovimiento(c, { id, producto, ubicacion, tipo, cantidad, origen, ahora }) {
  await validarExistencia(c, producto, ubicacion);

  const ins = await c.query(
    `INSERT INTO movimiento (id, producto, ubicacion, tipo, cantidad, origen, creado_en)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING RETURNING *`,
    [id, producto, ubicacion, tipo, cantidad, origen, ahora],
  );

  if (ins.rowCount === 0) {
    const previo = (await c.query('SELECT * FROM movimiento WHERE id = $1', [id])).rows[0];
    if (
      previo.producto !== producto || previo.ubicacion !== ubicacion ||
      previo.tipo !== tipo || previo.cantidad !== cantidad
    ) {
      throw new ErrorNegocio(422, 'CONFLICTO_DE_IDEMPOTENCIA', 'Ese id de movimiento ya se usó con datos distintos.');
    }
    return { movimiento: previo, saldo: await obtenerSaldo(c, producto, ubicacion), creado: false };
  }

  if (tipo === 'ENTRADA') {
    await c.query(
      `INSERT INTO saldo (producto, ubicacion, fisico, comprometido, actualizado_en)
       VALUES ($1,$2,$3,0,$4)
       ON CONFLICT (producto, ubicacion) DO UPDATE
       SET fisico = saldo.fisico + EXCLUDED.fisico, actualizado_en = EXCLUDED.actualizado_en`,
      [producto, ubicacion, cantidad, ahora],
    );
  } else {
    // SALIDA: el físico nunca puede quedar negativo.
    const r = await c.query(
      `UPDATE saldo SET fisico = fisico - $1, actualizado_en = $2
       WHERE producto = $3 AND ubicacion = $4 AND fisico >= $1 RETURNING 1`,
      [cantidad, ahora, producto, ubicacion],
    );
    if (r.rowCount === 0) {
      // La excepción deshace también el INSERT del movimiento.
      throw new ErrorNegocio(409, 'SALIDA_EXCEDE_FISICO', 'La salida es mayor que la existencia física registrada.');
    }
  }
  return { movimiento: ins.rows[0], saldo: await obtenerSaldo(c, producto, ubicacion), creado: true };
}

// --- Solo para el servicio de Reservas (dueño de lo comprometido) -----------------

// Aparta unidades con UNA sola sentencia condicional. La condición se evalúa en el mismo
// instante en que se suma lo comprometido; PostgreSQL bloquea la fila mientras la modifica,
// así que dos reservas simultáneas se ejecutan una detrás de otra y la segunda ve el valor
// ya actualizado. Nunca queda disponible < 0.
export async function comprometer(c, producto, ubicacion, cantidad, ahora) {
  const r = await c.query(
    `UPDATE saldo SET comprometido = comprometido + $1, actualizado_en = $2
     WHERE producto = $3 AND ubicacion = $4 AND fisico - comprometido >= $1 RETURNING 1`,
    [cantidad, ahora, producto, ubicacion],
  );
  return r.rowCount === 1;
}

// Devuelve unidades apartadas (reserva cancelada o expirada).
export async function liberar(c, producto, ubicacion, cantidad, ahora) {
  await c.query(
    `UPDATE saldo SET comprometido = comprometido - $1, actualizado_en = $2
     WHERE producto = $3 AND ubicacion = $4`,
    [cantidad, ahora, producto, ubicacion],
  );
}
