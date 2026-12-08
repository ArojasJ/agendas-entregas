import { Client } from "pg";
import {
  costoEnPesos, costoEnDolares, renglonDeCompra, totalesDeLaVuelta,
  cotejarContraTickets, TAX,
} from "../lib/registroCompras.js";

// Registro de compras: la vuelta a Estados Unidos.
//
// Lo que esta prueba cuida, que es lo que se puede romper sin que nadie se entere:
//
//   · la cuenta del dólar, que hasta hoy se hacía con una calculadora aparte,
//   · que "$20" no se vuelva un cero silencioso —ocho muñequeras Coach entraron en cero—,
//   · que capturando desde TRES computadoras a la vez no se pierda ninguna pieza, y
//   · que una vuelta ya cerrada no acepte nada más: ese número ya se cotejó.
//
// Uso: node --env-file=.env.local scripts/prueba-registro-de-compras.mjs

const ETIQUETA = "PRUEBA REGISTRO COMPRAS";
const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };
const conectar = async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
};

const db = await conectar();
let vuelta = null, simple = null, conVar = null, variante = null;

try {
  out.push("\n  La cuenta que se hacía con calculadora");

  // $20 de etiqueta, 8% de tax, dólar a 19.50.
  if (costoEnPesos({ usd: 20, tipoCambio: 19.5 }) === 421.2)
    ok("$20 USD × 1.08 × 19.50 = $421.20");
  else fail(`dio ${costoEnPesos({ usd: 20, tipoCambio: 19.5 })}, se esperaba 421.20`);

  // El ticket americano YA trae el tax; la etiqueta no. Por eso se compara con tax.
  if (costoEnDolares({ usd: 20 }) === 21.6) ok("en dólares con el tax adentro son $21.60, que es lo que dirá el ticket");
  else fail(`en dólares dio ${costoEnDolares({ usd: 20 })}`);

  // Lo que la gente de verdad teclea y pega.
  if (costoEnPesos({ usd: "$20.00", tipoCambio: "19.50" }) === 421.2)
    ok('pegar "$20.00" con signo de pesos da lo mismo');
  else fail("el signo de pesos rompió la cuenta");

  // NUNCA cero por no entender. Un cero aquí entra al inventario como ganancia completa.
  if (costoEnPesos({ usd: "abc", tipoCambio: 19.5 }) === null) ok("un dedazo contesta null, nunca cero");
  else fail(`"abc" dio ${costoEnPesos({ usd: "abc", tipoCambio: 19.5 })} en vez de null`);

  if (costoEnPesos({ usd: 20, tipoCambio: 0 }) === null) ok("un dólar en cero no pasa: dejaría todo el inventario gratis");
  else fail("un tipo de cambio de cero pasó");

  const r = renglonDeCompra({ usd: 20, cantidad: 3, tipoCambio: 19.5 });
  if (r && r.totalMxn === 1263.6 && r.totalUsd === 64.8 && r.piezas === 3)
    ok("3 piezas son $1,263.60 y $64.80 USD");
  else fail("el renglón de 3 piezas salió " + JSON.stringify(r));

  if (renglonDeCompra({ usd: 20, cantidad: 0, tipoCambio: 19.5 }) === null)
    ok("cero piezas no es un renglón");
  else fail("dejó capturar cero piezas");

  out.push("\n  El coteje contra los tickets");

  const cot = cotejarContraTickets({
    items: [
      { cantidad: 2, costo_mxn: 421.2, costo_usd_con_tax: 21.6 },
      { cantidad: 1, costo_mxn: 210.6, costo_usd_con_tax: 10.8 },
    ],
    tickets: [{ monto_usd: 60 }, { monto_usd: 10 }],
    tipoCambio: 19.5,
  });
  if (cot.registrado.usd === 54 && cot.registrado.piezas === 3)
    ok("lo registrado son 3 piezas y $54.00 USD");
  else fail("lo registrado salió " + JSON.stringify(cot.registrado));

  if (cot.tickets.usd === 70 && cot.diferencia.usd === 16)
    ok("los tickets dicen $70.00 y faltan $16.00 USD por explicar");
  else fail("el coteje salió " + JSON.stringify(cot));

  // El porcentaje va sobre lo que dicen los TICKETS, que es lo que de verdad se pagó.
  if (cot.diferencia.porcentaje === 22.9) ok("la diferencia es 22.9% de lo que se pagó");
  else fail(`el porcentaje salió ${cot.diferencia.porcentaje}`);

  out.push("\n  La vuelta, en la base");

  // Stock 2: la base de las pruebas es la de verdad.
  simple = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1,'Pruebas',2,100,300) returning id`,
    [ETIQUETA + " SIMPLE"])).rows[0].id;
  conVar = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1,'Pruebas',0,0,0) returning id`,
    [ETIQUETA + " CON VARIANTE"])).rows[0].id;
  variante = (await db.query(
    `insert into product_variants (product_id, option_type, name, stock, cost, price)
     values ($1,'Color','NEGRA',2,55,200) returning id`, [conVar])).rows[0].id;

  vuelta = (await db.query(
    `insert into compras (nombre, tipo_cambio, tax, abierta_por) values ($1,19.5,0.08,'Prueba') returning id`,
    [ETIQUETA])).rows[0].id;

  // Una sola vuelta abierta: si cada quien abre la suya, los totales se parten.
  let bloqueo = false;
  try { await db.query(`insert into compras (nombre, tipo_cambio) values ('OTRA', 19.5)`); }
  catch { bloqueo = true; }
  if (bloqueo) ok("la base no deja abrir una segunda vuelta mientras haya una abierta");
  else fail("se abrieron dos vueltas a la vez: los totales se parten en dos");

  const capturar = async (cliente, productId, varianteId, piezas, usd) => cliente.query(
    `select * from registrar_compra_item($1,$2,$3,$4,false,$5,$6,$7,$8,$9,'Prueba')`,
    [vuelta, productId, varianteId, ETIQUETA, piezas, usd,
      costoEnDolares({ usd }), costoEnPesos({ usd, tipoCambio: 19.5 }), 350]);

  await capturar(db, simple, null, 3, 20);
  const p1 = (await db.query(`select stock, cost, price from products where id=$1`, [simple])).rows[0];
  if (Number(p1.stock) === 5) ok("capturar 3 piezas sobre 2 que había deja 5: SUMA, no reemplaza");
  else fail(`el stock quedó en ${p1.stock}, se esperaba 5`);
  if (Number(p1.cost) === 421.2 && Number(p1.price) === 350)
    ok("y le dejó el costo nuevo ($421.20) y el precio");
  else fail(`costo ${p1.cost} precio ${p1.price}`);

  // Con variante, todo se le hace a la VARIANTE: ahí vive el costo de los 267 productos
  // que tienen color o talla, y el del producto padre está en cero.
  await capturar(db, conVar, variante, 4, 10);
  const v1 = (await db.query(`select stock, cost from product_variants where id=$1`, [variante])).rows[0];
  const padre = (await db.query(`select stock, cost from products where id=$1`, [conVar])).rows[0];
  if (Number(v1.stock) === 6 && Number(v1.cost) === 210.6)
    ok("con variante, el stock y el costo le tocan a la variante (6 piezas, $210.60)");
  else fail(`la variante quedó en stock ${v1.stock} costo ${v1.cost}`);
  if (Number(padre.stock) === 0) ok("y el producto padre no se movió, como debe ser");
  else fail(`el padre se movió a ${padre.stock}`);

  out.push("\n  Tres computadoras capturando a la vez");

  // Esto es lo que el modo normal —leer el stock, sumarle, escribirlo— pierde en
  // silencio: los tres leen 5, el último escribe y los otros dos se borran.
  const antes = Number((await db.query(`select stock from products where id=$1`, [simple])).rows[0].stock);
  const otros = await Promise.all([conectar(), conectar()]);
  await Promise.all([
    capturar(db, simple, null, 3, 20),
    capturar(otros[0], simple, null, 5, 20),
    capturar(otros[1], simple, null, 7, 20),
  ]);
  for (const c of otros) await c.end();
  const despues = Number((await db.query(`select stock from products where id=$1`, [simple])).rows[0].stock);
  if (despues === antes + 15) ok(`las tres capturas aterrizaron: ${antes} + 3 + 5 + 7 = ${despues}`);
  else fail(`se perdieron piezas: quedó en ${despues}, se esperaba ${antes + 15}`);

  out.push("\n  Deshacer y cerrar");

  const ultimo = (await db.query(
    `select id, cantidad from compra_items where compra_id=$1 order by created_at desc limit 1`, [vuelta])).rows[0];
  const stockAntes = Number((await db.query(`select stock from products where id=$1`, [simple])).rows[0].stock);
  await db.query(`select deshacer_compra_item($1)`, [ultimo.id]);
  const stockDespues = Number((await db.query(`select stock from products where id=$1`, [simple])).rows[0].stock);
  if (stockDespues === stockAntes - ultimo.cantidad)
    ok(`deshacer un renglón le devuelve sus ${ultimo.cantidad} piezas al inventario`);
  else fail(`el stock quedó en ${stockDespues}, se esperaba ${stockAntes - ultimo.cantidad}`);

  // Los totales que se enseñan arriba mientras se captura.
  const items = (await db.query(
    `select cantidad, costo_mxn, costo_usd_con_tax from compra_items where compra_id=$1`, [vuelta])).rows;
  const t = totalesDeLaVuelta(items);
  if (t.piezas > 0 && t.mxn > 0 && t.usd > 0)
    ok(`los totales de la vuelta: ${t.productos} renglones, ${t.piezas} piezas, $${t.mxn} y $${t.usd} USD`);
  else fail("los totales salieron en cero: " + JSON.stringify(t));

  await db.query(`update compras set estado='cerrada', cerrada_at=now() where id=$1`, [vuelta]);
  let rechazo = false;
  try { await capturar(db, simple, null, 1, 20); } catch { rechazo = true; }
  if (rechazo) ok("una vuelta cerrada ya no acepta productos: ese número ya se cotejó");
  else fail("se le agregó un producto a una vuelta cerrada");

  if (TAX === 0.08) ok("el tax sigue en 8%");
  else fail(`el tax está en ${TAX}`);
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (vuelta) {
    await db.query(`delete from compra_items where compra_id=$1`, [vuelta]);
    await db.query(`delete from compra_tickets where compra_id=$1`, [vuelta]);
    await db.query(`delete from compras where id=$1`, [vuelta]);
  }
  if (variante) await db.query(`delete from product_variants where id=$1`, [variante]);
  for (const p of [simple, conVar]) if (p) await db.query(`delete from products where id=$1`, [p]);
  out.push("  --    datos de prueba eliminados");
  await db.end();
}

console.log("\nRegistro de compras\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
