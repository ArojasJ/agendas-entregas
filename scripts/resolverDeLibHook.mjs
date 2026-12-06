// El gancho de resolución. Dos reglas, las mismas que aplica Next:
//   "@/algo"          -> <raíz del proyecto>/algo
//   sin extensión     -> se prueba .js, .mjs y /index.js
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function resolve(especificador, contexto, siguiente) {
  let quien = especificador;
  if (quien.startsWith("@/")) {
    quien = pathToFileURL(path.join(raiz, quien.slice(2))).href;
  }

  try {
    return await siguiente(quien, contexto);
  } catch (err) {
    if (/^[a-zA-Z0-9@]/.test(quien) && !quien.includes("://")) throw err; // paquete de npm
    for (const cola of [".js", ".mjs", "/index.js"]) {
      try {
        return await siguiente(quien + cola, contexto);
      } catch {}
    }
    throw err;
  }
}
