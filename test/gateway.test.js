import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crearGateway } from '../gateway/app.js';

// Gateway contra un "SIR" simulado: no hace falta base de datos.
async function montar(fetchImpl) {
  const visto = {};
  const falso = fetchImpl ?? (async (url, init) => {
    visto.url = url; visto.metodo = init.method;
    visto.h = Object.fromEntries(Object.entries(init.headers));
    visto.cuerpo = init.body ? Buffer.from(init.body).toString() : null;
    return new Response(JSON.stringify({ ok: true }), { status: 201, headers: { 'content-type': 'application/json', Location: '/reservas/x' } });
  });
  const srv = await new Promise((ok) => { const x = crearGateway({ serviciosUrl: 'http://sir', fetchImpl: falso }).listen(0, '127.0.0.1', () => ok(x)); });
  const base = () => `http://127.0.0.1:${srv.address().port}`;
  const llamar = (metodo, ruta, { llave, cuerpo, cabeceras } = {}) => fetch(base() + ruta, {
    method: metodo,
    headers: { 'content-type': 'application/json', ...(llave ? { 'X-API-Key': llave } : {}), ...cabeceras },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  return { visto, llamar, cerrar: () => srv.close() };
}

describe('API gateway simulado', () => {
  it('sin API key: 401', async () => {
    const g = await montar();
    const r = await g.llamar('POST', '/reservas', { cuerpo: {} });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error.codigo, 'NO_AUTENTICADO');
    assert.deepEqual(g.visto, {});
    g.cerrar();
  });

  it('API key desconocida: 401', async () => {
    const g = await montar();
    assert.equal((await g.llamar('GET', '/inventario/saldos?producto=A', { llave: 'x' })).status, 401);
    g.cerrar();
  });

  it('SaaS no puede reportar movimientos: 403 y no llega al SIR', async () => {
    const g = await montar();
    const r = await g.llamar('POST', '/inventario/movimientos', { llave: 'demo-saas-key', cuerpo: {} });
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error.codigo, 'SIN_PERMISO');
    assert.deepEqual(g.visto, {});
    g.cerrar();
  });

  it('el historial de movimientos lo ven POS y WMS, no el SaaS', async () => {
    const g = await montar();
    const ruta = '/inventario/movimientos?producto=CAN-000123';
    assert.equal((await g.llamar('GET', ruta, { llave: 'demo-saas-key' })).status, 403);
    assert.equal((await g.llamar('GET', ruta, { llave: 'demo-pos-key' })).status, 201); // respuesta del SIR simulado
    assert.equal((await g.llamar('GET', ruta, { llave: 'demo-wms-key' })).status, 201);
    g.cerrar();
  });

  it('WMS no puede reservar: 403', async () => {
    const g = await montar();
    assert.equal((await g.llamar('POST', '/reservas', { llave: 'demo-wms-key', cuerpo: {} })).status, 403);
    g.cerrar();
  });

  it('las rutas internas nunca se enrutan, con ninguna llave', async () => {
    const g = await montar();
    for (const ruta of ['/reservas/expirar', '/admin/demo/reiniciar', '/admin/demo/reloj/avanzar']) {
      for (const llave of ['demo-saas-key', 'demo-pos-key', 'demo-wms-key']) {
        assert.equal((await g.llamar('POST', ruta, { llave, cuerpo: {} })).status, 403, `${ruta} ${llave}`);
      }
    }
    assert.deepEqual(g.visto, {});
    g.cerrar();
  });

  it('reenvía con el canal fijado por el gateway y sin exponer la API key', async () => {
    const g = await montar();
    const r = await g.llamar('POST', '/reservas', {
      llave: 'demo-pos-key', cuerpo: { a: 1 }, cabeceras: { 'X-Canal': 'falsificado', 'Idempotency-Key': 'abc-12345' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.headers.get('location'), '/reservas/x');
    assert.equal(g.visto.h['x-canal'], 'pos-tienda'); // lo fija el gateway, no el cliente
    assert.equal(g.visto.h['x-api-key'], undefined);
    assert.equal(g.visto.h['idempotency-key'], 'abc-12345');
    assert.equal(g.visto.h['x-request-id'], r.headers.get('x-request-id'));
    assert.equal(g.visto.cuerpo, '{"a":1}');
    assert.equal(r.headers.get('x-ratelimit-limit'), '300');
    g.cerrar();
  });

  it('identidad fija por canal', async () => {
    const g = await montar();
    const a = await (await g.llamar('GET', '/gateway/identidad', { llave: 'demo-saas-key' })).json();
    const b = await (await g.llamar('GET', '/gateway/identidad', { llave: 'demo-wms-key' })).json();
    assert.equal(a.canal, 'saas-web');
    assert.equal(b.canal, 'wms-centros');
    assert.notDeepEqual(a, b);
    assert.deepEqual(a, await (await g.llamar('GET', '/gateway/identidad', { llave: 'demo-saas-key' })).json());
    assert.equal((await g.llamar('GET', '/gateway/identidad')).status, 401);
    g.cerrar();
  });

  it('502 si el SIR no responde', async () => {
    const g = await montar(async () => { throw new Error('caído'); });
    const r = await g.llamar('GET', '/inventario/saldos?producto=A', { llave: 'demo-pos-key' });
    assert.equal(r.status, 502);
    g.cerrar();
  });
});
