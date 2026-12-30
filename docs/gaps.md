# Brechas priorizadas

Leer antes de elegir trabajo. Las cifras están en `target-app-parity.md`.

## 1. Oráculo con la app de referencia (bloquea medir la preparación)
Cada colaborador lo ejecuta con su propia copia de la app de referencia, indicada en `local/reference.json`, sobre una composición de prueba vacía llamada `PrismaOracle`; las capturas no se publican. `tools/oracle-capture.mjs` captura la salida real por NDI y `npm run selftest` con `REALUMEN_ORACLE_DIR` la compara con REAlumen.
- Mezclas: 58 de 59 identificadores traducidos en `parity/blend-ids.json`. Falta `Zoom Out`.
- Medido: la opacidad de capa funciona como crossfade (0 base, 0.5 mezcla completa, 1 capa superior) salvo en Alpha.
- Los 59 modos están implementados. Contra la rejilla 17×17 a opacidad 0.5, los 53 comparables coinciden (error medio ≤ 3 niveles). La referencia se compone sobre negro con el alfa de su captura, como se vería en pantalla.
- `50 Distance` usa una tabla medida en gris en lugar de una fórmula: falta verificarlo con color.
- `Multi Task` reproduce la geometría medida a 0.5 (dos paneles en ligera perspectiva), no un modelo 3D.
- Aleatorios o temporales, solo medidos y no comparables con una sola captura: `Static`, `Noisy`, `Dissolve`, `TimeSwitcher`, `JitterBug` y `Twitch`.
- En las transiciones solo se ha observado el punto 0.5; el recorrido entre 0 y 1 es interpolación propia. Hay que capturar 0.25 y 0.75.
- Sin medir: `50 Add` (no aparece en la lista de modos de la API) y el identificador `.avc` de `Zoom Out`.
- Siguiente: efectos, fuentes y clips con el mismo método.

## 2. Registro único de comandos
Empezado: `app/js/commands.js` reúne el control en vivo (composición, crossfader, BPM, decks, columnas, capas, clips y parámetros de efectos); lo usan los botones, el teclado, MIDI, OSC, DMX y las pruebas con `realumen.run(id, valor)`. Los controles de la interfaz llevan su comando en `data-command`: uno nuevo debe tenerlo para poder asignarle un atajo.
Falta: pasar por ahí los menús, los paneles y el editor de salidas, y exponerlo por línea de comandos y MCP.

## 3. Archivos de referencia
- `.avc`: mezcla, opacidad, transformación, efectos, cues, transporte y fuentes internas.
- `AdvancedOutput.xml`: máscaras, polígonos, soft edge y dispositivos. Hay que crear ejemplos en la app de referencia para observarlos.

## 4. Efectos y fuentes
Completar los que faltan y ajustar cada uno contra la imagen de la app de referencia, no por su nombre.

## 5. Control en vivo
Hecho desde el video del usuario y lo observado en la app de referencia: edición de teclado, MIDI, OSC y DMX sobre la propia interfaz, con juegos de atajos, objetivo, modos, rango, luz de respuesta por estado, preferencias con monitor de señales e importación de los juegos de teclado y MIDI. Los controladores se eligen en Preferencias, con entrada y salida por separado, y se recuerdan aunque estén desenchufados. DMX entra por Art-Net; OSC entra y sale por UDP con direcciones como las de la app de referencia.
Sin probar con aparatos reales: controlador MIDI, consola DMX y una superficie OSC. Los controladores que encienden sus luces con mensajes propios del fabricante (sysex) todavía no reciben color.
Sin confirmar contra la app de referencia: las direcciones OSC que no aparecían en los archivos del usuario ni en su API (por ejemplo, las del transporte y los efectos), y los signos de eje e inversión del modo Ratón.
Falta: dirección OSC de salida propia, relativos por OSC, SMPTE, salida DMX a luminarias, preferencias generales, de audio, video y grabación, y la API REST compatible.

