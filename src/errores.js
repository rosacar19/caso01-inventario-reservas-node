export class ErrorNegocio extends Error {
  constructor(status, codigo, mensaje) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
  }
}

export const validacion = (mensaje) => new ErrorNegocio(422, 'VALIDACION', mensaje);

// Envuelve un handler async para que sus errores lleguen al manejador de Express.
export const asincrono = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function manejadorDeErrores(err, req, res, _next) {
  if (err instanceof ErrorNegocio) {
    return res.status(err.status).json({ error: { codigo: err.codigo, mensaje: err.message } });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(422).json({ error: { codigo: 'VALIDACION', mensaje: 'El cuerpo no es JSON válido.' } });
  }
  console.error(err);
  res.status(500).json({ error: { codigo: 'ERROR_INTERNO', mensaje: 'Error interno.' } });
}

export function noEncontrado(req, res) {
  res.status(404).json({ error: { codigo: 'RUTA_NO_ENCONTRADA', mensaje: 'La ruta no existe.' } });
}

// --- validaciones de entrada (sin dependencias) ---
export function texto(valor, nombre, { min = 1, max = 100 } = {}) {
  if (typeof valor !== 'string' || valor.length < min || valor.length > max) {
    throw validacion(`${nombre} debe ser texto de ${min} a ${max} caracteres.`);
  }
  return valor;
}

export function entero(valor, nombre, { max }) {
  if (!Number.isInteger(valor) || valor < 1 || valor > max) {
    throw validacion(`${nombre} debe ser un entero entre 1 y ${max}.`);
  }
  return valor;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuid(valor, nombre) {
  if (!UUID.test(valor ?? '')) throw validacion(`${nombre} debe ser un UUID.`);
  return valor;
}
