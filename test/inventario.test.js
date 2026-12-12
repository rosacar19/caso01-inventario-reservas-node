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
});
