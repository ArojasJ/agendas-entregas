import { Client } from "pg";
import { costoEnPesos, costoEnDolares } from "../lib/registroCompras.js";

// Descartar una vuelta tiene que dejar el inventario EXACTAMENTE como estaba.
//
// Capturar no es inocuo: cada renglón le suma stock de verdad a un producto de verdad y
// le reescribe el costo. Si descartar devolviera las piezas pero no el costo, quedaría un
// producto con el costo de una vuelta que ya no existe, y eso no se nota nunca — hasta
// que el margen sale mal meses después.
//
// Hace falta para dos cosas, y la segunda es la grave:
//   1. ensayar el módulo sin ensuciar el inventario, y
//   2. el dólar mal tecleado: un 1.95 en vez de 19.50 deja 50 renglones diez veces abajo.
//
// Uso: node --env-file=.env.local scripts/prueba-descartar-la-vuelta.mjs

const ETIQUETA = "PRUEBA DESCARTAR";
const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const limpiar = async () => {
  await db.query(`delete from compras where nombre like $1`, [ETIQUETA + "%"]);
  await db.query(`delete from product_variants where product_id in (select id from products where name like $1)`, [ETIQUETA + "%"]);
  await db.query(`delete from products where name like $1`, [ETIQUETA + "%"]);
};
await limpiar();

