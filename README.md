# Caso 01 · Inventario y reservas entre canales (prototipo en Node.js)

Prototipo local del **SIR** (Servicio de Inventario y Reservas): dos servicios lógicos
(**Inventario** y **Reservas**), un **API gateway simulado** y **PostgreSQL** con datos de prueba.
Todo corre en tu computador. Requiere **Node.js 20 o superior** (probado en 22).

```
 SaaS web ─┐                       ┌─────────── SIR (un despliegue, S12) ───────────┐
 POS      ─┼─► API gateway ───────►│  /inventario ◄─ comprometer / liberar ─ /reservas │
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
brew install node                               # si aún no tienes Node 20+ (node -v para verificar)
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

Variables (opcionales): `DATABASE_URL` (def. `postgresql://sir:sir-local@localhost:5432/sir`), `PORT`,
`MODO_DEMO`, `TTL_RESERVA_MINUTOS` (15), `INTERVALO_BARRIDO_SEGUNDOS` (30), `SERVICIOS_URL` (gateway).
Contratos: `openapi/inventario.yaml`, `openapi/reservas.yaml`, `openapi/gateway.yaml`.

### Probarlo a mano con curl
```bash
curl -s "localhost:8080/inventario/disponibilidad?producto=CAN-DEMO-01&ubicacion=TIENDA-CHAPINERO" -H "X-API-Key: demo-saas-key"
curl -s -X POST localhost:8080/reservas -H "X-API-Key: demo-saas-key" -H "Idempotency-Key: mi-clave-0001" \
  -H "Content-Type: application/json" -d '{"producto":"CAN-DEMO-01","ubicacion":"TIENDA-CHAPINERO","cantidad":2}'
curl -s localhost:8080/gateway/identidad -H "X-API-Key: demo-pos-key"
```

## Demostración mínima (`npm run demo`)
1. Parte de **5 unidades** (`CAN-DEMO-01` en `TIENDA-CHAPINERO`).
2. Envía **dos reservas simultáneas de 4** por el gateway → una responde **201**, la otra **409 `SIN_DISPONIBILIDAD`**; queda comprometido 4, disponible 1.
3. **Repite la petición aceptada** (misma `Idempotency-Key`) → **200** con la misma reserva y `Idempotent-Replayed: true`; el saldo no cambia.
4. **Cancela** → disponible vuelve a **5** (cancelar otra vez no libera dos veces).
5. **Expiración sin esperar 15 minutos**: crea una reserva, adelanta el reloj de demostración 16 min, ejecuta el barrido → `EXPIRADA`, disponible 5, y confirmarla responde 409 `RESERVA_EXPIRADA`.

El script termina con código distinto de cero si alguna verificación falla.

## API gateway simulado
Respuesta **fija por canal** (tabla en `gateway/app.js`):

| Canal | API key (demo) | Puede |
|---|---|---|
| `saas-web` | `demo-saas-key` | consultar, reservar/confirmar/cancelar |
| `pos-tienda` | `demo-pos-key` | lo anterior + reportar movimientos |
| `wms-centros` | `demo-wms-key` | consultar + reportar movimientos |

Sin key → 401; ruta no permitida al canal → 403 (siempre el mismo cuerpo). `GET /gateway/identidad`
devuelve un JSON fijo según el canal. El gateway fija `X-Canal` (el cliente no puede falsificarlo) y
`X-Request-Id`, y **nunca enruta** `/reservas/expirar` ni `/admin/*`.

## Decisiones de diseño
- **`disponible = físico − comprometido`, nunca guardado.** Físico: lo escriben los sistemas dueños mediante movimientos. Comprometido: solo Reservas.
- **Reserva atómica** con una sola sentencia condicional (`UPDATE … WHERE físico − comprometido ≥ n`): PostgreSQL bloquea la fila, así que dos reservas simultáneas se serializan y el disponible jamás es negativo. Crear la reserva y apartar las unidades ocurren en **una transacción** (por eso Inventario y Reservas se despliegan juntos en el prototipo, supuesto S12; carpetas y contratos están separados).
- **Idempotencia**: `Idempotency-Key` en reservas; `id` único en movimientos. Misma clave con datos distintos → 422. Una petición rechazada no deja rastro (la transacción se deshace).
- **Estados**: `PENDIENTE → CONFIRMADA | CANCELADA | EXPIRADA`; todo cambio es condicional («solo si sigue PENDIENTE»), así confirmar vs. expirar tiene un solo ganador.
- **Expiración**: barrido periódico (30 s) **y** verificación al confirmar. El reloj es inyectable; en `MODO_DEMO` se puede adelantar.
- **Si físico < comprometido** (p. ej. el POS vendió unidades reservadas): `alerta`, se bloquean nuevas reservas y **no se cancela nada automáticamente**.
- Producto/ubicación desconocido → 404. En producción iría a cuarentena de **Homologación** (solo diseñada).

## Pruebas
Necesitan una base **vacía y exclusiva** para pruebas (las pruebas borran y recrean el esquema `public` de esa base):
```bash
docker exec sir-pg createdb -U sir sir_test          # (Opción B) una sola vez; con Homebrew: createdb -O sir sir_test
export TEST_DATABASE_URL=postgresql://sir:sir-local@localhost:5432/sir_test
npm test                                             # 34 pruebas, PostgreSQL real
```
Cubren: dos reservas simultáneas (4 de 5), 20 peticiones simultáneas sobre 5 unidades (pasan exactamente 5), repetición idempotente (secuencial y simultánea), cancelación idempotente, expiración con reloj adelantado, confirmar vs. expirar compitiendo (10 rondas), movimientos idempotentes, alerta por físico < comprometido y permisos del gateway.
CI (`.github/workflows/ci.yml`): PostgreSQL como servicio, `npm test` y construcción de la imagen.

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

## Alcance y supuestos
- **Simulado**: gateway y base de datos local con datos de prueba (`db/seed.sql`). A, B, WMS, POS y SaaS son los clientes de la demo.
- **Solo diseñado, no construido**: Homologación y Conciliación.
- **Por validar con el cliente**: plazo de 15 min (configurable), granularidad (producto × ubicación), umbral de alerta y política ante físico < comprometido, volumen real para dimensionar el pool.
- Los contratos OpenAPI de `openapi/` se mantienen a mano (en la versión Python se generaban solos).
