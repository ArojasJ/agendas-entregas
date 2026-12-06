// Permite que una prueba llame a las funciones de lib/ de verdad, en vez de a una copia.
//
// Los módulos de lib/ se importan como los escribe Next: sin extensión
// ("./supabaseAdmin") y a veces con su alias ("@/lib/constants"). Eso lo resuelve el
// empaquetador, no Node, así que `node scripts/prueba.mjs` truena con "Cannot find
// module". Copiar la lógica a la prueba sería peor que no probarla: la copia pasa
// mientras la de producción se rompe.
//
// Uso: node --import ./scripts/resolverDeLib.mjs scripts/mi-prueba.mjs
import { register } from "node:module";

register("./resolverDeLibHook.mjs", import.meta.url);
