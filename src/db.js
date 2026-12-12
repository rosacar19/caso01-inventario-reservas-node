import pg from 'pg';

export class BaseDatos {
  constructor(url, max = 20) {
    this.pool = new pg.Pool({ connectionString: url, max });
  }

  // Ejecuta fn dentro de UNA transacción: confirma si termina bien, deshace si lanza.
  async transaccion(fn) {
    const cliente = await this.pool.connect();
    try {
      await cliente.query('BEGIN');
      const resultado = await fn(cliente);
      await cliente.query('COMMIT');
      return resultado;
    } catch (e) {
      await cliente.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      cliente.release();
    }
  }

  async cerrar() {
    await this.pool.end();
  }
}
