import { Client } from "pg";
import { acomodarPedidoWebPagado } from "../lib/ubicaciones.js";
import { tokenDePrueba } from "./tokenDePrueba.mjs";

// Antes, un pedido web era un recado: la clienta pedía, alguien le hablaba, cobraba y
// al cobrar le elegía caja o estante con la pantalla enfrente. Pagando en línea no hay
// nadie enfrente: la venta puede caer el sábado a las once de la noche, con la tienda
// cerrada hasta el lunes. Si nadie le da lugar y nadie deja el recado, el producto sale
// del inventario y se queda tirado sin que nadie sepa que hay que guardarlo.
//
// Esta prueba es el fin de semana del dueño: varios pedidos pagados solos, uno tras
// otro, y al final todos tienen que tener lugar, recado en la Bitácora, y NINGUNA caja
// compartida entre dos clientas.
//
// Uso:
//   node --import ./scripts/resolverDeLib.mjs scripts/prueba-pedido-web-acomodado.mjs
//
// Los productos de prueba llevan stock 2 y todo se borra al final: la base es la real.

const BASE = process.env.BASE_URL || "http://localhost:3000";
const MARCA = "PRUEBA_PEDIDO_WEB";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const clientes = [];
const productos = [];
const ventas = [];

async function nuevaClienta(quien) {
  const r = await db.query(
    `insert into clients (name, instagram) values ($1, $2) returning id`,
    [`${MARCA} ${quien}`, `prueba_web_${quien}_${Date.now().toString(36)}`]
  );
  clientes.push(r.rows[0].id);
  return r.rows[0].id;
}

async function nuevoProducto(quien) {
  // Stock 2, regla de la casa: esta es la base de verdad.
  const r = await db.query(
    `insert into products (name, category, stock, cost, price) values ($1, $2, 2, 10, 100) returning id`,
    [`${MARCA} ${quien}`, "Pruebas"]
  );
  productos.push(r.rows[0].id);
  return r.rows[0].id;
}

// Un pedido web tal como lo deja el checkout después de que MercadoPago confirma el pago:
// ya pagado, marcado "Pedido Web" y SIN lugar, que es justo lo que hay que resolver.
async function pedidoWebPagado(clientId, piezas) {
  const productoId = await nuevoProducto(`producto ${productos.length + 1}`);
  const v = await db.query(
    `insert into sales (client_id, total, down_payment, status, payment_method)
     values ($1, $2, $2, 'paid', 'Pedido Web') returning id`,
    [clientId, 100 * piezas]
  );
  const ventaId = v.rows[0].id;
  ventas.push(ventaId);
  await db.query(
    `insert into sale_items (sale_id, product_id, quantity, unit_price, delivery_status)
     values ($1, $2, $3, 100, 'pending')`,
    [ventaId, productoId, piezas]
  );
  return ventaId;
}

const lugarDe = async (ventaId) =>
  (await db.query(`select ubicacion, caja from sales where id = $1`, [ventaId])).rows[0];

const recadoDe = async (ventaId) =>
  (await db.query(`select productos, hecha from bitacora_tareas where sale_id = $1`, [ventaId])).rows;

