# SalsaMix: mejoras completas (noviembre 2026)

## Pasos en Firebase después de publicar
1. Firestore > Reglas: pega `firestore.rules` y pulsa Publicar.
2. Authentication > Settings > User actions: desactiva "Enable create (sign-up)".
3. Entra una vez como administrador para mover los costos fuera del catálogo.

## Qué cambió
- Solo el administrador cancela clientes, notas y pagos. Ya no se borran: quedan marcados como cancelados y su mercancía regresa al inventario.
- El catálogo solo lo edita el administrador. Los productos se archivan en lugar de borrarse.
- Los costos se guardan aparte (`productCosts`) y los vendedores ya no los ven.
- El vendedor no puede cambiar el precio de catálogo. Su descuento extra máximo es 10% (`SELLER_MAX_EXTRA_DISCOUNT`).
- Folios únicos por vendedor: `V-2026-AB12-00001`.
- El pago al vender no puede superar el total. Un abono ya no mueve inventario.
- Con inventario insuficiente, el vendedor elige: vender lo disponible y dejar el resto como pedido, o dejar todo como pedido.
- Liquidación de consignación: se captura lo vendido y lo no vendido regresa al inventario.
- Se evita guardar dos veces con doble toque.
- Íconos y logos reducidos. Firebase y Leaflet quedan en caché para abrir sin internet. Leaflet se carga solo en el Mapa.
- Corte de caja, WhatsApp, filtros por periodo, búsqueda por folio y repetir último pedido.
- Límite de crédito, antigüedad de saldos y resultado de la visita.
- Alertas, merma, gráfica de ventas por día, metas por vendedor y exportar CSV.

## Abonos a notas abiertas (diciembre 2026)
- En el detalle de una nota con saldo (también en pedidos por entregar, como anticipo) aparece **💵 Registrar abono a esta nota**. El abono se aplica primero a esa nota; no puede ser mayor a lo que resta.
- El detalle, el ticket en imagen, el ticket impreso (58/80 mm) y el texto de WhatsApp muestran cada abono con su fecha y forma de pago, el total abonado y el **restante**.
- Al crear la nota (pendiente o pedido) se puede capturar un abono; en pedidos queda como anticipo.
- Los pagos generales a la cuenta del cliente siguen cubriendo las notas más antiguas y también aparecen en el ticket de la nota que cubren.
- El administrador puede borrar un pago o abono registrado por error: en el historial del cliente (🗑 Borrar pago) o en la lista de abonos de la nota (🗑). Pide confirmación, el saldo se recalcula y el pago queda marcado como cancelado en la nube.
