// El Punto de venta no se baja el catálogo entero
//
// Eran 2,398 productos y 1.17 MB en cada apertura, de los cuales 1,952 estaban agotados,
// para una pantalla que no enseña NADA hasta que alguien teclea dos letras. Ahora arranca
// con lo vendible y lo agotado se le pregunta a la base al buscarlo.
//
// Lo que esta prueba cuida:
//   · `?conStock=1` no se come los productos con variante. Los 267 con variante guardan el
//     stock EN LA VARIANTE y dejan el del padre en CERO: preguntar solo por `products.stock`
//     los dejaría a todos fuera y nadie podría vender un color. Es el mismo error que ya
//     costó $144,105 con el costo.
//   · `?q=` encuentra lo agotado, y también por nombre y código de VARIANTE: en el mostrador
//     se escanea el código de un color, no el del producto padre.
//   · Pedirlo sin parámetros sigue devolviendo todo, porque Inventario lo necesita.
//
// Uso: node --env-file=.env.local scripts/prueba-pos-sin-agotados.mjs [http://localhost:3000]

import { signPanelToken } from "../lib/panelAuth.js";
import { createClient } from "@supabase/supabase-js";

const BASE = process.argv[2] || "http://localhost:3000";
let fallos = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const fail = (m) => { console.log(`  FALLA ${m}`); fallos++; };
const nota = (m) => console.log(`  --    ${m}`);

console.log("\nEl Punto de venta no se baja el catálogo entero");

const token = signPanelToken({ role: "admin", name: "prueba-pos" });
const pedir = async (query) => {
  const t = Date.now();
  const res = await fetch(`${BASE}/api/products${query}`, { headers: { "x-panel-token": token } });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  const texto = await res.text();
  return {
    productos: JSON.parse(texto).products || [],
    ms: Date.now() - t,
    mb: Buffer.byteLength(texto) / 1024 / 1024,
  };
};

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

try {
  const todo = await pedir("");
  const conStock = await pedir("?conStock=1");

  nota(`todo:        ${todo.productos.length} productos · ${todo.mb.toFixed(2)} MB · ${(todo.ms / 1000).toFixed(2)} s`);
  nota(`?conStock=1: ${conStock.productos.length} productos · ${conStock.mb.toFixed(2)} MB · ${(conStock.ms / 1000).toFixed(2)} s`);

  if (conStock.productos.length < todo.productos.length) ok("?conStock=1 devuelve menos que todo el catálogo");
  else fail("?conStock=1 no filtró nada");

  if (conStock.mb < todo.mb / 2) ok(`pesa menos de la mitad (${conStock.mb.toFixed(2)} MB contra ${todo.mb.toFixed(2)} MB)`);
  else fail("el recorte casi no bajó el peso");

  if (todo.productos.length > 1000) ok(`pedirlo sin parámetros sigue trayendo todo (${todo.productos.length}): Inventario lo necesita`);
  else fail(`sin parámetros solo llegaron ${todo.productos.length} productos`);

  // --- Ninguno de los que vino está realmente agotado ---
  const vivo = (p) => {
    const vs = p.product_variants || [];
    return vs.length ? vs.some((v) => Number(v.stock) > 0) : Number(p.stock) > 0;
  };
  const muertos = conStock.productos.filter((p) => !vivo(p));
  if (muertos.length === 0) ok("ninguno de los que llegó está agotado");
  else fail(`${muertos.length} agotados se colaron, p.ej. "${muertos[0].name}"`);

  // --- Y no se perdió ningún producto con variante viva ---
  const { data: vivas } = await supabase.from("product_variants").select("product_id, name").gt("stock", 0);
  const esperados = new Set((vivas || []).map((v) => v.product_id).filter(Boolean));
  const llegaron = new Set(conStock.productos.map((p) => p.id));
  const perdidos = [...esperados].filter((id) => !llegaron.has(id));
  if (esperados.size === 0) nota("no hay variantes con stock, no se pudo revisar");
  else if (perdidos.length === 0)
    ok(`los ${esperados.size} productos que tienen el stock en la VARIANTE sí llegaron`);
  else
    fail(`${perdidos.length} productos con variante viva se quedaron fuera: nadie podría vender ese color`);

  // --- Buscar un agotado ---
  const agotado = todo.productos.find((p) => !vivo(p) && p.name && p.name.trim().length > 4);
  if (!agotado) {
    nota("no hay productos agotados, no se pudo revisar la búsqueda");
  } else {
    const pedazo = agotado.name.trim().split(/\s+/)[0];
    const encontrado = await pedir(`?q=${encodeURIComponent(pedazo)}`);
    nota(`buscando "${pedazo}": ${encontrado.productos.length} productos · ${(encontrado.ms / 1000).toFixed(2)} s`);

    if (encontrado.productos.some((p) => p.id === agotado.id))
      ok(`?q= encuentra lo agotado ("${agotado.name.slice(0, 40)}")`);
    else
      fail(`?q=${pedazo} no encontró "${agotado.name}", que está agotado: se volvería invisible en el mostrador`);

    if (encontrado.productos.length < todo.productos.length)
      ok("?q= devuelve un puñado, no el catálogo entero");
    else
      fail("?q= devolvió todo: no está filtrando");
  }

  // --- Buscar por nombre de VARIANTE ---
  const conNombre = (vivas || []).find((v) => v.name && v.name.trim().length > 2);
  if (!conNombre) {
    nota("ninguna variante con nombre, no se pudo revisar");
  } else {
    const r = await pedir(`?q=${encodeURIComponent(conNombre.name.trim())}`);
    if (r.productos.some((p) => p.id === conNombre.product_id))
      ok(`?q= también busca por el nombre de la variante ("${conNombre.name.trim()}")`);
    else
      fail(`?q=${conNombre.name.trim()} no trajo su producto: en el mostrador se teclea el color`);
  }

  // --- Un código de barras exacto ---
  const conCodigo = todo.productos.find((p) => p.barcode && String(p.barcode).trim().length > 3);
  if (conCodigo) {
    const r = await pedir(`?q=${encodeURIComponent(String(conCodigo.barcode).trim())}`);
    if (r.productos.some((p) => p.id === conCodigo.id)) ok("?q= encuentra por código de barras exacto");
    else fail(`escanear ${conCodigo.barcode} no trajo "${conCodigo.name}"`);
  }

  // --- La pantalla pide con conStock ---
  const fs = await import("node:fs");
  const pos = fs.readFileSync("app/panel/pos/page.js", "utf8");
  if (/\/api\/products\?conStock=1/.test(pos)) ok("el Punto de venta pide ?conStock=1");
  else fail("el Punto de venta volvió a pedir el catálogo entero");
  if (/\/api\/products\?q=/.test(pos)) ok("y le pregunta a la base cuando no encuentra algo");
  else fail("el Punto de venta ya no busca lo agotado: se volvería invisible");

  const inv = fs.readFileSync("app/panel/inventario/page.js", "utf8");
  if (/\/api\/products\?conStock=1/.test(inv))
    fail("Inventario se quedó sin los agotados: ahí es donde se recapturan en cada vuelta");
  else ok("Inventario sigue viéndolos todos");
} catch (err) {
  fail(`${err.message}`);
}

console.log(fallos === 0 ? "\nTodo bien.\n" : `\n${fallos} falla(s).\n`);
process.exitCode = fallos === 0 ? 0 : 1;
setTimeout(() => process.exit(process.exitCode), 300).unref();
