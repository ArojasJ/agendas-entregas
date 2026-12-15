import { Client } from "pg";
import fs from "fs";
import {
  guardarLugarDelProducto, cajasLibres, duenosDeCajas, liberarSiYaNoQuedaNada,
} from "../lib/ubicaciones.js";

// El lugar de UN producto, cuando no cabe donde está lo demás.
//
// Se vende un espejo grande con tres blusas: las blusas caben en la caja 54, el espejo
// no. Hasta hoy había que elegir un solo lugar para TODA la venta, así que o se mandaba
// todo al estante o se anotaba una caja donde el espejo no está.
//
// Lo que esta prueba cuida de verdad no es que se pueda mover —eso se ve a simple
// vista— sino las dos cosas que fallarían EN SILENCIO:
//
//   1. El disparador trg_bajar_lugar_a_los_productos copia el lugar de la venta a todos
//      sus productos en cada escritura. Si deja de respetar lugar_propio, el espejo
//      regresa solo a la caja y nadie se entera hasta ir a buscarlo.
//   2. cajasLibres() y duenosDeCajas() son lo único que impide meter mercancía de dos
//      clientas en la misma caja. Si le preguntan a la VENTA, una caja ocupada por un
//      solo producto movido a mano se ve LIBRE y se le entrega a otra persona. Es el
//      caso de la caja 29 de Michelle Ac, que ya pasó una vez.
//
// Uso:
//   node --env-file=.env.local --import ./scripts/resolverDeLib.mjs scripts/prueba-guardar-aparte.mjs
//
// Los productos de prueba llevan stock 2 y todo se borra al final: la base es la real.

const MARCA = "PRUEBA LUGAR POR PRODUCTO";
const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const lugarDe = async (id) =>
  (await db.query("select ubicacion, caja, lugar_propio from sale_items where id = $1", [id])).rows[0];

let cliente = null, blusa = null, espejo = null, venta = null, itemBlusa = null, itemEspejo = null;

