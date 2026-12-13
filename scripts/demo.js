#!/usr/bin/env node
// Demostración mínima del Caso 01 (solo Node.js, sin dependencias).
//   1. Parte de 5 unidades.
//   2. Envía DOS reservas simultáneas de 4 unidades cada una (por el API gateway).
//   3. Repite la petición aceptada (misma Idempotency-Key).
//   4. Cancela y comprueba el saldo disponible.
//   5. Prueba de expiración SIN esperar 15 minutos (reloj de demostración).
//   6. Extra: confirmar consume las unidades una sola vez y el historial lo muestra.
// Variables: GATEWAY_URL (def. http://localhost:8080), SERVICIOS_URL (def. http://localhost:8000)
import { randomUUID } from 'node:crypto';

const GATEWAY = (process.env.GATEWAY_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const SERVICIOS = (process.env.SERVICIOS_URL ?? 'http://localhost:8000').replace(/\/$/, '');
const API_KEY = 'demo-saas-key'; // canal: SaaS web
const PRODUCTO = 'CAN-DEMO-01';
const UBICACION = 'TIENDA-CHAPINERO';
const fallos = [];

async function llamar(base, metodo, ruta, cuerpo, cabeceras = {}) {
  const r = await fetch(base + ruta, {
    method: metodo,
    headers: { 'content-type': 'application/json', ...cabeceras },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(15_000),
  });
  const t = await r.text();
  return { status: r.status, cuerpo: t ? JSON.parse(t) : null, cab: r.headers };
}
const porGateway = (m, ruta, cuerpo, extra) => llamar(GATEWAY, m, ruta, cuerpo, { 'X-API-Key': API_KEY, ...extra });
const reservar = (cantidad, k) =>
  porGateway('POST', '/reservas', { producto: PRODUCTO, ubicacion: UBICACION, cantidad }, { 'Idempotency-Key': k });
const saldo = async () =>
  (await porGateway('GET', `/inventario/disponibilidad?producto=${PRODUCTO}&ubicacion=${UBICACION}`)).cuerpo;

async function mostrarSaldo(titulo) {
  const s = await saldo();
  console.log(`    Saldo ${titulo}: físico=${s.fisico}  comprometido=${s.comprometido}  disponible=${s.disponible}`);
  return s;
}
function verificar(condicion, texto) {
  console.log(`    ${condicion ? '✔' : '✘'} ${texto}`);
  if (!condicion) fallos.push(texto);
}
const titulo = (n, t) => console.log(`\n── Paso ${n}: ${t}`);

async function main() {
  console.log('DEMOSTRACIÓN MÍNIMA · Caso 01 · Inventario y reservas entre canales');
  console.log(`  API gateway: ${GATEWAY}   Servicios: ${SERVICIOS}`);

  titulo(0, 'Reiniciar datos de prueba y reloj (solo modo demostración)');
  let r = await llamar(SERVICIOS, 'POST', '/admin/demo/reiniciar');
  verificar(r.status === 200, `datos de prueba cargados (HTTP ${r.status})`);

  titulo(1, 'Punto de partida: 5 unidades');
  let s = await mostrarSaldo('inicial');
  verificar(s.fisico === 5 && s.disponible === 5, 'hay 5 unidades físicas y 5 disponibles');

  titulo(2, 'Dos reservas simultáneas de 4 unidades cada una');
  const claves = [1, 2].map((i) => `demo-simultanea-${i}-${randomUUID().slice(0, 8)}`);
  const res = await Promise.all(claves.map((k) => reservar(4, k))); // salen al mismo tiempo
  res.forEach((x, i) => {
    const detalle = x.status === 201 ? `reserva ${x.cuerpo.id.slice(0, 8)}… ${x.cuerpo.estado}` : x.cuerpo.error.codigo;
    console.log(`    Petición ${i + 1} → HTTP ${x.status}  ${detalle}`);
  });
  verificar(JSON.stringify(res.map((x) => x.status).sort()) === '[201,409]',
    'exactamente una fue aceptada (201) y la otra rechazada (409)');
  s = await mostrarSaldo('después');
  verificar(s.comprometido === 4 && s.disponible === 1, 'quedan 4 comprometidas y 1 disponible (nunca negativo)');
  const idx = res.findIndex((x) => x.status === 201);
  const aceptada = res[idx].cuerpo;

  titulo(3, 'Repetir la petición aceptada (misma Idempotency-Key)');
  r = await reservar(4, claves[idx]);
  console.log(`    Repetición → HTTP ${r.status}  reserva ${r.cuerpo.id.slice(0, 8)}…  Idempotent-Replayed=${r.cab.get('idempotent-replayed')}`);
  verificar(r.status === 200 && r.cuerpo.id === aceptada.id, 'misma reserva, no se creó otra');
  s = await mostrarSaldo('tras la repetición');
  verificar(s.comprometido === 4 && s.disponible === 1, 'el saldo no cambió (no se apartó dos veces)');
  r = await reservar(3, claves[idx]);
  verificar(r.status === 422, `misma clave con datos distintos se rechaza (HTTP ${r.status})`);

  titulo(4, 'Cancelar y comprobar el saldo disponible');
  r = await porGateway('POST', `/reservas/${aceptada.id}/cancelar`);
  console.log(`    Cancelar → HTTP ${r.status}  estado ${r.cuerpo.estado}`);
  verificar(r.status === 200 && r.cuerpo.estado === 'CANCELADA', 'la reserva quedó CANCELADA');
  s = await mostrarSaldo('tras cancelar');
  verificar(s.comprometido === 0 && s.disponible === 5, 'las 4 unidades volvieron: disponible = 5');
  r = await porGateway('POST', `/reservas/${aceptada.id}/cancelar`);
  verificar(r.status === 200 && (await saldo()).disponible === 5, 'cancelar otra vez es seguro (no libera dos veces)');

  titulo(5, 'Expiración sin esperar 15 minutos');
  r = await reservar(4, `demo-expira-${randomUUID().slice(0, 8)}`);
  const nueva = r.cuerpo;
  console.log(`    Nueva reserva de 4 → HTTP ${r.status}  ${nueva.estado}  vence ${nueva.expira_en}`);
  verificar(r.status === 201, 'reserva PENDIENTE creada con plazo de 15 minutos');
  await mostrarSaldo('con la reserva pendiente');
  r = await llamar(SERVICIOS, 'POST', '/admin/demo/reloj/avanzar', { minutos: 16 });
  console.log(`    Reloj de demostración adelantado 16 min → ahora = ${r.cuerpo.ahora}`);
  r = await llamar(SERVICIOS, 'POST', '/reservas/expirar');
  console.log(`    Barrido de reservas vencidas → HTTP ${r.status}`);
  r = await porGateway('GET', `/reservas/${nueva.id}`);
  verificar(r.cuerpo.estado === 'EXPIRADA', `la reserva quedó ${r.cuerpo.estado}`);
  s = await mostrarSaldo('tras expirar');
  verificar(s.disponible === 5, 'las unidades se liberaron: disponible = 5');
  r = await porGateway('POST', `/reservas/${nueva.id}/confirmar`);
  verificar(r.status === 409 && r.cuerpo.error.codigo === 'RESERVA_EXPIRADA',
    `confirmar una reserva expirada se rechaza (HTTP ${r.status} ${r.cuerpo.error.codigo})`);

  titulo(6, 'Extra: confirmar consume las unidades una sola vez, y el historial lo muestra');
  await llamar(SERVICIOS, 'POST', '/admin/demo/reiniciar');
  r = await reservar(2, `demo-confirma-${randomUUID().slice(0, 8)}`);
  const aConfirmar = r.cuerpo;
  r = await porGateway('POST', `/reservas/${aConfirmar.id}/confirmar`);
  console.log(`    Confirmar → HTTP ${r.status}  estado ${r.cuerpo.estado}`);
  s = await mostrarSaldo('tras confirmar');
  verificar(s.fisico === 3 && s.comprometido === 0 && s.disponible === 3, 'se consumieron 2 unidades: físico = 3, comprometido = 0');
  r = await porGateway('POST', `/reservas/${aConfirmar.id}/confirmar`);
  s = await saldo();
  verificar(r.status === 200 && s.fisico === 3, 'confirmar otra vez no consume de nuevo (físico sigue en 3)');
  r = await llamar(SERVICIOS, 'GET', `/inventario/movimientos?producto=${PRODUCTO}&ubicacion=${UBICACION}`);
  r.cuerpo.forEach((m) => console.log(`    historial: ${m.tipo.padEnd(7)} ${m.cantidad}  origen=${m.origen}  id=${m.id.slice(0, 24)}`));
  verificar(r.cuerpo.filter((m) => m.origen === 'reserva-confirmada').length === 1, 'el historial tiene una sola SALIDA por la reserva confirmada');

  titulo(7, 'Restablecer datos y reloj');
  await llamar(SERVICIOS, 'POST', '/admin/demo/reiniciar');
  console.log('    Datos y reloj restablecidos.');

  console.log('\n' + '═'.repeat(60));
  if (fallos.length) {
    console.log(`RESULTADO: FALLÓ (${fallos.length} verificación(es)):`);
    fallos.forEach((f) => console.log('  -', f));
    process.exit(1);
  }
  console.log('RESULTADO: TODAS LAS VERIFICACIONES PASARON');
}

main().catch((e) => {
  console.error(`No se pudo completar la demostración: ${e.cause?.message ?? e.message}. ¿Están arriba los servicios y el gateway?`);
  process.exit(2);
});
