import assert from 'node:assert/strict';
import { after, beforeEach, before, describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { clave, iniciarServidor } from '../soporte/servidor.js';

describe('Reservas (PostgreSQL real)', () => {
  let s;
  before(async () => { s = await iniciarServidor(); });
  after(async () => { await s.cerrar(); });
  beforeEach(async () => { await s.reiniciar(); });

  it('saldo inicial de la demo: 5 físicas, 5 disponibles', async () => {
    const d = await s.disponible();
    assert.deepEqual([d.fisico, d.comprometido, d.disponible], [5, 0, 5]);
  });

  it('dos reservas simultáneas de 4 sobre 5: solo una pasa', async () => {
    const rs = await Promise.all([s.reservar(4), s.reservar(4)]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409]);
    assert.equal(rs.find((r) => r.status === 409).cuerpo.error.codigo, 'SIN_DISPONIBILIDAD');
    const d = await s.disponible();
    assert.deepEqual([d.comprometido, d.disponible], [4, 1]);
  });

  it('20 peticiones simultáneas de 1 unidad sobre 5: pasan exactamente 5', async () => {
    const rs = await Promise.all(Array.from({ length: 20 }, () => s.reservar(1)));
    const codigos = rs.map((r) => r.status);
    assert.equal(codigos.filter((c) => c === 201).length, 5);
    assert.equal(codigos.filter((c) => c === 409).length, 15);
    const d = await s.disponible();
    assert.deepEqual([d.comprometido, d.disponible], [5, 0]);
  });

  it('repetir la petición aceptada no aparta unidades otra vez', async () => {
    const k = clave();
    const r1 = await s.reservar(4, k);
    const r2 = await s.reservar(4, k);
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 200);
    assert.equal(r2.cabeceras.get('idempotent-replayed'), 'true');
    assert.equal(r1.cuerpo.id, r2.cuerpo.id);
    assert.equal((await s.disponible()).comprometido, 4);
  });

  it('repeticiones simultáneas de la misma clave crean una sola reserva', async () => {
    const k = clave();
    const rs = await Promise.all(Array.from({ length: 8 }, () => s.reservar(2, k)));
    assert.ok(rs.every((r) => [200, 201].includes(r.status)));
    assert.equal(new Set(rs.map((r) => r.cuerpo.id)).size, 1);
    assert.equal((await s.disponible()).comprometido, 2);
  });

  it('misma clave con datos distintos es 422', async () => {
    const k = clave();
    assert.equal((await s.reservar(2, k)).status, 201);
    const r = await s.reservar(3, k);
    assert.equal(r.status, 422);
    assert.equal(r.cuerpo.error.codigo, 'CONFLICTO_DE_IDEMPOTENCIA');
    assert.equal((await s.disponible()).comprometido, 2);
  });

  it('una petición rechazada no deja rastro', async () => {
    assert.equal((await s.reservar(6)).status, 409);
    assert.equal((await s.disponible()).comprometido, 0);
  });

  it('falta Idempotency-Key o cantidad inválida: 422', async () => {
    assert.equal((await s.reservar(1, null)).status, 422);
    assert.equal((await s.reservar(0)).status, 422);
    assert.equal((await s.reservar(-3)).status, 422);
    assert.equal((await s.reservar(1.5)).status, 422);
  });

  it('producto o ubicación inexistente: 404', async () => {
    assert.equal((await s.reservar(1, clave(), 'NO-EXISTE')).status, 404);
    assert.equal((await s.reservar(1, clave(), 'CAN-DEMO-01', 'NO-EXISTE')).status, 404);
  });

  it('cancelar libera, y cancelar dos veces es seguro', async () => {
    const id = (await s.reservar(4)).cuerpo.id;
    assert.equal((await s.disponible()).disponible, 1);
    const c1 = await s.api('POST', `/reservas/${id}/cancelar`);
    assert.equal(c1.status, 200);
    assert.equal(c1.cuerpo.estado, 'CANCELADA');
    assert.equal((await s.disponible()).disponible, 5);
    assert.equal((await s.api('POST', `/reservas/${id}/cancelar`)).status, 200);
    assert.equal((await s.disponible()).disponible, 5); // no se liberó dos veces
  });

  it('confirmar es idempotente y una confirmada ya no se cancela', async () => {
    const id = (await s.reservar(2)).cuerpo.id;
    const c = await s.api('POST', `/reservas/${id}/confirmar`);
    assert.equal(c.cuerpo.estado, 'CONFIRMADA');
    assert.equal((await s.api('POST', `/reservas/${id}/confirmar`)).status, 200);
    const x = await s.api('POST', `/reservas/${id}/cancelar`);
    assert.equal(x.status, 409);
    assert.equal(x.cuerpo.error.codigo, 'TRANSICION_INVALIDA');
    const d = await s.disponible(); // confirmar consumió las 2 unidades, una sola vez
    assert.deepEqual([d.fisico, d.comprometido, d.disponible], [3, 0, 3]);
  });

  it('confirmar consume una sola vez, también con confirmaciones simultáneas', async () => {
    const id = (await s.reservar(4)).cuerpo.id;
    const rs = await Promise.all(Array.from({ length: 5 }, () => s.api('POST', `/reservas/${id}/confirmar`)));
    assert.ok(rs.every((r) => r.status === 200 && r.cuerpo.estado === 'CONFIRMADA'));
    const d = await s.disponible();
    assert.deepEqual([d.fisico, d.comprometido, d.disponible], [1, 0, 1]);
    const h = (await s.api('GET', '/inventario/movimientos?producto=CAN-DEMO-01&ubicacion=TIENDA-CHAPINERO')).cuerpo;
    const salidas = h.filter((m) => m.origen === 'reserva-confirmada');
    assert.equal(salidas.length, 1); // una sola SALIDA en el historial
    assert.deepEqual([salidas[0].tipo, salidas[0].cantidad, salidas[0].id], ['SALIDA', 4, `RES-${id}`]);
  });

  it('no se confirma si el POS ya vendió las unidades reservadas: 409 y sigue PENDIENTE', async () => {
    const id = (await s.reservar(4)).cuerpo.id;
    assert.equal((await s.movimiento('POS-CHAP-0000009', 'SALIDA', 3)).status, 201); // físico 5 -> 2
    const r = await s.api('POST', `/reservas/${id}/confirmar`);
    assert.equal(r.status, 409);
    assert.equal(r.cuerpo.error.codigo, 'SIN_EXISTENCIA_FISICA');
    assert.equal((await s.api('GET', `/reservas/${id}`)).cuerpo.estado, 'PENDIENTE'); // se deshizo la confirmación
    assert.equal((await s.disponible()).comprometido, 4);
  });

  it('cada respuesta lleva X-Request-Id (el recibido o uno nuevo)', async () => {
    const a = await s.api('GET', '/salud', { cabeceras: { 'X-Request-Id': 'traza-abc-123' } });
    assert.equal(a.cabeceras.get('x-request-id'), 'traza-abc-123');
    assert.ok((await s.api('GET', '/salud')).cabeceras.get('x-request-id'));
  });

  it('consultar una reserva (y 404 si no existe, 422 si el id no es UUID)', async () => {
    const id = (await s.reservar(1)).cuerpo.id;
    const r = await s.api('GET', `/reservas/${id}`);
    assert.equal(r.status, 200);
    assert.equal(r.cuerpo.estado, 'PENDIENTE');
    assert.equal(r.cuerpo.idempotency_key, undefined); // dato interno
    assert.equal((await s.api('GET', `/reservas/${randomUUID()}`)).status, 404);
    assert.equal((await s.api('GET', '/reservas/abc')).status, 422);
  });

  it('expiración sin esperar 15 minutos', async () => {
    const id = (await s.reservar(4)).cuerpo.id;
    assert.equal((await s.disponible()).disponible, 1);

    s.reloj.avanzar(14);
    assert.equal((await s.api('POST', '/reservas/expirar')).cuerpo.expiradas, 0); // aún no vence
    assert.equal((await s.disponible()).disponible, 1);

    s.reloj.avanzar(2); // 16 min en total
    assert.equal((await s.api('POST', '/reservas/expirar')).cuerpo.expiradas, 1);
    assert.equal((await s.api('GET', `/reservas/${id}`)).cuerpo.estado, 'EXPIRADA');
    assert.equal((await s.disponible()).disponible, 5);
    assert.equal((await s.api('POST', '/reservas/expirar')).cuerpo.expiradas, 0); // idempotente
  });

  it('confirmar una vencida aunque el barrido no haya pasado: 409 y se libera', async () => {
    const id = (await s.reservar(4)).cuerpo.id;
    s.reloj.avanzar(16);
    const r = await s.api('POST', `/reservas/${id}/confirmar`);
    assert.equal(r.status, 409);
    assert.equal(r.cuerpo.error.codigo, 'RESERVA_EXPIRADA');
    assert.equal((await s.api('GET', `/reservas/${id}`)).cuerpo.estado, 'EXPIRADA');
    assert.equal((await s.disponible()).disponible, 5);
  });

  it('confirmar una ya expirada responde RESERVA_EXPIRADA', async () => {
    const id = (await s.reservar(4)).cuerpo.id;
    s.reloj.avanzar(16);
    await s.api('POST', '/reservas/expirar');
    const r = await s.api('POST', `/reservas/${id}/confirmar`);
    assert.equal(r.status, 409);
    assert.equal(r.cuerpo.error.codigo, 'RESERVA_EXPIRADA');
  });

  it('cancelar una expirada es conflicto y no libera dos veces', async () => {
    const id = (await s.reservar(4)).cuerpo.id;
    s.reloj.avanzar(16);
    await s.api('POST', '/reservas/expirar');
    assert.equal((await s.api('POST', `/reservas/${id}/cancelar`)).status, 409);
    assert.equal((await s.disponible()).comprometido, 0);
  });

  it('tras expirar, las unidades se pueden reservar de nuevo', async () => {
    await s.reservar(5);
    assert.equal((await s.reservar(1)).status, 409);
    s.reloj.avanzar(16);
    await s.api('POST', '/reservas/expirar');
    assert.equal((await s.reservar(5)).status, 201);
  });

  it('confirmar y expirar compitiendo: solo gana uno (10 rondas)', async () => {
    for (let i = 0; i < 10; i++) {
      await s.reiniciar();
      const id = (await s.reservar(4)).cuerpo.id;
      s.reloj.avanzar(16);
      const [c] = await Promise.all([
        s.api('POST', `/reservas/${id}/confirmar`),
        s.api('POST', '/reservas/expirar'),
      ]);
      assert.equal(c.status, 409); // vencida: nunca se confirma
      assert.equal((await s.api('GET', `/reservas/${id}`)).cuerpo.estado, 'EXPIRADA');
      assert.equal((await s.disponible()).comprometido, 0); // liberada una sola vez
    }
  });

  it('JSON inválido y rutas inexistentes responden con el formato de error', async () => {
    const r = await fetch(s.base + '/reservas', { method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': clave() }, body: '{no json' });
    assert.equal(r.status, 422);
    assert.equal((await r.json()).error.codigo, 'VALIDACION');
    assert.equal((await s.api('GET', '/nada')).status, 404);
  });
});
