// Soporte de pruebas: PostgreSQL REAL y servidor HTTP real (puerto libre).
// Las pruebas de concurrencia necesitan peticiones y conexiones simultáneas de verdad.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { crearApp } from '../src/app.js';
import { cargarConfig } from '../src/config.js';
import { RelojFijo } from '../src/reloj.js';

export const URL_BD = process.env.TEST_DATABASE_URL ?? 'postgresql://sir:sir-local@localhost:5432/sir_test';
export const clave = () => 'k-' + randomUUID().replaceAll('-', '');

export async function iniciarServidor() {
  const c = new pg.Client({ connectionString: URL_BD });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.query(await readFile('db/schema.sql', 'utf8'));
  await c.end();

  const reloj = new RelojFijo();
  const app = crearApp(cargarConfig({
    databaseUrl: URL_BD, modoDemo: true, logPeticiones: false, intervaloBarridoSegundos: 0, // el barrido se invoca a mano
    seedSql: 'db/seed.sql',
  }), reloj);
  const srv = await new Promise((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;

  const api = async (metodo, ruta, { cuerpo, cabeceras } = {}) => {
    const r = await fetch(base + ruta, {
      method: metodo,
      headers: { 'content-type': 'application/json', ...cabeceras },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    return { status: r.status, cabeceras: r.headers, cuerpo: texto ? JSON.parse(texto) : null };
  };

  const servidor = {
    base, reloj, api,
    // Deja datos de prueba recién cargados y el reloj en reposo.
    async reiniciar() { const r = await api('POST', '/admin/demo/reiniciar'); if (r.status !== 200) throw new Error('reinicio falló'); },
    async disponible(producto = 'CAN-DEMO-01', ubicacion = 'TIENDA-CHAPINERO') {
      const r = await api('GET', `/inventario/disponibilidad?producto=${producto}&ubicacion=${ubicacion}`);
      if (r.status !== 200) throw new Error(`disponibilidad ${r.status}`);
      return r.cuerpo;
    },
    reservar: (cantidad, k = clave(), producto = 'CAN-DEMO-01', ubicacion = 'TIENDA-CHAPINERO') =>
      api('POST', '/reservas', { cuerpo: { producto, ubicacion, cantidad }, cabeceras: k === null ? {} : { 'Idempotency-Key': k } }),
    movimiento: (id, tipo, cantidad, producto = 'CAN-DEMO-01', ubicacion = 'TIENDA-CHAPINERO') =>
      api('POST', '/inventario/movimientos', { cuerpo: { id, producto, ubicacion, tipo, cantidad } }),
    async cerrar() { await new Promise((ok) => srv.close(ok)); await app.cerrar(); },
  };
  await servidor.reiniciar();
  return servidor;
}
