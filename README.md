# Caso 01 · Inventario y reservas entre canales (prototipo en Node.js)

Prototipo local del **SIR** (Servicio de Inventario y Reservas): dos servicios lógicos
(**Inventario** y **Reservas**), un **API gateway simulado** y **PostgreSQL** con datos de prueba.
Todo corre en tu computador. Requiere **Node.js 20 o superior** (probado en 22).

```
 SaaS web ─┐                       ┌─────────── SIR (un despliegue, S12) ───────────┐
 POS      ─┼─► API gateway ───────►│  /inventario ◄─ comprometer / consumir ─ /reservas │
 WMS      ─┘   (simulado, :8080)   │            └──────── PostgreSQL ────────┘        │
                                   └────────────────────  (:8000)  ─────────────────┘
```

## Cómo ejecutarlo (macOS, Terminal)

### Opción A · Todo con Docker Desktop (la más corta)
```bash
cd caso01-inventario-reservas-node
docker compose up --build                       # db + servicios (:8000) + gateway (:8080)
# en otra pestaña de la Terminal:
docker compose --profile demo run --rm demo     # demostración mínima
docker compose down -v                          # apagar y borrar datos
```

### Opción B · Node en tu Mac + solo PostgreSQL en Docker
```bash
cd caso01-inventario-reservas-node
npm install

# 1) PostgreSQL local en un contenedor
docker run -d --name sir-pg -p 5432:5432 \
  -e POSTGRES_USER=sir -e POSTGRES_PASSWORD=sir-local -e POSTGRES_DB=sir postgres:16

# 2) Crear tablas y cargar datos de prueba
npm run bd:iniciar

# 3) Servicios (terminal 1)
npm run servicios            # http://localhost:8000  (MODO_DEMO=true)

# 4) API gateway (terminal 2)
npm run gateway              # http://localhost:8080

# 5) Demostración (terminal 3)
npm run demo
```

### Opción C · Todo con Homebrew (sin Docker)
```bash
brew install node postgresql@16 && brew services start postgresql@16
export PATH="/opt/homebrew/opt/postgresql@16/bin:$PATH"     # Mac con Apple Silicon (Intel: /usr/local/opt/...)
createuser sir && psql postgres -c "ALTER USER sir PASSWORD 'sir-local'" && createdb -O sir sir
cd caso01-inventario-reservas-node && npm install && npm run bd:iniciar
# luego los pasos 3, 4 y 5 de la opción B
```

## Configuración
| Variable | Por defecto | Qué hace |
|---|---|---|
| `DATABASE_URL` | `postgresql://sir:sir-local@localhost:5432/sir` | Conexión a PostgreSQL |
| `PORT` | `8000` (servicios) · `8080` (gateway) | Puerto de escucha |
| `MODO_DEMO` | `false` (`npm run servicios` lo pone en `true`) | Habilita `/admin/demo/*` (reiniciar datos y adelantar el reloj) |
| `TTL_RESERVA_MINUTOS` | `15` | Vigencia de una reserva |
| `INTERVALO_BARRIDO_SEGUNDOS` | `30` | Cada cuánto se expiran las reservas vencidas (`0` lo desactiva) |
| `LOG_PETICIONES` | `true` | Una línea JSON por petición (ver Trazabilidad) |
| `POOL_MAX` | `20` | Conexiones máximas a la base |
| `SERVICIOS_URL` | `http://localhost:8000` | A dónde reenvía el gateway |
| `SEED_SQL` | `db/seed.sql` | Datos que carga `/admin/demo/reiniciar` |

Contratos OpenAPI: `openapi/inventario.yaml`, `openapi/reservas.yaml`, `openapi/gateway.yaml`.

## Endpoints
| Método y ruta | Qué hace |
|---|---|
| `GET /inventario/disponibilidad?producto&ubicacion` | Físico, comprometido y disponible (`disponible = físico − comprometido`, calculado) |
| `GET /inventario/saldos?producto` | Lo mismo en todas las ubicaciones |
| `POST /inventario/movimientos` | Entrada o salida de stock físico; idempotente por `id` |
| `GET /inventario/movimientos?producto[&ubicacion][&limite]` | **Historial de movimientos**, del más reciente al más antiguo (50 por defecto, máx. 200) |
| `POST /reservas` | Crea una reserva (cabecera `Idempotency-Key` obligatoria) |
| `GET /reservas/{id}` | Consulta una reserva |
| `POST /reservas/{id}/confirmar` | Confirma y **consume** las unidades una sola vez |
| `POST /reservas/{id}/cancelar` | Cancela y libera las unidades una sola vez |
| `POST /reservas/expirar` | Barrido de reservas vencidas (interno; el gateway no lo expone) |

