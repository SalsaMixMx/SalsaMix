# Corrección de inventario para ventas cobradas históricas

En Inventario, el administrador dispone del botón **↻ Corregir ventas cobradas**.

La función revisa únicamente notas:
- entregadas,
- de venta normal (no consignación),
- completamente pagadas,
- cuyo movimiento de inventario esté incompleto.

La corrección es idempotente: calcula por producto cuánto ya fue descontado para cada nota y solo aplica la diferencia faltante. También intenta vincular automáticamente productos antiguos por nombre exacto normalizado (por ejemplo, `Salsa Mix 250 ml`).
