import { chromium } from "playwright";
import { Client } from "pg";
import { tokenDePrueba } from "./tokenDePrueba.mjs";

// La pantalla de Registro de compras, de abrir la vuelta a cerrarla.
//
// Lo que cuida, que es lo que de verdad se rompe:
//
//   1. que la cuenta del dólar se VEA antes de guardar —el dueño pegaba costos de su
//      calculadora y la pantalla contestaba "guardado" sobre un cero—,
//   2. que capturar SUME al stock en vez de reemplazarlo,
//   3. que el producto con variante le cargue el costo a la variante, y
//   4. que el coteje contra los tickets dé el número correcto.
//
// OJO: abre una vuelta de verdad en la base, y la base solo deja UNA abierta a la vez.
// Si esta prueba se cae a la mitad, la limpieza del final la borra igual; si aun así
// quedara una, se llama como ETIQUETA y se ve en la pantalla.
//
// Uso: node --env-file=.env.local scripts/e2e-registro-de-compras.mjs   (con el servidor arriba)

const BASE = process.env.BASE_URL || "http://127.0.0.1:3000";
const ETIQUETA = "PRUEBA VUELTA E2E";
const PRODUCTO = "PRUEBA VUELTA PRODUCTO";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const limpiarBase = async () => {
  await db.query(
    `delete from compras where nombre = $1 or nombre like 'Diciembre %' and abierta_por = 'Prueba Admin'`,
    [ETIQUETA]
  );
  await db.query(`delete from product_variants where product_id in (select id from products where name like $1)`, [PRODUCTO + "%"]);
  await db.query(`delete from products where name like $1`, [PRODUCTO + "%"]);
};

// Si quedó basura de una corrida anterior, estorba: solo puede haber una vuelta abierta.
await limpiarBase();

let browser = null;
let simple = null, conVar = null;

