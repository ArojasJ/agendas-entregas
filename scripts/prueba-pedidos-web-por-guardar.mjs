import { readFileSync } from "fs";
import { Client } from "pg";
import { faltaGuardarElProducto, faltaDecirDondeSeGuarda } from "../lib/faltaGuardar.js";

// "Falta decir dónde se guardan", en Pedidos Web, pedía acomodar 64 pedidos. Solo UNO
// tenía mercancía en la bodega: los otros 63 estaban entregados o metidos en un paquete,
// algunos desde mayo. La pantalla preguntaba si la VENTA tenía lugar, y el filtro que
// debía descartar lo entregado no descartaba nada, porque la consulta nunca pedía
// `delivery_status`: `undefined !== "delivered"` es `true` para todo.
//
// Una lista así no se limpia nunca. Quien la abre y ve 64 renglones de los que 63 están
// mal, deja de abrirla — y el día que caiga ahí un pedido de verdad, se queda tirado.
//
// Uso: node --import ./scripts/resolverDeLib.mjs scripts/prueba-pedidos-web-por-guardar.mjs

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

// ─── 1. El filtro, sin tocar la base ────────────────────────────────────────────────

const enLaBodega = { delivery_status: "pending", paquete_booking_id: null, ubicacion: null };

if (faltaGuardarElProducto(enLaBodega)) ok("un producto pagado que sigue en la bodega SÍ pide lugar");
else fail("un producto en la bodega no está pidiendo lugar: se va a quedar tirado");

if (!faltaGuardarElProducto({ ...enLaBodega, delivery_status: "delivered" }))
  ok("uno ya entregado no: se fue de la bodega");
else fail("está pidiendo guardar algo que la clienta ya se llevó");

if (!faltaGuardarElProducto({ ...enLaBodega, paquete_booking_id: "abc" }))
  ok("uno dentro de un paquete armado tampoco: el paquete YA es su lugar");
else fail("está pidiendo guardar algo que ya está empacado");

if (!faltaGuardarElProducto({ ...enLaBodega, ubicacion: "estante" }))
  ok("y uno que ya trae su lugar escrito tampoco");
else fail("está pidiendo lugar para algo que ya lo tiene");

// Lo que originó todo: el renglón llega sin el dato y nadie se entera.
const avisos = [];
const warnReal = console.warn;
console.warn = (m) => avisos.push(m);
const sinElDato = faltaGuardarElProducto({ quantity: 1, unit_price: 100 });
console.warn = warnReal;
if (avisos.length === 1 && sinElDato)
  ok("si la consulta no pidió delivery_status, avisa a gritos en vez de colarlo todo");
else fail(`sin delivery_status contestó ${sinElDato} y avisó ${avisos.length} veces`);

// Una venta se enseña por sus productos, no por su propio campo.
const venta = { client_id: "c1", status: "paid", ubicacion: null, sale_items: [] };
if (!faltaDecirDondeSeGuarda({ ...venta, sale_items: [{ ...enLaBodega, delivery_status: "delivered" }] }))
  ok("una venta con todo entregado no sale en la lista");
else fail("una venta entregada completa sigue pidiendo lugar");

if (faltaDecirDondeSeGuarda({ ...venta, sale_items: [{ ...enLaBodega, delivery_status: "delivered" }, enLaBodega] }))
  ok("pero una entregada a medias sí, por lo que le queda");
else fail("una venta con una pieza pendiente no está saliendo");

if (!faltaDecirDondeSeGuarda({ ...venta, ubicacion: "caja", caja: 7, sale_items: [enLaBodega] }))
  ok("y una que ya tiene caja no se vuelve a preguntar");
else fail("está volviendo a preguntar por una venta que ya tiene caja");

if (!faltaDecirDondeSeGuarda({ ...venta, client_id: null, sale_items: [enLaBodega] }))
  ok("una venta de mostrador, sin clienta, no tiene nada que guardar");
else fail("una venta sin clienta está pidiendo caja");

// ─── 2. La causa raíz: que la consulta pida el dato ─────────────────────────────────

const ruta = readFileSync(new URL("../app/api/sales/route.js", import.meta.url), "utf8");
const bloque = ruta.slice(ruta.indexOf("sale_items ("), ruta.indexOf("payments ( amount"));
const faltantes = ["delivery_status", "paquete_booking_id", "ubicacion"].filter((c) => !bloque.includes(c));
if (faltantes.length === 0) ok("/api/sales manda los datos del lugar: el filtro puede filtrar");
else fail("/api/sales no pide " + faltantes.join(", ") + ": el filtro vuelve a no filtrar nada");

// ─── 3. Contra la base de verdad ────────────────────────────────────────────────────

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
try {
  const { rows } = await db.query(`
    select v.id, v.client_id, v.status, v.ubicacion, v.payment_method,
           coalesce(json_agg(json_build_object(
             'delivery_status', si.delivery_status,
             'paquete_booking_id', si.paquete_booking_id,
             'ubicacion', si.ubicacion
           )) filter (where si.id is not null), '[]') sale_items
    from sales v
    left join sale_items si on si.sale_id = v.id
    where v.payment_method = 'Pedido Web'
    group by v.id`);

  const salen = rows.filter(faltaDecirDondeSeGuarda);

  // La verdad, calculada en SQL por otro camino: ventas con al menos un producto que
  // sigue en la bodega.
  const { rows: verdad } = await db.query(`
    select distinct v.id
    from sales v
    join sale_items si on si.sale_id = v.id
    where v.payment_method = 'Pedido Web'
      and v.client_id is not null
      and v.ubicacion is null
      and v.status not in ('catalog_pending','catalog_viewed','pending_payment','cancelled')
      and si.delivery_status <> 'delivered'
      and si.paquete_booking_id is null
      and si.ubicacion is null`);

  const esperados = new Set(verdad.map((r) => r.id));
  const sobran = salen.filter((v) => !esperados.has(v.id));
  const faltan = [...esperados].filter((id) => !salen.some((v) => v.id === id));

  out.push(`  --    de ${rows.length} pedidos web, la pantalla enseña ${salen.length}`);

  if (sobran.length === 0) ok("no pide guardar nada que ya esté entregado o empacado");
  else fail(`pide guardar ${sobran.length} que ya no están en la bodega`);

  if (faltan.length === 0) ok("y no se le escapa ningún producto que siga en la bodega");
  else fail(`se le escapan ${faltan.length} productos que siguen guardados sin lugar`);
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  await db.end();
}

console.log("\nPedidos web a los que de verdad les falta lugar\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
