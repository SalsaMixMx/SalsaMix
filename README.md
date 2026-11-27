# SalsaMix v2

## Probar localmente
No abras `index.html` con doble clic, porque Firebase usa módulos ES.

En VS Code instala la extensión **Live Server**, abre `index.html` y pulsa **Go Live**.

## Publicar
Sube todo el contenido de esta carpeta a la raíz del repositorio GitHub Pages.

## Importación inicial
Si Firestore está vacío, la app intenta importar los datos guardados en el navegador actual y después los sincroniza con Firebase. Haz la primera apertura desde el dispositivo que contiene tus datos actuales.


## Inventario y pedidos
Las notas con inventario insuficiente se guardan como pedidos pendientes. No generan adeudo ni aceptan cobro hasta surtirse.


## Usuarios
Consulta `docs/historial/CONFIGURAR-USUARIOS.md` para activar Firebase Authentication y las reglas de Firestore.


## Multiusuario v1
- Los administradores ven todos los clientes y pueden asignarlos a vendedores.
- Los vendedores ven clientes, rutas, ventas y adeudos asignados a su cuenta.
- Los usuarios se siguen creando gratis desde Firebase Authentication.
- Cada vendedor debe iniciar sesión al menos una vez para que su perfil aparezca en la lista.

> Esta primera fase aplica permisos en la interfaz. Como los datos actuales están guardados en documentos compartidos, el aislamiento fuerte mediante reglas de Firestore se hará en una migración posterior a colecciones individuales.


## Vendedores v2
El administrador dispone de una pestaña Vendedores con clientes, ventas, cobranza, pedidos y rutas por vendedor. En la lista de clientes se muestra el vendedor asignado.


## GPS de clientes
La ubicación se guarda desde la ficha del cliente. Las coordenadas se almacenan internamente, pero no se muestran en pantalla. El botón “Ir al cliente” abre Google Maps. La geolocalización funciona en localhost y en sitios HTTPS como GitHub Pages.


## Control de visitas
Permite iniciar y finalizar visitas, registrar observaciones, ver estados por cliente y consultar un resumen diario de ruta.


## Identidad visual y rutas inteligentes
Incluye logotipo corporativo en el encabezado e inicio de sesión, además de optimización gratuita de recorridos por cercanía.


## Identidad visual
El paquete incluye el logotipo oficial procesado desde el PDF suministrado:
- `assets/img/logo-header.png`: versión compacta para el encabezado.
- `assets/img/logo-full.png`: versión completa para el inicio de sesión.
- `assets/img/logo.png`: copia compatible de la versión compacta.

Los archivos tienen fondo transparente y están recortados para evitar que el logotipo se vea pequeño.


## Navegación compacta
La barra inferior muestra Clientes, Ventas, Adeudos e Inventario para administradores. Rutas, Productos/Reportes y Vendedores están en el menú superior. Los vendedores no ven Inventario ni Vendedores.


## Corrección de navegación
Se restauró la función de renderizado de la pestaña Ventas para evitar que quedara visible la pantalla anterior al cambiar de menú.


## Mapa de clientes
Sección exclusiva de administrador con pines para todos los clientes que tienen ubicación GPS guardada.


## PWA instalable
Incluye manifiesto, service worker, iconos y opción de instalación desde el menú superior. La interfaz puede cargar desde caché; Firebase y los mapas requieren conexión.


## Optimización de carga
La PWA muestra primero datos locales y sincroniza Firebase en segundo plano. Firestore utiliza persistencia local y el Service Worker sirve la interfaz desde caché.


## Actualizaciones de la PWA
La app detecta nuevas versiones y muestra un botón **Actualizar ahora**. No es necesario desinstalarla.


## Seguridad por vendedor
Los datos se guardan en colecciones documentales y las reglas de Firestore aplican acceso por UID y rol. Consulta `INSTRUCCIONES-SEGURIDAD-VENDEDOR.md`.


## Tipos de cliente y consignación
Los clientes pueden registrarse como cliente normal o punto de venta. Las notas pueden marcarse como consignación; estas descuentan inventario cuando se surten, pero no generan adeudo hasta convertirse en venta.


## Impresión de tickets
Cada nota incluye botones para imprimir en 58 mm, 80 mm o guardar como PDF desde el diálogo de impresión. Las notas nuevas reciben un folio automático.


## Tickets corregidos
La impresión se realiza dentro de la aplicación para evitar páginas en blanco en Safari y PWA.


## Tickets v2
Impresión rápida mediante un documento aislado, con diseño compacto para 58 mm y 80 mm/PDF.


## Corrección de inventario y cobros
Los cobros ahora verifican y reparan de forma segura cualquier venta entregada cuyo movimiento de inventario no se hubiera aplicado, sin descontar dos veces el mismo ticket.


## Proteger los datos (noviembre 2026)
- Al guardar, la app envía solo los registros y campos que cambiaron en ese teléfono. Ya no reescribe la colección completa ni borra de la nube registros que el teléfono no conocía.
- Las existencias se envían como incremento (+/-), así dos ventas simultáneas del mismo producto no se pisan.
- La fecha "de hoy" usa la hora local del teléfono (antes usaba UTC y después de las 6 pm ponía la fecha de mañana).
- Las visitas que quedaron abiertas de un día anterior se cierran solas, para que el vendedor no quede bloqueado.
- Las cuentas nuevas de vendedor quedan inactivas hasta que el administrador las active en Clientes > Vendedores.
- **Importante:** después de publicar, copia `firestore.rules` en Firebase Console > Firestore > Reglas y pulsa Publicar.
- Respaldo de los archivos anteriores: carpeta `respaldo-antes-proteger-datos/`.


## Mejoras de noviembre 2026
Consulta `docs/CAMBIOS-NOVIEMBRE-2026.md` para ver qué cambió y los pasos que hay que hacer en Firebase.