try {
  // Stock 2: la base de las pruebas es la de verdad.
  simple = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1,'Pruebas',2,100,300) returning id`,
    [PRODUCTO + " SIMPLE"])).rows[0].id;
  conVar = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1,'Pruebas',0,0,0) returning id`,
    [PRODUCTO + " CON VARIANTE"])).rows[0].id;
  await db.query(
    `insert into product_variants (product_id, option_type, name, stock, cost, price)
     values ($1,'Color','NEGRA',2,55,200)`, [conVar]);

  browser = await chromium.launch();
  const ctx = await browser.newContext();
  await ctx.addInitScript((t) => {
    localStorage.setItem("panelToken", t);
    localStorage.setItem("panelAuth", "true");
    localStorage.setItem("panelRole", "admin");
    localStorage.setItem("staffName", "Prueba Admin");
  }, tokenDePrueba());

  const page = await ctx.newPage();
  const errores = [];
  page.on("pageerror", (e) => errores.push(e.message));

  await page.goto(`${BASE}/panel/registro-compras`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /Iniciar registro/ }).waitFor({ timeout: 30000 });
  ok("la pantalla abre y ofrece iniciar el registro");

  // ── Abrir la vuelta ──────────────────────────────────────────────────────────────
  await page.getByPlaceholder("Diciembre 2026").fill(ETIQUETA);
  await page.getByPlaceholder("19.50").fill("19.50");

  // Antes de abrirla ya debe enseñar a qué equivale, para que se vea si el dólar quedó mal.
  const anticipo = await page.locator("body").innerText();
  if (anticipo.includes("421.20")) ok("antes de abrir ya dice que $20 USD quedan en $421.20");
  else fail("no enseñó el ejemplo del tipo de cambio antes de abrir");

  await page.getByRole("button", { name: /Iniciar registro/ }).click();
  await page.getByText("Vuelta abierta").waitFor({ timeout: 20000 });
  ok("la vuelta quedó abierta");

  // ── Capturar un producto que ya existía ──────────────────────────────────────────
  await page.getByPlaceholder(/Escanea el código/).fill(PRODUCTO + " SIMPLE");
  await page.getByText(PRODUCTO + " SIMPLE", { exact: false }).first().click({ timeout: 20000 });
  await page.getByPlaceholder("20.00", { exact: true }).waitFor({ timeout: 10000 });
  ok("al escoger el producto saltan los campos del renglón");

  const conCosto = await page.locator("body").innerText();
  if (/costaba \$100\.00/.test(conCosto)) ok("y le recuerda cuánto costaba antes");
  else fail("no enseñó el costo anterior del producto");

  await page.getByPlaceholder("20.00", { exact: true }).fill("20");
  // El precio se prellena con el que ya tenía: normalmente se deja igual.
  const precio = await page.getByPlaceholder("0.00", { exact: true }).inputValue();
  if (precio === "300") ok("el precio de venta viene prellenado con el que ya tenía ($300)");
  else fail(`el precio salió prellenado como "${precio}", se esperaba 300`);

  await page.getByPlaceholder("1", { exact: true }).fill("3");
  const cuenta = await page.locator("body").innerText();
  if (cuenta.includes("× 1.08") && cuenta.includes("421.20"))
    ok("la cuenta se ve ANTES de guardar: $20 × 1.08 × 19.5 = $421.20");
  else fail("no se vio la cuenta del dólar antes de guardar");
  if (cuenta.includes("1,263.60")) ok("y el total del renglón: 3 piezas = $1,263.60");
  else fail("no enseñó el total del renglón");

  await page.getByRole("button", { name: /Guardar y seguir/ }).click();
  await page.getByText("Capturado en esta vuelta").waitFor({ timeout: 20000 });
  ok("se guardó y la pantalla quedó lista para el siguiente");

  const stock = Number((await db.query(`select stock, cost from products where id=$1`, [simple])).rows[0].stock);
  if (stock === 5) ok("el stock pasó de 2 a 5: SUMÓ las 3 piezas, no las reemplazó");
  else fail(`el stock quedó en ${stock}, se esperaba 5`);
  const costo = Number((await db.query(`select cost from products where id=$1`, [simple])).rows[0].cost);
  if (costo === 421.2) ok("y el costo del producto quedó en $421.20");
  else fail(`el costo quedó en ${costo}`);

  // ── Un producto con variante ─────────────────────────────────────────────────────
  await page.getByPlaceholder(/Escanea el código/).fill(PRODUCTO + " CON VARIANTE");
  await page.getByText(PRODUCTO + " CON VARIANTE", { exact: false }).first().click({ timeout: 20000 });
  await page.getByRole("button", { name: /NEGRA/ }).click({ timeout: 10000 });
  await page.getByPlaceholder("20.00", { exact: true }).fill("10");
  await page.getByPlaceholder("1", { exact: true }).fill("4");
  await page.getByRole("button", { name: /Guardar y seguir/ }).click();
  await page.waitForTimeout(2500);

  const v = (await db.query(
    `select stock, cost from product_variants where product_id=$1`, [conVar])).rows[0];
  if (Number(v.stock) === 6 && Number(v.cost) === 210.6)
    ok("con variante, las piezas y el costo le tocaron a la variante (6 piezas, $210.60)");
  else fail(`la variante quedó en stock ${v.stock} costo ${v.cost}`);

  const padre = Number((await db.query(`select stock from products where id=$1`, [conVar])).rows[0].stock);
  if (padre === 0) ok("y el producto padre no se movió");
  else fail(`el padre se movió a ${padre}`);

  // ── Los totales de arriba ────────────────────────────────────────────────────────
  const totales = await page.locator("body").innerText();
  // 3 × 421.20 + 4 × 210.60 = 1,263.60 + 842.40 = 2,106.00  y  3 × 21.60 + 4 × 10.80 = 108.00
  if (totales.includes("2,106.00")) ok("los totales de la vuelta suman $2,106.00");
  else fail("el total en pesos no salió en $2,106.00");
  if (totales.includes("108.00")) ok("y $108.00 USD, que es lo que se compara con los tickets");
  else fail("el total en dólares no salió en $108.00");

  // ── Cuadrar contra los tickets ───────────────────────────────────────────────────
  await page.getByRole("button", { name: /Terminar registro/ }).click();
  await page.getByPlaceholder(/Tienda/).waitFor({ timeout: 10000 });
  await page.getByPlaceholder(/Tienda/).fill("Ross");
  await page.getByPlaceholder("USD").fill("120");
  await page.getByPlaceholder("USD").press("Enter");
  await page.waitForTimeout(2000);

  const coteje = await page.locator("body").innerText();
  // 120 de tickets contra 108 registrados: faltan 12.
  if (coteje.includes("Falta por explicar")) ok("el coteje detecta que falta mercancía por explicar");
  else fail("no avisó de la diferencia");
  if (coteje.includes("12.00")) ok("y dice cuánto: $12.00 USD");
  else fail("no enseñó la diferencia de $12.00");

  await page.getByRole("button", { name: /^Faltante o robo$/ }).click();
  await page.getByRole("button", { name: /Cerrar la vuelta/ }).click();
  await page.getByRole("button", { name: /Iniciar registro/ }).waitFor({ timeout: 20000 });
  ok("la vuelta se cerró y la pantalla ya ofrece empezar otra");

  const cerrada = (await db.query(
    `select estado, motivo from compras where nombre=$1`, [ETIQUETA])).rows[0];
  if (cerrada?.estado === "cerrada" && cerrada?.motivo === "Faltante o robo")
    ok("quedó guardada como cerrada y con el motivo de la diferencia");
  else fail("la vuelta no quedó bien cerrada: " + JSON.stringify(cerrada));

  const historial = await page.locator("body").innerText();
  if (historial.includes(ETIQUETA)) ok("y sale en el historial de vueltas anteriores");
  else fail("la vuelta cerrada no apareció en el historial");

  if (errores.length === 0) ok("ni un error de JavaScript en toda la captura");
  else fail("la pantalla tronó: " + errores.join(" | "));
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (browser) await browser.close();
  await limpiarBase();
  const quedan = (await db.query(`select count(*) c from compras where estado='abierta'`)).rows[0].c;
  out.push(`  --    datos de prueba eliminados (vueltas abiertas que quedan: ${quedan})`);
  await db.end();
}

console.log("\nRegistro de compras, de punta a punta\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
