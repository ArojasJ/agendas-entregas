// El Dashboard pide SOLO su periodo
//
// Antes se bajaba las 3,372 ventas de toda la historia del negocio y tiraba el 86% en el
// navegador: 2.92 MB y 9.4 segundos medidos contra producción, creciendo 400 ventas al mes.
//
// Lo que esta prueba cuida, y que es fácil de romper sin darse cuenta:
//   1. Que la API siga recortando el periodo en la BASE y nombrando sus columnas.
//   2. Que `?desde=` de verdad devuelva menos ventas que sin él.
//   3. Que con el filtro en "Ayer" —2 días— la tabla de 7 días NO salga en ceros. Esa
//      tabla lee `sales`, no `filteredSales`, así que el periodo que se le pide a la base
//      nunca puede bajar de 7 días por más corto que esté el filtro de la pantalla.
//
// Uso: node --env-file=.env.local scripts/prueba-dashboard-por-periodo.mjs [http://localhost:3000]

import fs from "node:fs";
import { signPanelToken } from "../lib/panelAuth.js";

const BASE = process.argv[2] || "http://localhost:3000";
let fallos = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const fail = (m) => { console.log(`  FALLA ${m}`); fallos++; };
const nota = (m) => console.log(`  --    ${m}`);

console.log("\nEl Dashboard pide solo su periodo");

// ---------- 1. La API recorta en la base ----------
const api = fs.readFileSync("app/api/analytics/route.js", "utf8");

if (/\.gte\(\s*["']created_at["']\s*,\s*desde\s*\)/.test(api))
  ok("/api/analytics recorta el periodo en la base con .gte('created_at', desde)");
else
  fail("/api/analytics dejó de filtrar por fecha: volvería a bajarse toda la historia");

if (/select\(\s*`\s*\*/.test(api) || /\n\s*\*,/.test(api))
  fail("/api/analytics volvió a pedir `*`: viajan 18 columnas para usar cinco");
else
  ok("/api/analytics nombra sus columnas en vez de pedir `*`");

if (api.includes("costo_unitario"))
  ok("/api/analytics sigue pidiendo costo_unitario");
else
  fail("/api/analytics dejó de pedir costo_unitario: el margen saldría con el costo de hoy");

// ---------- 2. La pantalla nunca pide menos de 7 días ----------
const pantalla = fs.readFileSync("app/panel/page.js", "utf8");

if (/Math\.max\(\s*DIAS\[[^\]]+\]\s*(\?\?|\|\|)\s*\d+\s*,\s*7\s*\)/.test(pantalla))
  ok("la pantalla nunca le pide a la base menos de 7 días (la tabla de 7 días lee `sales`)");
else
  fail("la pantalla dejó de garantizar 7 días: con el filtro en 'Ayer' la tabla sale en ceros");

if (/useEffect\(\s*\(\)\s*=>\s*\{\s*fetchAnalytics\(timeFilter\);\s*\}\s*,\s*\[timeFilter\]\s*\)/.test(pantalla))
  ok("cambiar el filtro vuelve a preguntarle a la base");
else
  fail("el filtro ya no dispara una consulta nueva: 'Histórico' enseñaría solo 30 días");

// ---------- 3. Contra la API de verdad ----------
const token = signPanelToken({ role: "admin", name: "prueba-dashboard" });
const pedir = async (query) => {
  const t = Date.now();
  const res = await fetch(`${BASE}/api/analytics${query}`, {
    headers: { "x-panel-token": token },
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const texto = await res.text();
  const { sales } = JSON.parse(texto);
  return { sales, ms: Date.now() - t, mb: Buffer.byteLength(texto) / 1024 / 1024 };
};

try {
  const desde = new Date();
  desde.setDate(desde.getDate() - 32);
  desde.setHours(0, 0, 0, 0);

  const recortado = await pedir(`?desde=${encodeURIComponent(desde.toISOString())}`);
  const todo = await pedir("");

  nota(`con ?desde: ${recortado.sales.length} ventas · ${recortado.mb.toFixed(2)} MB · ${(recortado.ms / 1000).toFixed(2)} s`);
  nota(`sin ?desde: ${todo.sales.length} ventas · ${todo.mb.toFixed(2)} MB · ${(todo.ms / 1000).toFixed(2)} s`);

  if (recortado.sales.length < todo.sales.length)
    ok("?desde= devuelve menos ventas que pedirlo todo");
  else
    fail("?desde= no filtró nada: la consulta no lo está usando");

  if (recortado.mb < todo.mb / 2)
    ok(`el periodo pesa menos de la mitad (${recortado.mb.toFixed(2)} MB contra ${todo.mb.toFixed(2)} MB)`);
  else
    fail("el recorte casi no bajó el peso de la respuesta");

  const fuera = recortado.sales.filter((s) => new Date(s.created_at) < desde);
  if (fuera.length === 0) ok("ninguna venta vino de antes del periodo pedido");
  else fail(`${fuera.length} ventas vinieron de antes de ?desde=`);

  const unaVenta = recortado.sales[0];
  if (unaVenta && unaVenta.sale_items?.[0] && "costo_unitario" in unaVenta.sale_items[0])
    ok("los renglones traen el costo congelado");
  else if (!unaVenta)
    nota("no hay ventas en el periodo, no se pudo revisar el costo congelado");
  else
    fail("los renglones llegaron sin costo_unitario");

  if (unaVenta && !("ubicacion" in unaVenta))
    ok("ya no viajan columnas que la pantalla no usa (ubicacion, delivery_status, …)");
  else if (unaVenta)
    fail("siguen viajando columnas de más");

  // Sin ?desde sigue existiendo: es "Histórico Completo".
  if (todo.sales.length > 0) ok("sin ?desde sigue devolviendo todo (Histórico Completo)");
  else fail("sin ?desde no devolvió nada");
} catch (err) {
  fail(`no se pudo hablar con ${BASE}: ${err.message}`);
}

console.log(fallos === 0 ? "\nTodo bien.\n" : `\n${fallos} falla(s).\n`);

// Salir de golpe con sockets de `fetch` todavía abiertos truena libuv en Windows
// —"Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)"— y la prueba contesta 127
// aunque TODO haya pasado. Un respiro antes de salir y el código que contesta es el bueno.
process.exitCode = fallos === 0 ? 0 : 1;
setTimeout(() => process.exit(process.exitCode), 300).unref();
