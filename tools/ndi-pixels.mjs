// Receptor NDI externo para la prueba automática: imprime en JSON el color de unos puntos de un cuadro.
// Uso: node tools/ndi-pixels.mjs "<parte del nombre de la fuente>" "[[0.25,0.25],[0.75,0.75]]"
import { capture, close, connect } from './ndi-capture.mjs';

const [match, pointsJson] = process.argv.slice(2);
const points = JSON.parse(pointsJson);
const recv = await connect(match);
try {
  const f = await capture(recv, 600);
  const pixels = points.map(([fx, fy]) => {
    const i = (Math.floor(fy * f.height) * f.width + Math.floor(fx * f.width)) * 4;
    return [...f.data.subarray(i, i + 4)];
  });
  console.log(JSON.stringify({ source: recv.name, width: f.width, height: f.height, pixels }));
} finally {
  close(recv);
}
process.exit(0);
