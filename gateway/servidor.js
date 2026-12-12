import { crearGateway } from './app.js';

const puerto = Number(process.env.PORT ?? 8080);
const servidor = crearGateway().listen(puerto, () =>
  console.log(`API gateway (simulado) en http://localhost:${puerto}  →  ${process.env.SERVICIOS_URL ?? 'http://localhost:8000'}`));
process.on('SIGINT', () => servidor.close(() => process.exit(0)));
process.on('SIGTERM', () => servidor.close(() => process.exit(0)));
