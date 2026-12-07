import { Client } from "pg";

// Quien paga en línea nunca habló con nadie: nadie le dijo por teléfono cómo le va a
// llegar su producto. Si el recibo no le dice que falta agendar, se queda esperando un
// paquete que no va a salir, porque del otro lado no hay a dónde mandarlo.
//
// El botón del recibo la manda a `/agendar?compra=<venta>`, y esa pantalla le llena
// nombre, teléfono e Instagram con lo que ella misma tecleó al comprar. Volver a pedirle
// los mismos tres datos es justo donde la gente abandona.
//
// Esta prueba cubre lo que puede fallar sin que nadie se entere: que la API pública deje
// de mandar alguno de los tres —y entonces el formulario se abre vacío, en silencio—, y
// que la entrega se agende SIN DECIR QUÉ LLEVA, que era lo que pasaba antes: la clienta
// no tiene sesión, así que no hay productos de dónde escoger, y quien prepara el paquete
// se quedaba con un día y una dirección pero sin saber qué meterle.
//
// Uso: node scripts/prueba-agendar-desde-el-recibo.mjs      (con el servidor arriba)

const BASE = process.env.BASE_URL || "http://localhost:3000";
const ETIQUETA = "PRUEBA AGENDAR RECIBO";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

let cl = null, pr = null, venta = null;

try {
  cl = (await db.query(
    `insert into clients (name, instagram, phone) values ($1, 'prueba_agendar_recibo', '8711234567') returning id`,
    [ETIQUETA]
  )).rows[0].id;
  // Stock 2: la base de las pruebas es la de verdad.
  pr = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1, 'Pruebas', 2, 20, 50) returning id`,
    [ETIQUETA]
  )).rows[0].id;

  // Una venta como la deja un pedido web pagado en línea.
  venta = (await db.query(
    `insert into sales (client_id, total, down_payment, status, payment_method, expires_at)
     values ($1, 50, 50, 'paid', 'Pedido Web', now() + interval '30 minutes') returning id`,
    [cl]
  )).rows[0].id;
  await db.query(
    `insert into sale_items (sale_id, product_id, quantity, unit_price, delivery_status)
     values ($1, $2, 1, 50, 'pending')`, [venta, pr]);

  const r = await fetch(`${BASE}/api/public/sale/${venta}`);
  if (!r.ok) throw new Error(`la API del recibo contestó ${r.status}`);
  const { sale } = await r.json();

  // 1. Los tres datos que el formulario va a llenar solo.
  const c = sale.clients || {};
  if (c.name === ETIQUETA) ok("el recibo trae el nombre de la clienta");
  else fail(`el nombre llegó como ${JSON.stringify(c.name)}`);

  if (c.instagram) ok("y su Instagram");
  else fail("el recibo no trae el Instagram: el formulario se abre vacío");

  // Este es el que faltaba y por el que se tocó la API pública.
  if (c.phone) ok("y su teléfono, que es el que no venía y había que volver a teclear");
  else fail("el recibo no trae el teléfono: se le pide otra vez el dato que ya dio");

  // 2. Qué lleva la entrega. Es lo que `textoDeProductos()` arma en /agendar cuando la
  //    clienta no tiene sesión y llegó desde su recibo.
  const texto = (sale.sale_items || [])
    .map((i) => `${i.quantity}x ${i.products?.name || "producto"}`)
    .join(", ");
  if (texto === `1x ${ETIQUETA}`) ok(`la entrega se agenda diciendo qué lleva: "${texto}"`);
  else fail(`el texto de productos salió como "${texto}"`);

  // 3. El recibo tiene que saber que FALTA entregar, o el botón de agendar no sale.
  const falta = (sale.sale_items || []).some((i) => i.delivery_status !== "delivered");
  if (falta) ok("y el recibo sabe que todavía falta entregarlo, así que enseña el botón");
  else fail("el recibo cree que ya se entregó: no le va a ofrecer agendar");

  // 4. Y una compra ya entregada NO debe seguir ofreciendo agendar lo que ya recibió.
  await db.query(`update sale_items set delivery_status = 'delivered' where sale_id = $1`, [venta]);
  const r2 = await fetch(`${BASE}/api/public/sale/${venta}`);
  const { sale: entregada } = await r2.json();
  const faltaDespues = (entregada.sale_items || []).some((i) => i.delivery_status !== "delivered");
  if (!faltaDespues) ok("una compra ya entregada deja de ofrecer agendar");
  else fail("una compra entregada sigue ofreciendo agendar");
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (venta) {
    await db.query(`delete from bitacora_tareas where sale_id=$1`, [venta]);
    await db.query(`delete from sale_items where sale_id=$1`, [venta]);
    await db.query(`delete from sales where id=$1`, [venta]);
  }
  if (pr) await db.query(`delete from products where id=$1`, [pr]);
  if (cl) await db.query(`delete from clients where id=$1`, [cl]);
  out.push("  --    datos de prueba eliminados");
  await db.end();
}

console.log("\nAgendar la entrega desde el recibo\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
