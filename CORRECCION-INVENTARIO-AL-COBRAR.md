# Corrección de inventario al registrar pagos

Esta versión mantiene la regla correcta: el inventario se descuenta cuando la mercancía se entrega.

Además agrega una reconciliación automática al registrar un pago. Si una nota entregada quedó sin descontar inventario por una versión anterior o por una sincronización interrumpida, SalsaMix aplica el movimiento antes de guardar el cobro.

## Protección contra dobles descuentos
Cada nota se verifica por `noteId` en los movimientos de inventario. Si ya existe una salida de tipo `venta`, no vuelve a descontar existencias.

## Importante
Los productos manuales que no estén vinculados al catálogo no pueden afectar existencias. En ese caso SalsaMix muestra un aviso al registrar el pago.

## Prueba
1. Crea una venta usando productos del catálogo.
2. Revisa Inventario: debe descontarse al guardar la venta entregada.
3. Registra un pago. No debe volver a descontar si ya se había aplicado.
4. En el detalle de la nota aparece `Inventario: Descontado`.
