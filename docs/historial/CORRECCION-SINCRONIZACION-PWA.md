# Corrección de sincronización y PWA

Esta versión corrige tres problemas observados en producción:

1. El administrador principal tiene una regla directa por UID para poder consultar todas las colecciones.
2. El Service Worker ya no falla por completo si un recurso opcional no puede precargarse.
3. Firestore usa long polling para mejorar estabilidad ante errores WebChannel/QUIC.
4. La interfaz diferencia falta de internet, permisos rechazados y otros errores de sincronización.

## Publicación

1. Reemplaza los archivos del proyecto con esta versión.
2. Copia el contenido de `firestore.rules` a Firebase Console > Firestore > Reglas y publica.
3. Publica el proyecto en GitHub.
4. Abre `https://salsamixmx.github.io/SalsaMix/?v=syncfix1` una vez para forzar la versión nueva.