try {
  // 1. Dos productos de una clienta nueva: eso es una caja.
  const ana = await nuevaClienta("ana");
  const v1 = await pedidoWebPagado(ana, 2);
  const r1 = await acomodarPedidoWebPagado(v1);
  const l1 = await lugarDe(v1);

  if (l1.ubicacion === "caja" && l1.caja != null) ok(`dos productos de una clienta nueva estrenan caja (la ${l1.caja})`);
  else fail(`dos productos tenían que ir a una caja y quedaron en "${l1.ubicacion || "ningún lugar"}"`);

  const rec1 = await recadoDe(v1);
  if (rec1.length === 1 && !rec1[0].hecha) ok("quedó UN recado pendiente en la Bitácora, no cero ni dos");
  else fail(`la Bitácora tiene ${rec1.length} recados para ese pedido`);
  if (rec1[0]?.productos?.includes(MARCA)) ok(`el recado dice qué guardar: "${rec1[0].productos}"`);
  else fail(`el recado no dice qué producto es: "${rec1[0]?.productos}"`);

  // 2. Un solo producto de otra clienta nueva: estante, para no quemar una caja.
  const beto = await nuevaClienta("bere");
  const v2 = await pedidoWebPagado(beto, 1);
  await acomodarPedidoWebPagado(v2);
  const l2 = await lugarDe(v2);
  if (l2.ubicacion === "estante") ok("un solo producto se va al estante");
  else fail(`un solo producto tenía que ir al estante y quedó en "${l2.ubicacion || "ningún lugar"}"`);
  if ((await recadoDe(v2)).length === 1) ok("y también deja su recado");
  else fail("el pedido de estante no dejó recado");

  // 3. Otra clienta con dos productos: caja, pero NO la misma que la primera.
  const cris = await nuevaClienta("cris");
  const v3 = await pedidoWebPagado(cris, 2);
  await acomodarPedidoWebPagado(v3);
  const l3 = await lugarDe(v3);
  if (l3.ubicacion === "caja" && l3.caja != null && Number(l3.caja) !== Number(l1.caja))
    ok(`la siguiente clienta estrena OTRA caja (la ${l3.caja}, no la ${l1.caja})`);
  else fail(`dos clientas acabaron en la misma caja (${l1.caja} y ${l3.caja}): su mercancía se revuelve`);

  // 4. La primera clienta compra otra vez: se junta en la caja que ya tiene.
  const v4 = await pedidoWebPagado(ana, 1);
  await acomodarPedidoWebPagado(v4);
  const l4 = await lugarDe(v4);
  if (l4.ubicacion === "caja" && Number(l4.caja) === Number(l1.caja))
    ok(`su segundo pedido se junta en su misma caja (${l1.caja}), no en una nueva`);
  else fail(`su segundo pedido se fue a "${l4.ubicacion} ${l4.caja}" en vez de a su caja ${l1.caja}`);

  // 5. Si alguien ya le puso lugar a mano, no se lo movemos.
  const dany = await nuevaClienta("dany");
  const v5 = await pedidoWebPagado(dany, 2);
  await db.query(`update sales set ubicacion='estante' where id=$1`, [v5]);
  const r5 = await acomodarPedidoWebPagado(v5);
  const l5 = await lugarDe(v5);
  if (r5 === null && l5.ubicacion === "estante") ok("un pedido que ya tenía lugar no se toca");
  else fail(`le movió el lugar a un pedido que ya lo tenía: quedó en "${l5.ubicacion}"`);

  // 6. Reintento: MercadoPago manda el mismo aviso otra vez y no puede duplicar el recado.
  await acomodarPedidoWebPagado(v1);
  if ((await recadoDe(v1)).length === 1) ok("si el aviso de pago llega dos veces, el recado sigue siendo uno");
  else fail("el reintento del aviso duplicó el recado en la Bitácora");

  // 7. Y la Bitácora lo enseña como lo va a leer la trabajadora: con su lugar y la
  //    etiqueta de pedido web, para que sepa que ya está pagado y hay que ir por la pieza.
  const r = await fetch(`${BASE}/api/panel/bitacora`, {
    headers: { "x-panel-token": tokenDePrueba("admin", "Prueba") },
  });
  if (!r.ok) {
    out.push(`  --    la Bitácora respondió ${r.status}; no se pudo revisar la pantalla`);
  } else {
    const { dias } = await r.json();
    const todas = (dias || []).flatMap((d) => d.tareas);
    const mias = todas.filter((t) => (t.productos || "").includes(MARCA));
    if (mias.length >= 4) ok(`los ${mias.length} pedidos del fin de semana salen en la Bitácora`);
    else fail(`solo ${mias.length} de los pedidos salen en la Bitácora`);
    if (mias.every((t) => t.ubicacion === "caja" ? t.caja != null : t.ubicacion === "estante"))
      ok("cada recado dice dónde va: caja con número, o estante");
    else fail("algún recado salió sin lugar: " + JSON.stringify(mias.map((t) => [t.ubicacion, t.caja])));
    if (mias.length && mias.every((t) => t.pedidoWeb)) ok("y van marcados como pedido web ya pagado");
    else fail("la Bitácora no distingue un pedido web de una venta de mostrador");
  }
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  // La base es la de producción: no se deja nada.
  if (ventas.length) {
    await db.query(`delete from bitacora_tareas where sale_id = any($1::uuid[])`, [ventas]);
    await db.query(`delete from sale_items where sale_id = any($1::uuid[])`, [ventas]);
    await db.query(`delete from sales where id = any($1::uuid[])`, [ventas]);
  }
  if (productos.length) await db.query(`delete from products where id = any($1::uuid[])`, [productos]);
  if (clientes.length) await db.query(`delete from clients where id = any($1::uuid[])`, [clientes]);
  await db.end();
}

console.log("\nUn pedido web pagado en línea se acomoda solo\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