### Ejemplos (por el gateway)
```bash
H='X-API-Key: demo-saas-key'
curl -s "localhost:8080/inventario/disponibilidad?producto=CAN-DEMO-01&ubicacion=TIENDA-CHAPINERO" -H "$H"

curl -si -X POST localhost:8080/reservas -H "$H" -H "Idempotency-Key: mi-clave-0001" \
  -H "Content-Type: application/json" \
  -d '{"producto":"CAN-DEMO-01","ubicacion":"TIENDA-CHAPINERO","cantidad":2}'
# 201 Created + Location: /reservas/<id>.   Repetir el mismo comando: 200 + Idempotent-Replayed: true

curl -s -X POST localhost:8080/reservas/<id>/confirmar -H "$H"
curl -s "localhost:8080/inventario/movimientos?producto=CAN-DEMO-01" -H "X-API-Key: demo-pos-key"   # historial (POS o WMS)
curl -s localhost:8080/gateway/identidad -H "X-API-Key: demo-pos-key"
```

## Demostración mínima (`npm run demo`)
1. Parte de **5 unidades** (`CAN-DEMO-01` en `TIENDA-CHAPINERO`).
2. Envía **dos reservas simultáneas de 4** por el gateway → una responde **201**, la otra **409 `SIN_DISPONIBILIDAD`**; queda comprometido 4, disponible 1.
3. **Repite la petición aceptada** (misma `Idempotency-Key`) → **200** con la misma reserva y `Idempotent-Replayed: true`; el saldo no cambia.
4. **Cancela** → disponible vuelve a **5** (cancelar otra vez no libera dos veces).
5. **Expiración sin esperar 15 minutos**: crea una reserva, adelanta el reloj de demostración 16 min, ejecuta el barrido → `EXPIRADA`, disponible 5, y confirmarla responde 409 `RESERVA_EXPIRADA`.
6. **Extra**: confirmar consume las unidades una sola vez (físico 5 → 3) y el historial muestra una sola SALIDA.

El script termina con código distinto de cero si alguna verificación falla.

## API gateway simulado
Respuesta **fija por canal** (tabla en `gateway/app.js`):

| Canal | API key (demo) | Puede |
|---|---|---|
| `saas-web` | `demo-saas-key` | consultar, reservar/confirmar/cancelar |
| `pos-tienda` | `demo-pos-key` | lo anterior + reportar movimientos y ver el historial |
| `wms-centros` | `demo-wms-key` | consultar + reportar movimientos y ver el historial |

`GET /gateway/identidad` devuelve un JSON fijo según el canal. El gateway fija `X-Canal` (el cliente no puede falsificarlo) y `X-Request-Id`, y **nunca enruta** `/reservas/expirar` ni `/admin/*`.

## Decisiones de diseño
- **`disponible = físico − comprometido`, nunca guardado.** Físico: lo escriben los sistemas dueños mediante movimientos. Comprometido: solo Reservas.
- **Reserva atómica** con una sola sentencia condicional (`UPDATE … WHERE físico − comprometido ≥ n`): PostgreSQL bloquea la fila, así que dos reservas simultáneas se serializan y el disponible jamás es negativo. Crear la reserva y apartar las unidades ocurren en **una transacción** (por eso Inventario y Reservas se despliegan juntos en el prototipo, supuesto S12; carpetas y contratos están separados).
- **Confirmar consume (decisión).** Al confirmar bajan el físico y el comprometido en la misma cantidad (el disponible no cambia) y se registra una SALIDA en el historial con id `RES-<id de la reserva>`. El `UPDATE … WHERE estado='PENDIENTE'` solo pasa una vez, así que confirmar dos veces no consume dos veces. Si el POS ya vendió esas unidades y el físico no alcanza, confirmar responde 409 `SIN_EXISTENCIA_FISICA`, la reserva sigue PENDIENTE y nunca se confirma una reserva sin unidades. Cuando el sistema dueño reporte la misma salida, debe usar el id de la reserva para que el movimiento no se cuente dos veces.
- **Idempotencia**: `Idempotency-Key` en reservas; `id` único en movimientos. Misma clave con datos distintos → 422. Una petición rechazada no deja rastro (la transacción se deshace).
- **Estados**: `PENDIENTE → CONFIRMADA | CANCELADA | EXPIRADA`; todo cambio es condicional («solo si sigue PENDIENTE»), así confirmar vs. expirar tiene un solo ganador.
- **Expiración automática**: barrido periódico (30 s) **y** verificación al confirmar. El reloj es inyectable; en `MODO_DEMO` se puede adelantar.
- **Si físico < comprometido** (p. ej. el POS vendió unidades reservadas): `alerta`, se bloquean nuevas reservas y **no se cancela nada automáticamente**.
- Producto/ubicación desconocido → 404. En producción iría a cuarentena de **Homologación** (solo diseñada).

