#!/usr/bin/env node
// Prueba de carga corta sobre el prototipo (solo Node, sin dependencias).
// Mide latencia (p50/p95/p99) y rendimiento de:
//   - LECTURA: GET /inventario/disponibilidad
//   - ESCRITURA: POST /reservas (Idempotency-Key distinta en cada petición)
// Uso: node scripts/carga.js [segundos=10] [concurrencia=50]
// Variables: SERVICIOS_URL (def. http://localhost:8000). Apunta al servicio, no al gateway.
import { randomUUID } from 'node:crypto';

const BASE = (process.env.SERVICIOS_URL ?? 'http://localhost:8000').replace(/\/$/, '');
const SEGUNDOS = Number(process.argv[2] ?? 10);
const CONCURRENCIA = Number(process.argv[3] ?? 50);

const percentil = (ordenado, p) => ordenado[Math.min(ordenado.length - 1, Math.ceil((p / 100) * ordenado.length) - 1)];

async function escenario(nombre, peticion) {
  const lat = [];
  const estados = {};
  const fin = Date.now() + SEGUNDOS * 1000;
  const t0 = Date.now();
  await Promise.all(Array.from({ length: CONCURRENCIA }, async () => {
    while (Date.now() < fin) {
      const ini = performance.now();
      const r = await peticion();
      await r.arrayBuffer();
      lat.push(performance.now() - ini);
      estados[r.status] = (estados[r.status] ?? 0) + 1;
    }
  }));
  lat.sort((a, b) => a - b);
  const seg = (Date.now() - t0) / 1000;
  console.log(`\n${nombre}`);
  console.log(`  peticiones: ${lat.length}  (${Math.round(lat.length / seg)}/s)  concurrencia: ${CONCURRENCIA}  estados: ${JSON.stringify(estados)}`);
  console.log(`  latencia ms  p50=${percentil(lat, 50).toFixed(1)}  p95=${percentil(lat, 95).toFixed(1)}  p99=${percentil(lat, 99).toFixed(1)}  máx=${lat.at(-1).toFixed(1)}`);
  return { p95: percentil(lat, 95), estados };
}

console.log(`Carga sobre ${BASE}: ${SEGUNDOS} s por escenario, ${CONCURRENCIA} clientes simultáneos`);
await fetch(`${BASE}/admin/demo/reiniciar`, { method: 'POST' }); // datos de prueba limpios (requiere MODO_DEMO)

const lectura = await escenario('Lectura · consultar disponibilidad', () =>
  fetch(`${BASE}/inventario/disponibilidad?producto=CAN-000123&ubicacion=CEDI-BOGOTA`));

const escritura = await escenario('Escritura · crear reservas (240 unidades disponibles; el resto se rechaza con 409)', () =>
  fetch(`${BASE}/reservas`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ producto: 'CAN-000123', ubicacion: 'CEDI-BOGOTA', cantidad: 1 }),
  }));

const s = await (await fetch(`${BASE}/inventario/disponibilidad?producto=CAN-000123&ubicacion=CEDI-BOGOTA`)).json();
const errores5xx = Object.entries({ ...lectura.estados, ...escritura.estados }).filter(([c]) => c.startsWith('5'));
if (errores5xx.length || lectura.estados[200] === undefined) {
  console.error('\nLa corrida NO es válida: hubo respuestas 5xx o ninguna lectura exitosa. Revisa el servicio (DATABASE_URL, MODO_DEMO=true).');
  process.exit(1);
}

console.log(`\nIntegridad tras la carga: comprometido=${s.comprometido}  disponible=${s.disponible}  (el disponible nunca debe ser negativo)`);
await fetch(`${BASE}/admin/demo/reiniciar`, { method: 'POST' });
console.log(`\nMeta del caso: p95 < 500 ms en consulta. Lectura p95 = ${lectura.p95.toFixed(1)} ms → ${lectura.p95 < 500 ? 'cumple' : 'NO cumple'} (en este equipo, no es una medición de producción).`);
if (s.disponible < 0) process.exit(1);
