import { Client } from "pg";
import fs from "fs";
import { costoDelRenglon, costoDeLaVenta } from "../lib/costos.js";

// El costo de una venta es el que tenía el producto EL DÍA QUE SE VENDIÓ.
//
// Antes `sale_items` no lo guardaba y el Dashboard se lo preguntaba al producto al abrir
// el reporte. Eso rompía dos cosas que nadie veía:
//
//   1. cambiarle el costo a un producto le movía la ganancia a las ventas viejas —y el
//      módulo de Registro de compras cambia 200 a 300 costos cada mes—, y
//   2. los productos con variante tienen su costo en la variante y el del producto en
//      CERO, así que esas ventas contaban como ganancia completa.
//
// Esta prueba cubre las dos, más el aviso que avisa cuando la consulta deja de pedir la
// columna: un margen calculado con el costo de hoy se ve exactamente igual que uno bueno.
//
// Uso: node --env-file=.env.local scripts/prueba-costo-congelado.mjs

const ETIQUETA = "PRUEBA COSTO CONGELADO";
const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

let simple = null, conVariantes = null, variante = null, venta = null;

try {
  // Stock 2: la base de las pruebas es la de verdad.
  simple = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1, 'Pruebas', 2, 100, 300) returning id`,
    [ETIQUETA + " SIMPLE"]
  )).rows[0].id;

  // Un producto con variante, igual que los 267 reales: el costo vive en la variante y
  // el del producto padre se queda en cero.
  conVariantes = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1, 'Pruebas', 2, 0, 0) returning id`,
    [ETIQUETA + " CON VARIANTE"]
  )).rows[0].id;
  variante = (await db.query(
    `insert into product_variants (product_id, option_type, name, stock, cost, price)
     values ($1, 'Color', 'NEGRA', 2, 55, 200) returning id`, [conVariantes]
  )).rows[0].id;

  venta = (await db.query(
    `insert into sales (total, down_payment, status, payment_method) values (500, 500, 'paid', 'Efectivo') returning id`
  )).rows[0].id;

  await db.query(
    `insert into sale_items (sale_id, product_id, quantity, unit_price, delivery_status)
     values ($1, $2, 1, 300, 'delivered')`, [venta, simple]);
  await db.query(
    `insert into sale_items (sale_id, product_id, variant_id, quantity, unit_price, delivery_status)
     values ($1, $2, $3, 1, 200, 'delivered')`, [venta, conVariantes, variante]);

  const lee = async () => (await db.query(
    `select product_id, variant_id, quantity, costo_unitario from sale_items where sale_id=$1 order by variant_id nulls first`,
    [venta]
  )).rows;

  const [rSimple, rVariante] = await lee();

  // 1. El disparador congela el costo solo, sin que la pantalla se acuerde.
  if (Number(rSimple.costo_unitario) === 100) ok("al nacer el renglón, la base le congela el costo (100)");
  else fail(`el renglón simple quedó con costo_unitario = ${rSimple.costo_unitario}, se esperaba 100`);

  // 2. Lo que escondía $144,105: con variante, el costo es el de la VARIANTE.
  if (Number(rVariante.costo_unitario) === 55)
    ok("con variante toma el costo de la variante (55) y no el del producto padre, que está en cero");
  else fail(`el renglón con variante quedó en ${rVariante.costo_unitario}, se esperaba 55 — eso lo contaría como ganancia completa`);

  // 3. El corazón del asunto: el Registro de compras va a subir costos cada mes.
  await db.query(`update products set cost = 999 where id = $1`, [simple]);
  await db.query(`update product_variants set cost = 777 where id = $1`, [variante]);
  const [dSimple, dVariante] = await lee();
  if (Number(dSimple.costo_unitario) === 100 && Number(dVariante.costo_unitario) === 55)
    ok("subirle el costo al producto NO le mueve la ganancia a la venta vieja");
  else fail(`la venta vieja cambió sola: ${dSimple.costo_unitario} y ${dVariante.costo_unitario}`);

  // 4. La cuenta que hace el Dashboard.
  const renglones = (await lee()).map((r) => ({ costo_unitario: r.costo_unitario, quantity: r.quantity }));
  if (costoDeLaVenta(renglones) === 155) ok("la venta de prueba cuesta 155, no 0 ni 1,776");
  else fail(`costoDeLaVenta() dio ${costoDeLaVenta(renglones)}, se esperaba 155`);

  // 5. Un renglón al que la consulta no le pidió la columna tiene que GRITAR. Si se queda
  //    callado, un margen calculado con el costo de hoy se ve igual que uno bueno — es la
  //    misma trampa del filtro de Pedidos Web que no filtraba nada.
  let grito = false;
  const antes = console.warn;
  console.warn = () => { grito = true; };
  costoDelRenglon({ quantity: 1, products: { cost: 40 } });
  console.warn = antes;
  if (grito) ok("un renglón sin `costo_unitario` avisa a gritos en vez de calcular callado");
  else fail("un renglón sin `costo_unitario` pasó en silencio");

  // 6. Y que la consulta siga pidiéndola. Esto es lo que se olvida al tocar el archivo.
  const fuente = fs.readFileSync("app/api/analytics/route.js", "utf8");
  if (/sale_items\s*\([^)]*costo_unitario/.test(fuente))
    ok("/api/analytics sigue pidiendo costo_unitario");
  else fail("/api/analytics dejó de pedir costo_unitario: el Dashboard volvería al costo de hoy");

  // 7. Que el disparador siga instalado.
  const t = await db.query(`select 1 from pg_trigger where tgname = 'trg_congelar_el_costo'`);
  if (t.rowCount === 1) ok("trg_congelar_el_costo sigue instalado en la base");
  else fail("no está trg_congelar_el_costo: los renglones nuevos nacerían sin costo");

  // 8. Y que no quede ninguna venta real sin su costo.
  const h = await db.query(`select count(*) c from sale_items where costo_unitario is null`);
  if (Number(h.rows[0].c) === 0) ok("ningún renglón de venta quedó sin costo congelado");
  else fail(`${h.rows[0].c} renglones sin costo congelado`);
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (venta) {
    await db.query(`delete from sale_items where sale_id=$1`, [venta]);
    await db.query(`delete from sales where id=$1`, [venta]);
  }
  if (variante) await db.query(`delete from product_variants where id=$1`, [variante]);
  for (const p of [simple, conVariantes]) if (p) await db.query(`delete from products where id=$1`, [p]);
  out.push("  --    datos de prueba eliminados");
  await db.end();
}

console.log("\nEl costo se congela en la venta\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
