import { chromium } from "playwright";
import { Client } from "pg";
import { tokenDePrueba } from "./tokenDePrueba.mjs";

// El expediente de una clienta, en el navegador.
//
// Lo que esta prueba cuida no es que se pinte bonito, sino la queja concreta que lo
// originó: "tienes que entrar a cada venta y luego te regresas y ya no estás dentro de
// ese cliente, tienes que volver a agregarlo". Eso solo se comprueba navegando de
// verdad: abrir una compra y regresar, y ver dónde caes.
//
// Y el abono global, que es dinero: que al darle "Pagó todo" la deuda quede en cero y
// las tres compras se liquiden sin entrar a ninguna.
//
// Uso: node --env-file=.env.local scripts/e2e-expediente-cliente.mjs

const BASE = process.env.BASE_URL || "http://localhost:3000";
const MARCA = "PRUEBA_EXPEDIENTE_E2E";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const browser = await chromium.launch();
let cliente = null, producto = null, entrega = null;
const ventas = [];

try {
  await db.connect();

  producto = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1,'Pruebas',2,100,300) returning id`,
    [MARCA]
  )).rows[0].id;

  cliente = (await db.query(
    `insert into clients (name, instagram, phone) values ($1,$2,'8711234567') returning id`,
    [MARCA, "@prueba_exp_e2e"]
  )).rows[0].id;

  // Tres deudas de $100 y una pagada, tal cual el caso que describió el dueño.
  for (const dias of [30, 20, 10]) {
    const v = (await db.query(
      `insert into sales (client_id,total,down_payment,discount,status,payment_method,created_at)
       values ($1,100,0,0,'credit','efectivo', now() - ($2 || ' days')::interval) returning id`,
      [cliente, String(dias)]
    )).rows[0].id;
    await db.query(
      `insert into sale_items (sale_id,product_id,quantity,unit_price,delivery_status)
       values ($1,$2,1,100,'delivered')`, [v, producto]);
    ventas.push(v);
  }
  const pagada = (await db.query(
    `insert into sales (client_id,total,down_payment,discount,status,payment_method,created_at)
     values ($1,500,500,0,'paid','efectivo', now() - interval '2 days') returning id`, [cliente]
  )).rows[0].id;
  await db.query(
    `insert into sale_items (sale_id,product_id,quantity,unit_price,delivery_status)
     values ($1,$2,1,500,'delivered')`, [pagada, producto]);
  ventas.push(pagada);
  // Una caja y una entrega agendada, para que el expediente se vea como se ve de verdad
  // y no en su versión más pelona. La entrega va a 400 días: nunca le estorba a la ruta.
  const libre = await db.query(`
    with ocupadas as (
      select (regexp_matches(coalesce(box_1,'')||','||coalesce(box_2,''), '\\d+', 'g'))[1]::int n from clients
      union select caja::int from sale_items where ubicacion='caja' and caja is not null)
    select n from generate_series(1,200) n
    where n not in (select n from ocupadas where n is not null) order by n desc limit 1`);
  const caja = libre.rows[0].n;
  await db.query(`update sale_items set delivery_status='pending' where sale_id=$1`, [ventas[0]]);
  await db.query(`update sales set ubicacion='caja', caja=$2 where id=$1`, [ventas[0], caja]);
  await db.query(`update clients set box_1=$2 where id=$1`, [cliente, String(caja)]);
  entrega = (await db.query(
    `insert into bookings ("fullName", instagram, phone, date, type, delivery_status, address)
     values ($1,'@prueba_exp_e2e','8711234567', current_date + 400, 'domicilio','pendiente','Calle de prueba 123') returning id`,
    [MARCA]
  )).rows[0].id;
  ok(`clienta con 3 deudas de $100, una pagada de $500, la caja ${caja} y una entrega agendada`);

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1100 } });
  await ctx.addInitScript((t) => {
    localStorage.setItem("panelToken", t);
    localStorage.setItem("panelAuth", "true");
    localStorage.setItem("panelRole", "admin");
    localStorage.setItem("staffName", "Prueba Admin");
  }, tokenDePrueba("admin", "Prueba Admin"));
  const page = await ctx.newPage();

  const texto = async () => (await page.locator("body").innerText()).replace(/\s+/g, " ");

  // ── 1. Se llega desde la lista, y el expediente tiene dirección propia ──
  await page.goto(`${BASE}/panel/clientes?search=${encodeURIComponent(MARCA)}`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.getByRole("button", { name: "Ver Expediente" }).first().waitFor({ state: "visible", timeout: 30000 });
  await page.getByRole("button", { name: "Ver Expediente" }).first().click();
  await page.waitForURL(`**/panel/clientes/${cliente}`, { timeout: 30000 });
  ok("picarle a la clienta abre su expediente con dirección propia, no una ventana");

  await page.getByText("Historial de compras").waitFor({ state: "visible", timeout: 30000 });
  let t = await texto();

  // ── 2. Los números de arriba ──
  if (/COMPRAS 4/i.test(t)) ok("dice cuántas compras tiene: 4");
  else fail("no dice cuántas compras tiene");
  // 100 + 100 + 100 + 500. Si algún día esta prueba cambia de montos, este número
  // cambia con ellos: un total que no cuadra con lo de arriba no prueba nada.
  if (/\$800\.00/.test(t)) ok("y cuánto ha comprado en total: $800");
  else fail("no dice el total de lo que ha comprado");
  if (/DEBE \$300\.00/i.test(t)) ok("y cuánto debe en total: $300, sin abrir ni una compra");
  else fail("no dice el total de la deuda");
  if (/en 3 compras/i.test(t)) ok("y en cuántas compras está repartida esa deuda");
  else fail("no dice en cuántas compras debe");

  if (new RegExp(`Caja ${caja}`, "i").test(t)) ok(`dice que tiene mercancía en la caja ${caja}, sin ir a otra pantalla`);
  else fail("no dice qué tiene guardado en la bodega");
  if (/Entregas agendadas/i.test(t)) ok("y avisa que trae una entrega agendada");
  else fail("no avisa de la entrega agendada");

  await page.screenshot({ path: "scripts/expediente-cliente.png", fullPage: true });

  // ── 3. Lo que debe, arriba ──
  const etiquetas = await page.locator("span").filter({ hasText: /^(Debe \$|Pagada$)/ }).allInnerTexts();
  const primeras = etiquetas.slice(0, 3).join(" ");
  if (!/pagada/i.test(primeras)) ok("las tres compras con adeudo salen antes que la pagada");
  else fail(`la pagada se coló entre las primeras: ${primeras}`);

  // ── 4. LA QUEJA: entrar a una venta y regresar ──
  await page.getByRole("button", { name: /Debe \$100/ }).first().click();
  await page.getByRole("link", { name: /Ver venta completa/ }).first().waitFor({ state: "visible", timeout: 15000 });
  await page.getByRole("link", { name: /Ver venta completa/ }).first().click();
  await page.waitForURL("**/panel/ventas/**", { timeout: 30000 });
  ok("desde el expediente se abre la venta completa");

  await page.getByText("Volver atrás").first().click();
  await page.waitForURL(`**/panel/clientes/${cliente}`, { timeout: 30000 });
  ok("y 'Volver atrás' REGRESA AL EXPEDIENTE, no a la lista: ya no hay que volver a buscarla");

  await page.goBack();
  await page.goForward();
  await page.waitForURL(`**/panel/clientes/${cliente}`, { timeout: 30000 });
  ok("el botón de atrás del navegador también la respeta");

  // ── 5. Abonar a toda la deuda de un jalón ──
  await page.getByText("Historial de compras").waitFor({ state: "visible", timeout: 30000 });
  await page.getByRole("button", { name: /Abonar a su deuda/ }).click();
  await page.getByText("Abonar a su deuda", { exact: true }).waitFor({ state: "visible", timeout: 15000 });
  await page.getByRole("button", { name: /Pagó todo/ }).click();
  await page.waitForTimeout(400);
  t = await texto();
  if (/Vas a abonar \$300\.00/.test(t)) ok("'Pagó todo' reparte los $300 entre las tres compras");
  else fail("al darle 'Pagó todo' no quedaron repartidos los $300");

  await page.getByRole("button", { name: /Registrar abono/ }).click();
  await page.waitForTimeout(3000);
  t = await texto();
  if (/se liquidaron 3 compras/i.test(t)) ok("se registran los 3 abonos y se liquidan las 3 compras de un solo guardado");
  else fail("no avisó que se liquidaron las 3 compras");

  const estados = await db.query(`select status from sales where id = any($1)`, [ventas.slice(0, 3)]);
  if (estados.rows.every((r) => r.status === "paid")) ok("y en la base las tres quedaron pagadas");
  else fail("alguna compra quedó en crédito después de abonarle todo");

  await page.waitForTimeout(1200);
  t = await texto();
  if (!/Abonar a su deuda/.test(t)) ok("el botón de abonar desaparece: ya no debe nada");
  else fail("sigue ofreciendo abonar con la deuda en cero");

  await page.screenshot({ path: "scripts/expediente-cobrado.png", fullPage: true });
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  await browser.close();
  if (ventas.length > 0) {
    await db.query(`delete from payments where sale_id = any($1)`, [ventas]);
    await db.query(`delete from sale_items where sale_id = any($1)`, [ventas]);
    await db.query(`delete from sales where id = any($1)`, [ventas]);
  }
  if (entrega) await db.query(`delete from bookings where id=$1`, [entrega]);
  if (producto) await db.query(`delete from products where id=$1`, [producto]);
  if (cliente) {
    await db.query(`delete from bitacora where client_id=$1`, [cliente]).catch(() => {});
    await db.query(`delete from clients where id=$1`, [cliente]);
  }
  out.push("  --    datos de prueba eliminados");
  await db.end();
}

console.log("\nEl expediente de una clienta (navegador)\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
