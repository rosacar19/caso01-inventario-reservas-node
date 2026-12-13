// Configuración leída de variables de entorno.
export function cargarConfig(sobrescribir = {}) {
  const e = process.env;
  return {
    databaseUrl: e.DATABASE_URL ?? 'postgresql://sir:sir-local@localhost:5432/sir',
    ttlReservaMinutos: Number(e.TTL_RESERVA_MINUTOS ?? 15),
    modoDemo: (e.MODO_DEMO ?? 'false').toLowerCase() === 'true',
    intervaloBarridoSegundos: Number(e.INTERVALO_BARRIDO_SEGUNDOS ?? 30),
    seedSql: e.SEED_SQL ?? 'db/seed.sql',
    poolMax: Number(e.POOL_MAX ?? 20),
    puerto: Number(e.PORT ?? 8000),
    logPeticiones: (e.LOG_PETICIONES ?? 'true').toLowerCase() === 'true',
    ...sobrescribir,
  };
}