try {
  // ── El escenario ──
  cliente = (await db.query(
    `insert into clients (name, instagram) values ($1, $2) returning id`,
    [MARCA, "@prueba_lugar_producto"]
  )).rows[0].id;

  blusa  = (await db.query(`insert into products (name, category, stock, cost, price) values ($1,'Pruebas',2,100,300) returning id`, [MARCA + " BLUSA"])).rows[0].id;
  espejo = (await db.query(`insert into products (name, category, stock, cost, price) values ($1,'Pruebas',2,100,900) returning id`, [MARCA + " ESPEJO"])).rows[0].id;

  venta = (await db.query(
    `insert into sales (client_id, total, down_payment, status, payment_method)
     values ($1, 1200, 1200, 'paid', 'Efectivo') returning id`, [cliente]
  )).rows[0].id;

  itemBlusa = (await db.query(
    `insert into sale_items (sale_id, product_id, quantity, unit_price, delivery_status)
     values ($1,$2,1,300,'pending') returning id`, [venta, blusa]
  )).rows[0].id;
  itemEspejo = (await db.query(
    `insert into sale_items (sale_id, product_id, quantity, unit_price, delivery_status)
     values ($1,$2,1,900,'pending') returning id`, [venta, espejo]
  )).rows[0].id;

  // Dos cajas libres de verdad, para no pisarle la suya a nadie.
  const { libres } = await cajasLibres(4);
  if (libres.length < 2) throw new Error("no hay dos cajas libres para la prueba");
  const [cajaA, cajaB] = libres;

  // ── 1. Lo normal no cambia: la venta manda y todos heredan ──
  await db.query(`update sales set ubicacion='caja', caja=$2 where id=$1`, [venta, cajaA]);
  const b1 = await lugarDe(itemBlusa), e1 = await lugarDe(itemEspejo);
  if (b1.ubicacion === "caja" && Number(b1.caja) === cajaA && e1.ubicacion === "caja" && Number(e1.caja) === cajaA)
    ok(`vendiendo normal, los dos productos heredan la caja ${cajaA} de su compra`);
  else fail(`el disparador dejó de bajar el lugar: blusa=${b1.ubicacion}/${b1.caja}, espejo=${e1.ubicacion}/${e1.caja}`);

  if (!b1.lugar_propio && !e1.lugar_propio) ok("y nacen sin lugar propio, que es seguir a la venta");
  else fail("un producto heredado quedó marcado con lugar propio");

  // ── 2. El espejo no cabe: se manda al estante, solo él ──
  await guardarLugarDelProducto({ itemId: itemEspejo, tipo: "estante" });
  const b2 = await lugarDe(itemBlusa), e2 = await lugarDe(itemEspejo);
  if (e2.ubicacion === "estante" && e2.lugar_propio) ok("el espejo se va al estante y queda marcado como lugar propio");
  else fail(`el espejo no se movió: ${e2.ubicacion}/${e2.caja}, propio=${e2.lugar_propio}`);
  if (b2.ubicacion === "caja" && Number(b2.caja) === cajaA) ok("y la blusa se queda en su caja, sin enterarse");
  else fail(`mover el espejo le movió la blusa: ${b2.ubicacion}/${b2.caja}`);

  // ── 3. EL CORAZÓN: mover la compra entera no se lleva al espejo ──
  await db.query(`update sales set ubicacion='caja', caja=$2 where id=$1`, [venta, cajaB]);
  const b3 = await lugarDe(itemBlusa), e3 = await lugarDe(itemEspejo);
  if (b3.ubicacion === "caja" && Number(b3.caja) === cajaB) ok(`moviendo la compra a la caja ${cajaB}, la blusa se va con ella`);
  else fail(`la blusa no siguió a su compra: ${b3.ubicacion}/${b3.caja}`);
  if (e3.ubicacion === "estante") ok("y el espejo SE QUEDA en el estante: el disparador lo respeta");
  else fail(`el disparador se llevó al espejo de regreso a ${e3.ubicacion}/${e3.caja} — esto es exactamente lo que no debe pasar`);

  // ── 4. Una caja ocupada por UN SOLO producto no se puede dar por libre ──
  // El caso que de verdad duele: la compra en el estante y el espejo solo en una caja.
  // Así, sales.caja es null y preguntarle a la venta no encuentra nada.
  await db.query(`update sales set ubicacion='estante', caja=null where id=$1`, [venta]);
  await guardarLugarDelProducto({ itemId: itemEspejo, tipo: "caja", caja: cajaA });
  // La ficha de la clienta se borra a propósito: así fue el caso de Michelle Ac —la
  // caja tenía mercancía y su ficha no lo decía—. Sin esto la prueba pasaría por la
  // ficha y no probaría nada de lo que se arregló.
  await db.query(`update clients set box_1=null, box_2=null where id=$1`, [cliente]);

  const { libres: despues } = await cajasLibres(40);
  if (!despues.includes(cajaA)) ok(`la caja ${cajaA}, ocupada solo por el espejo, ya no se ofrece como libre`);
  else fail(`la caja ${cajaA} se ofrece LIBRE teniendo el espejo dentro: se le daría a otra clienta`);

  const duenos = await duenosDeCajas([cajaA]);
  if (duenos.get(cajaA)?.id === cliente) ok(`y el aviso dice de quién es la caja ${cajaA}`);
  else fail(`nadie reclama la caja ${cajaA}: al teclearla a mano no saldría ningún aviso`);

  // ── 5. Volver a juntarlo con la compra ──
  await guardarLugarDelProducto({ itemId: itemEspejo, tipo: "venta" });
  const e5 = await lugarDe(itemEspejo);
  if (e5.ubicacion === "estante" && !e5.lugar_propio) ok("volver a juntarlo le quita la marca y le devuelve el lugar de la venta");
  else fail(`no volvió con su compra: ${e5.ubicacion}/${e5.caja}, propio=${e5.lugar_propio}`);

  // ── 6. No se mueve lo que ya no está en la bodega ──
  await db.query(`update sale_items set delivery_status='delivered' where id=$1`, [itemBlusa]);
  try {
    await guardarLugarDelProducto({ itemId: itemBlusa, tipo: "estante" });
    fail("dejó mover un producto ya entregado: mandaría a buscar algo que salió por la puerta");
  } catch { ok("se niega a mover un producto ya entregado"); }

  await db.query(`update sale_items set delivery_status='pending', paquete_booking_id=null where id=$1`, [itemBlusa]);

  // ── 7. Soltar la bodega también suelta el lugar propio ──
  await guardarLugarDelProducto({ itemId: itemEspejo, tipo: "caja", caja: cajaA });
  await db.query(`update sale_items set delivery_status='delivered' where sale_id=$1`, [venta]);
  await liberarSiYaNoQuedaNada(cliente);
  const e7 = await lugarDe(itemEspejo);
  if (!e7.ubicacion && !e7.lugar_propio) ok("al no quedarle nada en la bodega, el espejo suelta su caja");
  else fail(`el espejo se quedó ocupando ${e7.ubicacion}/${e7.caja} con todo entregado: esa caja no se liberaría nunca`);

  // ── 8. Que el disparador siga respetando la marca ──
  const f = await db.query(`select prosrc from pg_proc where proname='bajar_lugar_a_los_productos'`);
  if (/lugar_propio\s*=\s*false/.test(f.rows[0]?.prosrc || ""))
    ok("trg_bajar_lugar_a_los_productos sigue respetando lugar_propio");
  else fail("el disparador volvió a pisar todos los productos: lo movido a mano se borraría solo");

  // ── 9. Y que las consultas sigan pidiendo lo que filtran ──
  const ubic = fs.readFileSync("lib/ubicaciones.js", "utf8");
  if (/from\("sale_items"\)[\s\S]{0,200}?eq\("ubicacion", "caja"\)/.test(ubic))
    ok("cajasLibres/duenosDeCajas le siguen preguntando a sale_items, no a sales");
  else fail("alguna volvió a preguntarle el lugar a la venta: las cajas de un solo producto quedarían invisibles");

  const chequeo = fs.readFileSync("app/api/panel/chequeo/route.js", "utf8");
  if (/\.is\("ubicacion", null\)/.test(chequeo) && /delivery_status, ubicacion, caja/.test(chequeo))
    ok("Chequeo filtra por el lugar del producto y su consulta pide la columna");
  else fail("Chequeo volvió a preguntarle el lugar a la venta, o dejó de pedir la columna");
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (venta) {
    await db.query(`delete from sale_items where sale_id=$1`, [venta]);
    await db.query(`delete from sales where id=$1`, [venta]);
  }
  for (const p of [blusa, espejo]) if (p) await db.query(`delete from products where id=$1`, [p]);
  if (cliente) {
    await db.query(`delete from bitacora where client_id=$1`, [cliente]).catch(() => {});
    await db.query(`delete from clients where id=$1`, [cliente]);
  }
  out.push("  --    datos de prueba eliminados");
  await db.end();
}

console.log("\nEl lugar de cada producto\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
