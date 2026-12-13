-- Datos de prueba. Este archivo también se usa para reiniciar la demostración
-- (por eso empieza vaciando las tablas).
TRUNCATE reserva, movimiento, saldo, ubicacion, producto RESTART IDENTITY CASCADE;

INSERT INTO producto (codigo, nombre) VALUES
    ('CAN-000123', 'Tenis Runner X talla 40'),
    ('CAN-000124', 'Tenis Runner X talla 41'),
    ('CAN-000456', 'Tenis Trail Y talla 41'),
    ('CAN-000789', 'Camiseta técnica M'),
    ('CAN-DEMO-01', 'Producto de demostración (5 unidades)');

INSERT INTO ubicacion (codigo, nombre, tipo) VALUES
    ('TIENDA-CHAPINERO', 'Tienda Chapinero',          'TIENDA'),
    ('TIENDA-USAQUEN',   'Tienda Usaquén',            'TIENDA'),
    ('TIENDA-CHIA',      'Tienda Chía',               'TIENDA'),
    ('CEDI-BOGOTA',      'Centro de distribución Bogotá',   'CENTRO'),
    ('CEDI-MEDELLIN',    'Centro de distribución Medellín', 'CENTRO');

INSERT INTO saldo (producto, ubicacion, fisico, comprometido) VALUES
    ('CAN-000123', 'TIENDA-CHAPINERO',  3, 0),
    ('CAN-000123', 'TIENDA-USAQUEN',   12, 0),
    ('CAN-000123', 'CEDI-BOGOTA',     240, 0),
    ('CAN-000124', 'TIENDA-CHAPINERO',  8, 0),
    ('CAN-000124', 'CEDI-MEDELLIN',   150, 0),
    ('CAN-000456', 'TIENDA-USAQUEN',   20, 0),
    ('CAN-000456', 'TIENDA-CHIA',       6, 0),
    ('CAN-000789', 'TIENDA-CHAPINERO', 15, 0),
    ('CAN-000789', 'CEDI-BOGOTA',     500, 0),
    -- Producto de la demostración mínima: parte de cinco unidades.
    ('CAN-DEMO-01', 'TIENDA-CHAPINERO', 5, 0);

-- Las existencias iniciales también quedan en el historial de movimientos (una ENTRADA por saldo).
INSERT INTO movimiento (id, producto, ubicacion, tipo, cantidad, origen, creado_en)
SELECT 'SEED-' || producto || '-' || ubicacion, producto, ubicacion, 'ENTRADA', fisico, 'carga-inicial', now()
FROM saldo
WHERE fisico > 0;