## 6. Composición avanzada
Grupos de capas, animación de parámetros (BPM, línea de tiempo, FFT), Dashboard, deshacer y rehacer, grabación.

## 7. Salidas
Hecho desde los videos del usuario: menú Salida, pantallas detectadas, NDI por pantalla, editor flotante con Transformar y Editar puntos, menú contextual, deshacer, Cancelar y Guardar, pila con máscaras de salida, polígonos, máscaras de entrada por slice, Alt+arrastrar para copiar.
Hecho: fuente de slice (composición o capa directa) con Input Bypass/Solo, según la ayuda instalada de la app de referencia.
Falta: Make Circle, fuente de slice Preview y pantallas virtuales, importar la fuente desde `AdvancedOutput.xml` (hace falta un archivo de la app de referencia con un slice que use una capa), fixtures DMX, Spout, presets, Show Display Info y retardo de pantalla.
Sin comparar con la app de referencia: Is Key, Black BG, soft edge, Bézier, efecto de varias máscaras de entrada y la lista real de su campo Device.

## 7b. Rejilla y composición
Hecho: menús de Columna y Capa (nueva, insertar, duplicar, renombrar, vaciar, quitar, color, plegar, ignorar columna, primer clip, Fader Start, bloqueo, copiar efectos) y Configuración de la composición.
Falta: grupos de capas, Mask Mode, New Mixer, menús Group y View, Persistent, miniaturas y Strip Audio/Video del clip, Media Manager, y frame rate y profundidad de color configurables.
Crossfader medido con `tools/oracle-crossfader.mjs` y `tools/oracle-transport.mjs`: pesos de las cuatro curvas, mezcla de A y B por separado, altura a la que entra y los cuatro comportamientos de los botones. El centro da 50 % a cada lado.
Hecho con los parámetros de la API: mezcla, tamaño, canales, ancho y alto por clip; tamaño automático y mezcla de transición por capa; volumen del clip hasta +12 dB; Master, velocidad y paneo de la composición; modos Random (salta en cada pulso, medido), Play Once & Clear y punto de partida al volver.
Sin medir: el audio de cada lado del crossfader, si expulsar un clip a mano usa la transición (aquí sí), qué se ve al terminar Play Once & Clear, el margen del empuje de BPM (aquí 5 %) y las transiciones de capa contra la imagen real.
Falta del transporte y la transformación: rotación en X e Y, ancla, transformación de capa y de composición, BeatLoopr, y objetivo del clip (Active Layer, Free Layer).
Autopilot hecho desde el video del usuario: el layer elige anterior, apagado, siguiente o azar y cada clip elige su acción al terminar; las imágenes, generadores y textos tienen duración propia.
Sin medir: la duración inicial de una imagen (se usan 5 s; en la app de referencia se vieron 3,1 s y 16 s) y cómo la guarda el `.avc`.
Faders M, A y V en la cabecera de cada layer, y volumen en dB y paneo en el layer y en cada clip con audio, hechos desde el mismo video.
Leído de la API: volumen de composición y capa de −192 a 0 dB, del clip hasta +12 dB, y paneo de −1 a 1.
Sin medir: si su Fader Start sigue al Master o al fader V.
Falta en los paneles, visto en el mismo video: tipo de alfa del clip (premultiplicado o directo).

## 8. Rendimiento
NDI a 60 fps entrega 17,5 cuadros nuevos/s por la copia entre procesos. 4K a 60 fps no alcanza por clip. Medir con shows reales antes de decidir si pasar el motor a código nativo.

## 9. Licencia de `dxv.js`
Deriva de FFmpeg (LGPL). Reescribir o mantener esa licencia antes de distribuir.

## Puertas de etapa
- **Alfa:** los flujos básicos funcionan en este equipo. Falta la prueba del usuario.
- **Beta:** abrir un show real de la app de referencia y operarlo de principio a fin en REAlumen.
- **Igualdad:** las comparaciones contra la app de referencia pasan y el show se opera sin diferencias apreciables.
