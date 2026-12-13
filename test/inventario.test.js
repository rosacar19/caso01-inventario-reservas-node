import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { iniciarServidor } from '../soporte/servidor.js';

describe('Inventario (PostgreSQL real)', () => {
  let s;
  before(async () => { s = await iniciarServidor(); });
  after(async () => { await s.cerrar(); });
  beforeEach(async () => { await s.reiniciar(); });

  it('consulta de saldos por producto', async () => {
    const r = await s.api('GET', '/inventario/saldos?producto=CAN-000123');
    assert.equal(r.status, 200);
    const por = Object.fromEntries(r.cuerpo.map((x) => [x.ubicacion, x]));
    assert.equal(por['TIENDA-CHAPINERO'].disponible, 3);
    assert.ok(r.cuerpo.every((x) => x.disponible === x.fisico - x.comprometido));
    assert.equal((await s.api('GET', '/inventario/saldos?producto=NO-EXISTE')).status, 404);
  });

  it('disponible se calcula, no se guarda', async () => {
    await s.reservar(2);
    const d = await s.disponible();
    assert.equal(d.disponible, d.fisico - d.comprometido);
    assert.equal(d.disponible, 3);
  });

  it('el movimiento es idempotente', async () => {
    const a = await s.movimiento('POS-CHAP-0000001', 'ENTRADA', 10);
    const b = await s.movimiento('POS-CHAP-0000001', 'ENTRADA', 10);
    assert.equal(a.status, 201);
    assert.equal(b.status, 200);
    assert.equal(b.cabeceras.get('idempotent-replayed'), 'true');
    assert.equal((await s.disponible()).fisico, 15);
  });

  it('mismo id con datos distintos: 422', async () => {
    assert.equal((await s.movimiento('POS-CHAP-0000002', 'ENTRADA', 10)).status, 201);
    assert.equal((await s.movimiento('POS-CHAP-0000002', 'ENTRADA', 99)).status, 422);
    assert.equal((await s.disponible()).fisico, 15);
  });

  it('salida mayor que el físico: 409 y no deja rastro', async () => {
    const r = await s.movimiento('POS-CHAP-0000003', 'SALIDA', 6);
    assert.equal(r.status, 409);
    assert.equal(r.cuerpo.error.codigo, 'SALIDA_EXCEDE_FISICO');
    assert.equal((await s.disponible()).fisico, 5);
    assert.equal((await s.movimiento('POS-CHAP-0000003', 'SALIDA', 1)).status, 201); // el intento fallido se deshizo
  });

  it('venta del POS sobre unidades reservadas: alerta y bloqueo, sin cancelar nada', async () => {
    await s.reservar(4);
    assert.equal((await s.movimiento('POS-CHAP-0000004', 'SALIDA', 3)).status, 201);
    const d = await s.disponible();
    assert.deepEqual([d.fisico, d.comprometido, d.disponible, d.alerta], [2, 4, -2, true]);
    assert.equal((await s.reservar(1)).status, 409);
    assert.equal((await s.disponible()).comprometido, 4);
  });

  it('entrada crea saldo nuevo; producto/ubicación inexistente 404; cantidad 0 es 422', async () => {
    assert.equal((await s.movimiento('WMS-0000001', 'ENTRADA', 7, 'CAN-DEMO-01', 'CEDI-MEDELLIN')).status, 201);
    assert.equal((await s.movimiento('WMS-0000002', 'ENTRADA', 7, 'NO-EXISTE')).status, 404);
    assert.equal((await s.movimiento('WMS-0000003', 'ENTRADA', 7, 'CAN-DEMO-01', 'NO-EXISTE')).status, 404);
    assert.equal((await s.movimiento('WMS-0000004', 'ENTRADA', 0)).status, 422);
    assert.equal((await s.movimiento('WMS-0000005', 'AJUSTE', 1)).status, 422);
  });

  it('historial: incluye la carga inicial y los movimientos, del más reciente al más antiguo', async () => {
    await s.movimiento('POS-CHAP-0000010', 'ENTRADA', 2);
    await s.movimiento('POS-CHAP-0000011', 'SALIDA', 1);
    const r = await s.api('GET', '/inventario/movimientos?producto=CAN-DEMO-01&ubicacion=TIENDA-CHAPINERO');
    assert.equal(r.status, 200);
    assert.deepEqual(r.cuerpo.map((m) => m.id), ['POS-CHAP-0000011', 'POS-CHAP-0000010', 'SEED-CAN-DEMO-01-TIENDA-CHAPINERO']);
    assert.deepEqual(r.cuerpo.map((m) => [m.tipo, m.cantidad]), [['SALIDA', 1], ['ENTRADA', 2], ['ENTRADA', 5]]);
    assert.equal(r.cuerpo[2].origen, 'carga-inicial');
  });

  it('historial: filtra por ubicación, respeta el límite y valida', async () => {
    const todas = await s.api('GET', '/inventario/movimientos?producto=CAN-000123');
    assert.ok(todas.cuerpo.length >= 3 && new Set(todas.cuerpo.map((m) => m.ubicacion)).size >= 3);
    const una = await s.api('GET', '/inventario/movimientos?producto=CAN-000123&ubicacion=CEDI-BOGOTA');
    assert.ok(una.cuerpo.every((m) => m.ubicacion === 'CEDI-BOGOTA'));
    assert.equal((await s.api('GET', '/inventario/movimientos?producto=CAN-000123&limite=1')).cuerpo.length, 1);
    assert.equal((await s.api('GET', '/inventario/movimientos?producto=CAN-000123&limite=0')).status, 422);
    assert.equal((await s.api('GET', '/inventario/movimientos?producto=CAN-000123&limite=500')).status, 422);
    assert.equal((await s.api('GET', '/inventario/movimientos')).status, 422);
    assert.equal((await s.api('GET', '/inventario/movimientos?producto=NO-EXISTE')).status, 404);
  });

  it('los movimientos rechazados no aparecen en el historial', async () => {
    await s.movimiento('POS-CHAP-0000012', 'SALIDA', 99);
    const h = (await s.api('GET', '/inventario/movimientos?producto=CAN-DEMO-01&ubicacion=TIENDA-CHAPINERO')).cuerpo;
    assert.ok(!h.some((m) => m.id === 'POS-CHAP-0000012'));
  });
});