try {
  // Stock 2: la base de las pruebas es la de verdad.
  const simple = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1,'Pruebas',2,100,300) returning id`,
    [ETIQUETA + " SIMPLE"])).rows[0].id;
  const conVar = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1,'Pruebas',0,0,0) returning id`,
    [ETIQUETA + " CON VARIANTE"])).rows[0].id;
  const variante = (await db.query(
    `insert into product_variants (product_id, option_type, name, stock, cost, price)
     values ($1,'Color','NEGRA',2,55,200) returning id`, [conVar])).rows[0].id;

  const foto = async () => ({
    simple: (await db.query(`select stock, cost, price from products where id=$1`, [simple])).rows[0],
    variante: (await db.query(`select stock, cost, price from product_variants where id=$1`, [variante])).rows[0],
  });
  const antes = await foto();

  const vuelta = (await db.query(
    `insert into compras (nombre, tipo_cambio, tax, abierta_por) values ($1,19.5,0.08,'Prueba') returning id`,
    [ETIQUETA])).rows[0].id;

  const capturar = (productId, varianteId, piezas, usd, precio, nuevo = false) => db.query(
    `select * from registrar_compra_item($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Prueba')`,
    [vuelta, productId, varianteId, ETIQUETA, nuevo, piezas, usd,
      costoEnDolares({ usd }), costoEnPesos({ usd, tipoCambio: 19.5 }), precio]);

  // Dos renglones del MISMO producto: es el caso que rompe un deshacer mal hecho, porque
  // el "costo anterior" del segundo es el que dejó el primero.
  await capturar(simple, null, 3, 20, 777);
  await capturar(simple, null, 4, 25, 888);
  await capturar(conVar, variante, 5, 10, 555);

  const enMedio = await foto();
  if (Number(enMedio.simple.stock) === 9 && Number(enMedio.simple.cost) === 526.5)
    ok("durante la vuelta el producto quedó en 9 piezas y $526.50 (el último costo)");
  else fail(`quedó en stock ${enMedio.simple.stock} costo ${enMedio.simple.cost}`);

  // Un producto nacido en la vuelta: no debería quedarse rondando si se descarta.
  const nacido = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1,'Pruebas',0,0,0) returning id`,
    [ETIQUETA + " NACIDO AQUI"])).rows[0].id;
  await capturar(nacido, null, 6, 15, 400, true);

  // Y uno nacido aquí que YA SE VENDIÓ: ese no se puede borrar, tiene historia.
  const vendido = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1,'Pruebas',0,0,0) returning id`,
    [ETIQUETA + " NACIDO Y VENDIDO"])).rows[0].id;
  await capturar(vendido, null, 2, 30, 900, true);
  const venta = (await db.query(
    `insert into sales (total, down_payment, status, payment_method) values (900,900,'paid','Efectivo') returning id`
  )).rows[0].id;
  await db.query(
    `insert into sale_items (sale_id, product_id, quantity, unit_price, delivery_status)
     values ($1,$2,1,900,'delivered')`, [venta, vendido]);

  // ── Descartar ────────────────────────────────────────────────────────────────────
  const r = (await db.query(`select * from descartar_compra($1)`, [vuelta])).rows[0];
  if (Number(r.renglones) === 5 && Number(r.piezas) === 20)
    ok("descartar deshizo los 5 renglones y devolvió las 20 piezas");
  else fail(`descartar reportó ${r.renglones} renglones y ${r.piezas} piezas`);

  const despues = await foto();

  if (Number(despues.simple.stock) === Number(antes.simple.stock))
    ok(`el producto volvió a sus ${antes.simple.stock} piezas de siempre`);
  else fail(`el stock quedó en ${despues.simple.stock}, antes era ${antes.simple.stock}`);

  // Aquí es donde se cae un deshacer ingenuo: dos renglones del mismo producto.
  if (Number(despues.simple.cost) === Number(antes.simple.cost))
    ok(`y a su costo original de $${antes.simple.cost}, aunque se capturó dos veces`);
  else fail(`el costo quedó en ${despues.simple.cost}, antes era ${antes.simple.cost}`);

  if (Number(despues.simple.price) === Number(antes.simple.price))
    ok(`y a su precio de venta original de $${antes.simple.price}`);
  else fail(`el precio quedó en ${despues.simple.price}, antes era ${antes.simple.price}`);

  if (Number(despues.variante.stock) === Number(antes.variante.stock)
      && Number(despues.variante.cost) === Number(antes.variante.cost))
    ok("la variante también volvió a su stock y su costo");
  else fail(`la variante quedó en stock ${despues.variante.stock} costo ${despues.variante.cost}`);

  const sigueNacido = (await db.query(`select count(*) c from products where id=$1`, [nacido])).rows[0].c;
  if (Number(sigueNacido) === 0) ok("el producto que nació en la vuelta se fue con ella");
  else fail("quedó rondando un producto que solo existía por esta vuelta");

  const sigueVendido = (await db.query(`select count(*) c from products where id=$1`, [vendido])).rows[0].c;
  if (Number(sigueVendido) === 1)
    ok("pero el que ya se había vendido NO se borra: borrar algo con historia sería peor");
  else fail("se borró un producto que ya tenía una venta encima");

  const quedaVuelta = (await db.query(`select count(*) c from compras where id=$1`, [vuelta])).rows[0].c;
  const quedanItems = (await db.query(`select count(*) c from compra_items where compra_id=$1`, [vuelta])).rows[0].c;
  if (Number(quedaVuelta) === 0 && Number(quedanItems) === 0) ok("y la vuelta entera desapareció");
  else fail("quedaron restos de la vuelta");

  // Después de descartar se puede volver a abrir: si no, una prueba dejaría el módulo
  // bloqueado para siempre, porque solo cabe una vuelta abierta a la vez.
  const otra = (await db.query(
    `insert into compras (nombre, tipo_cambio) values ($1, 19.5) returning id`, [ETIQUETA + " OTRA"])).rows[0].id;
  ok("y se puede abrir una nueva de inmediato");
  await db.query(`delete from compras where id=$1`, [otra]);

  // Limpieza de la venta de prueba
  await db.query(`delete from sale_items where sale_id=$1`, [venta]);
  await db.query(`delete from sales where id=$1`, [venta]);
  await db.query(`delete from products where id=$1`, [vendido]);
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  await limpiar();
  out.push("  --    datos de prueba eliminados");
  await db.end();
}

console.log("\nDescartar la vuelta\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
