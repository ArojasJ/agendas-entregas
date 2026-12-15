import { chromium } from "playwright";
import { Client } from "pg";
import { tokenDePrueba } from "./tokenDePrueba.mjs";

// Guardar UN producto en otro lado: el espejo grande que no cabe en la caja donde sí
// caben las tres blusas. Antes había que elegir un solo lugar para toda la venta, así
// que o se mandaba todo al estante o se anotaba una caja donde el espejo no está.
//
// Esto se prueba en el navegador porque lo que puede quedar mal no es el guardado
// —eso lo cubre prueba-guardar-aparte.mjs— sino lo que se LEE: un encabezado que
// siga diciendo "Caja 54" con el espejo en el estante manda a alguien en balde, y se
// ve igual de bien que uno correcto.
//
// Uso: node --env-file=.env.local scripts/e2e-lugar-por-producto.mjs

const BASE = process.env.BASE_URL || "http://localhost:3000";
const ETIQUETA = "PRUEBA_LUGAR_PROD";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const browser = await chromium.launch();
let clienteId, blusaId, espejoId, ventaId, caja;

try {
  await db.connect();

  const libre = await db.query(`
    with ocupadas as (
      select (regexp_matches(coalesce(box_1,'')||','||coalesce(box_2,''), '\\d+', 'g'))[1]::int n from clients
      union select caja::int from sale_items where ubicacion='caja' and caja is not null
      union select caja::int from sales where ubicacion='caja' and caja is not null)
    select n from generate_series(1,200) n
    where n not in (select n from ocupadas where n is not null) order by n desc limit 1`);
  caja = libre.rows[0].n;

  blusaId  = (await db.query(`insert into products (name,category,price,stock,cost) values ($1,'PRUEBA',300,2,100) returning id`, [ETIQUETA + " BLUSA"])).rows[0].id;
  espejoId = (await db.query(`insert into products (name,category,price,stock,cost) values ($1,'PRUEBA',900,2,100) returning id`, [ETIQUETA + " ESPEJO"])).rows[0].id;

  clienteId = (await db.query(
    `insert into clients (name,instagram,phone) values ($1,$2,'8711234567') returning id`,
    [ETIQUETA, "@prueba_lugar_prod"])).rows[0].id;

  ventaId = (await db.query(
    `insert into sales (client_id,total,down_payment,discount,status,payment_method,created_at)
     values ($1,1200,1200,0,'paid','efectivo',now()) returning id`, [clienteId])).rows[0].id;
  for (const pid of [blusaId, espejoId]) {
    await db.query(`insert into sale_items (sale_id,product_id,quantity,unit_price,delivery_status)
                    values ($1,$2,1,300,'pending')`, [ventaId, pid]);
  }
  // La venta entera a una caja: el disparador se lo baja a los dos productos.
  await db.query(`update sales set ubicacion='caja', caja=$2 where id=$1`, [ventaId, caja]);
  await db.query(`update clients set box_1=$2 where id=$1`, [clienteId, String(caja)]);
  ok(`venta con blusa y espejo, los dos en la caja ${caja}`);

  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1100 } });
  await ctx.addInitScript((t) => {
    localStorage.setItem("panelToken", t);
    localStorage.setItem("panelAuth", "true");
    localStorage.setItem("panelRole", "admin");
    localStorage.setItem("staffName", "Prueba Admin");
  }, tokenDePrueba("admin", "Prueba Admin"));
  const page = await ctx.newPage();

  const abrir = async () => {
    await page.goto(`${BASE}/panel/ventas/${ventaId}`, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.getByText("Detalle de Venta").first().waitFor({ state: "visible", timeout: 30000 });
    await page.waitForTimeout(800);
    return (await page.locator("body").innerText()).replace(/\s+/g, " ");
  };

  let t = await abrir();
  // innerText devuelve el texto YA transformado por CSS: estas etiquetas van en
  // uppercase, así que se busca sin distinguir mayúsculas.
  if ((t.match(new RegExp(`Caja ${caja}`, "gi")) || []).length >= 2)
    ok("cada producto enseña su propio lugar, no solo el encabezado");
  else fail("los renglones de producto no traen su lugar");

  const botones = page.getByRole("button", { name: "guardar aparte" });
  if (await botones.count() === 2) ok("los dos productos ofrecen guardarse aparte");
  else fail(`se esperaban 2 botones de 'guardar aparte' y hay ${await botones.count()}`);

  // ── Mandar el espejo al estante ──
  const renglonEspejo = page.locator("div").filter({ hasText: new RegExp(`^${ETIQUETA} ESPEJO`) }).last();
  await renglonEspejo.scrollIntoViewIfNeeded().catch(() => {});
  // El del espejo es el segundo renglón de la lista
  await botones.nth(1).click();
  await page.getByText("¿Dónde se guarda este?").waitFor({ state: "visible", timeout: 15000 });
  const modal = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  if (modal.includes(ETIQUETA + " ESPEJO")) ok("el modal dice de qué producto se trata");
  else fail("el modal no nombra el producto: no se sabe cuál se está moviendo");
  if (/Solo se mueve este producto/i.test(modal)) ok("y avisa que lo demás de la compra se queda donde está");
  else fail("no avisa que solo se mueve ese producto");

  await page.getByText("Poner en estante").first().click();
  await page.getByRole("button", { name: /Guardar aquí/i }).click();
  await page.waitForTimeout(2500);

  t = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  if (/repartida en 2 lugares/i.test(t)) ok("el encabezado avisa que la compra quedó repartida en 2 lugares");
  else fail("el encabezado no dice que la compra está repartida: enseñaría un solo lugar y mandaría a buscar mal");
  if (new RegExp(`Caja ${caja}`, "i").test(t) && /Estante/i.test(t))
    ok("y enseña los DOS lugares, caja y estante");
  else fail("falta uno de los dos lugares en el encabezado");
  if (/guardado aparte/i.test(t)) ok("el espejo queda marcado como guardado aparte");
  else fail("no se distingue el producto movido a mano de los demás");

  await page.screenshot({ path: "scripts/lugar-por-producto.png", fullPage: true });

  // ── Y en la base quedó como se ve en pantalla ──
  const filas = await db.query(
    `select p.name, i.ubicacion, i.caja, i.lugar_propio
       from sale_items i join products p on p.id=i.product_id
      where i.sale_id=$1 order by p.name`, [ventaId]);
  const blusa = filas.rows.find((r) => r.name.includes("BLUSA"));
  const espejo = filas.rows.find((r) => r.name.includes("ESPEJO"));
  if (espejo.ubicacion === "estante" && espejo.lugar_propio) ok("en la base el espejo está en estante con lugar propio");
  else fail(`la base no coincide con la pantalla: espejo en ${espejo.ubicacion}/${espejo.caja}`);
  if (blusa.ubicacion === "caja" && Number(blusa.caja) === caja && !blusa.lugar_propio)
    ok("y la blusa sigue en su caja, sin marca");
  else fail(`la blusa se movió sola: ${blusa.ubicacion}/${blusa.caja}`);

  // ── Volver a juntarlo ──
  // exact: sin él, "cambiar" también casa con "Cambiar todo" del encabezado y se abre
  // el modal de la compra entera, que es otro. Un selector de más abre otra pantalla y
  // la prueba falla donde no es.
  await page.getByRole("button", { name: "cambiar", exact: true }).first().click();
  await page.getByText("¿Dónde se guarda este?").waitFor({ state: "visible", timeout: 15000 });
  await page.getByRole("button", { name: /Volver a guardarlo con la compra/i }).click();
  await page.waitForTimeout(2500);
  const vuelta = await db.query(`select ubicacion, caja, lugar_propio from sale_items where sale_id=$1 and product_id=$2`, [ventaId, espejoId]);
  if (vuelta.rows[0].ubicacion === "caja" && !vuelta.rows[0].lugar_propio)
    ok("volver a juntarlo lo regresa a la caja de la compra y le quita la marca");
  else fail(`no volvió con su compra: ${vuelta.rows[0].ubicacion}/${vuelta.rows[0].caja}`);
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  await browser.close();
  if (ventaId) {
    await db.query(`delete from sale_items where sale_id=$1`, [ventaId]);
    await db.query(`delete from sales where id=$1`, [ventaId]);
  }
  for (const p of [blusaId, espejoId]) if (p) await db.query(`delete from products where id=$1`, [p]);
  if (clienteId) {
    await db.query(`delete from bitacora where client_id=$1`, [clienteId]).catch(() => {});
    await db.query(`delete from clients where id=$1`, [clienteId]);
  }
  out.push("  --    datos de prueba eliminados");
  await db.end();
}

console.log("\nGuardar un producto en otro lado (navegador)\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
