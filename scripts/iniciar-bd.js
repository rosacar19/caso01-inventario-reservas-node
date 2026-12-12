// Crea las tablas y carga los datos de prueba (db/schema.sql + db/seed.sql).
// Uso: DATABASE_URL=postgresql://... node scripts/iniciar-bd.js
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { cargarConfig } from '../src/config.js';

const { databaseUrl } = cargarConfig();
const cliente = new pg.Client({ connectionString: databaseUrl });
// Espera a que PostgreSQL acepte conexiones (útil justo después de arrancar el contenedor).
for (let i = 0; ; i++) {
  try { await cliente.connect(); break; } catch (e) {
    if (i >= 30) { console.error('No se pudo conectar a PostgreSQL:', e.message); process.exit(1); }
    await new Promise((r) => setTimeout(r, 1000));
  }
}
await cliente.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
await cliente.query(await readFile('db/schema.sql', 'utf8'));
await cliente.query(await readFile('db/seed.sql', 'utf8'));
await cliente.end();
console.log('Base de datos lista (tablas + datos de prueba).');