## Errores
Todas las respuestas de error tienen la forma `{"error": {"codigo": "...", "mensaje": "..."}}`.

| HTTP | Código | Cuándo |
|---|---|---|
| 401 | `NO_AUTENTICADO` | (gateway) falta la API key o no es válida |
| 403 | `SIN_PERMISO` | (gateway) el canal no puede usar esa ruta |
| 404 | `PRODUCTO_NO_ENCONTRADO`, `UBICACION_NO_ENCONTRADA`, `SALDO_NO_ENCONTRADO`, `RESERVA_NO_ENCONTRADA`, `RUTA_NO_ENCONTRADA` | el recurso no existe |
| 409 | `SIN_DISPONIBILIDAD` | no hay unidades disponibles suficientes para reservar |
| 409 | `SALIDA_EXCEDE_FISICO` | la salida es mayor que el físico |
| 409 | `RESERVA_EXPIRADA` | se intenta confirmar una reserva vencida (se libera en ese momento) |
| 409 | `TRANSICION_INVALIDA` | p. ej. cancelar una confirmada, confirmar una cancelada |
| 409 | `SIN_EXISTENCIA_FISICA` | al confirmar, el físico ya no alcanza (la reserva sigue PENDIENTE) |
| 422 | `VALIDACION` | datos inválidos: cantidad no positiva o no entera, falta `Idempotency-Key`, id que no es UUID, JSON mal formado |
| 422 | `CONFLICTO_DE_IDEMPOTENCIA` | misma `Idempotency-Key` o mismo `id` de movimiento con datos distintos |
| 502 | `SERVICIO_NO_DISPONIBLE` | (gateway) el SIR no respondió |
| 500 | `ERROR_INTERNO` | error no previsto (se registra en el log) |

## Trazabilidad
- **`X-Request-Id`**: el gateway lo crea (o respeta el que traiga la petición), lo reenvía al SIR y lo devuelve en la respuesta. El SIR lo registra.
- **Logs**: una línea JSON por petición con `ts`, `request_id`, `canal`, `metodo`, `ruta`, `status` y `ms`. Con ellos se sigue una reserva de punta a punta (`docker compose logs servicios gateway | grep <request_id>`).
- **Canal de origen**: cada reserva guarda el `canal` que la creó y cada movimiento guarda su `origen`.
- **Historial**: `GET /inventario/movimientos` incluye la carga inicial (`carga-inicial`), los movimientos de los sistemas y las salidas por confirmación (`reserva-confirmada`). Se ordena por un número de secuencia, no por reloj.
- En producción se propone agregar métricas y trazas (OpenTelemetry) sobre la herramienta que el cliente ya opere.

## Pruebas
Necesitan una base **vacía y exclusiva** para pruebas (borran y recrean el esquema `public` de esa base):
```bash
docker exec sir-pg createdb -U sir sir_test          # (Opción B) una sola vez; con Homebrew: createdb -O sir sir_test
export TEST_DATABASE_URL=postgresql://sir:sir-local@localhost:5432/sir_test
npm test                                             # 41 pruebas, PostgreSQL real
```
Cubren: dos reservas simultáneas (4 de 5), 20 peticiones simultáneas sobre 5 unidades (pasan exactamente 5), repetición idempotente (secuencial y simultánea), cancelación idempotente, confirmar que consume una sola vez (también con 5 confirmaciones simultáneas), confirmar sin existencia física, expiración con reloj adelantado, confirmar vs. expirar compitiendo (10 rondas), movimientos idempotentes, historial, alerta por físico < comprometido, `X-Request-Id` y permisos del gateway.

