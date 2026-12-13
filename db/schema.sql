-- Esquema del SIR (Servicio de Inventario y Reservas).
-- Una sola base de datos propia: reservar es una transacción atómica
-- (sube lo comprometido y crea la reserva, o no hace nada).

CREATE TABLE producto (
    codigo  TEXT PRIMARY KEY,          -- código único (canónico) del producto
    nombre  TEXT NOT NULL
);

CREATE TABLE ubicacion (
    codigo  TEXT PRIMARY KEY,
    nombre  TEXT NOT NULL,
    tipo    TEXT NOT NULL CHECK (tipo IN ('TIENDA', 'CENTRO'))
);

-- Saldo por producto y ubicación.
--   fisico       : lo escriben los sistemas dueños (A, B, WMS, POS) vía movimientos.
--   comprometido : lo escribe SOLO el servicio de Reservas.
--   disponible   : no se guarda; se calcula (fisico - comprometido).
CREATE TABLE saldo (
    producto        TEXT        NOT NULL REFERENCES producto (codigo),
    ubicacion       TEXT        NOT NULL REFERENCES ubicacion (codigo),
    fisico          INTEGER     NOT NULL CHECK (fisico >= 0),
    comprometido    INTEGER     NOT NULL DEFAULT 0 CHECK (comprometido >= 0),
    actualizado_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (producto, ubicacion)
);

-- Reservas. Estados: PENDIENTE -> CONFIRMADA | CANCELADA | EXPIRADA.
CREATE TABLE reserva (
    id               UUID        PRIMARY KEY,
    idempotency_key  TEXT        NOT NULL UNIQUE,
    producto         TEXT        NOT NULL,
    ubicacion        TEXT        NOT NULL,
    cantidad         INTEGER     NOT NULL CHECK (cantidad > 0),
    estado           TEXT        NOT NULL
                     CHECK (estado IN ('PENDIENTE', 'CONFIRMADA', 'CANCELADA', 'EXPIRADA')),
    canal            TEXT        NOT NULL,
    creada_en        TIMESTAMPTZ NOT NULL,
    expira_en        TIMESTAMPTZ NOT NULL,
    actualizada_en   TIMESTAMPTZ NOT NULL,
    FOREIGN KEY (producto, ubicacion) REFERENCES saldo (producto, ubicacion)
);

CREATE INDEX reserva_pendientes_idx ON reserva (expira_en) WHERE estado = 'PENDIENTE';

-- Movimientos de stock físico reportados por los sistemas dueños.
-- El id lo define quien reporta: aplicarlo dos veces no cambia el saldo (idempotente).
CREATE TABLE movimiento (
    id          TEXT        PRIMARY KEY,
    producto    TEXT        NOT NULL REFERENCES producto (codigo),
    ubicacion   TEXT        NOT NULL REFERENCES ubicacion (codigo),
    tipo        TEXT        NOT NULL CHECK (tipo IN ('ENTRADA', 'SALIDA')),
    cantidad    INTEGER     NOT NULL CHECK (cantidad > 0),
    origen      TEXT        NOT NULL,
    creado_en   TIMESTAMPTZ NOT NULL,
    seq         BIGSERIAL   NOT NULL   -- orden de registro: el historial no depende de relojes
);
CREATE INDEX movimiento_historial_idx ON movimiento (producto, ubicacion, seq DESC);
