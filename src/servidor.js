import { crearApp } from './app.js';
import { cargarConfig } from './config.js';

const config = cargarConfig();
const app = crearApp(config);
const servidor = app.listen(config.puerto, () => {
  console.log(`SIR (Inventario + Reservas) en http://localhost:${config.puerto}  modoDemo=${config.modoDemo}`);
});
const apagar = () => servidor.close(async () => { await app.cerrar(); process.exit(0); });
process.on('SIGINT', apagar);
process.on('SIGTERM', apagar);