### Prueba de carga corta
```bash
npm run servicios            # en otra terminal (con LOG_PETICIONES=false se mide mejor)
npm run carga                # 10 s por escenario, 50 clientes simultáneos
```
Referencia de una corrida en un equipo de 2 núcleos compartido con PostgreSQL (tu Mac dará otros números; **no es una medición de producción**):
lectura 3.560 peticiones/s con p95 = 25 ms; escritura bajo contención: de 10.565 intentos entraron exactamente 240 (las unidades disponibles), p95 = 54 ms y el disponible quedó en 0, nunca negativo. En producción las metas (p95 < 500 ms con campaña ×10, 99,9 %) se validan con una prueba de carga sobre un ambiente equivalente.

### CI/CD (`.github/workflows/ci.yml`)
Integración: PostgreSQL como servicio, `npm test` y construcción de la imagen. Entrega (definición básica): publica la imagen en GitHub Container Registry solo desde `main` o al crear una etiqueta `vX.Y.Z`, y solo si las pruebas pasaron.

## Controles de acceso
**Implementado (en el prototipo)**
- API key por canal en el gateway simulado y matriz de permisos por canal (método + ruta); 401/403 uniformes.
- El canal lo determina el gateway, no el cliente (`X-Canal` se sobrescribe).
- Endpoints internos (`/reservas/expirar`, `/admin/*`) no se enrutan por el gateway; `/admin/*` solo existe con `MODO_DEMO=true`.
- Validación de entradas (cantidades, tamaños, UUID, límite de cuerpo) y SQL parametrizado; la imagen corre sin usuario root.

**Pendiente (propuesto, no construido)**
- Autenticación real (OAuth2/mTLS) y rotación de credenciales; las API keys de demo están en el código.
- TLS entre canal → gateway → servicios y hacia la base de datos.
- Gestión de secretos (hoy: variables de entorno y contraseña local de demo).
- Límite de tasa real (el gateway solo informa `X-RateLimit-Limit`) y protección ante abuso.
- Autorización de los servicios entre sí y de los endpoints de operación; auditoría de accesos.
- Idempotency-Key aislada por canal (hoy es global) y expiración de claves antiguas.
- Segmentación de red, alta disponibilidad del gateway y de PostgreSQL (réplica, recuperación a un punto en el tiempo).

## Qué priorizó y por qué
**Priorizado** (es lo que el caso evalúa y lo que más cuesta corregir después):
1. Que las reglas se cumplan bajo concurrencia real: reserva atómica, expiración, confirmar y cancelar una sola vez, idempotencia. Por eso las pruebas usan PostgreSQL real y peticiones simultáneas.
2. Una demostración y unas pruebas reproducibles con un comando.
3. Contratos OpenAPI, historial, errores uniformes y trazabilidad básica.

**Dejado pendiente a propósito**
- Homologación y Conciliación: solo diseñadas (diapositiva 4); el prototipo no las necesita para demostrar las reglas.
- Autenticación real, TLS y límite de tasa (ver Controles de acceso).
- Observabilidad completa (métricas, trazas, alertas), caché de lectura y réplicas: se proponen para producción; el prototipo solo escribe logs.
- Interfaz gráfica y despliegue en nube: fuera del alcance indicado.
- Traslados entre ubicaciones para «recoger en cualquier tienda»: el prototipo reserva por producto y ubicación.

## Alcance y supuestos
- **Simulado**: gateway y base de datos local con datos de prueba (`db/seed.sql`). A, B, WMS, POS y SaaS los representa el script de demo y los canales del gateway; no hay simuladores de esos sistemas.
- **Solo diseñado, no construido**: Homologación y Conciliación.
- **Alcance del piloto (supuesto, por validar)**: el cliente recoge en la tienda que tiene el stock; los traslados desde centros quedan fuera de los cuatro meses.
- **Por validar con el cliente**: plazo de 15 min (configurable), granularidad (producto × ubicación), umbral de alerta y política ante físico < comprometido, y si el sistema dueño reportará la salida usando el id de la reserva.
- Los contratos OpenAPI de `openapi/` se mantienen a mano.
