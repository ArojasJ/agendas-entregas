import { chromium } from "playwright";
import { Client } from "pg";
import { tokenDePrueba } from "./tokenDePrueba.mjs";

// Capturar la vuelta desde dos computadoras.
//
// En el negocio capturan tres personas al mismo tiempo, cada quien un producto distinto.
// Dos cosas tienen que pasar solas, y las dos se ven igual de bien cuando están rotas:
//
//   1. QUIEN LLEGA DESPUÉS NO INICIA NADA. Si uno ya abrió la vuelta, a los demás les
//      toca caer directo en la captura. Y a quien ya tenía la pantalla abierta antes, el
//      botón de "Iniciar registro" se le tiene que convertir solo, sin recargar: si lo
//      aprieta creyendo que falta, la base rechaza la segunda vuelta y hay que meterlo
//      a la que ya existe.
//
//   2. EL TOTAL DE ARRIBA CUENTA A TODOS. Antes cada pantalla solo se enteraba de lo que
//      capturaba ella, así que el número de Gaby ignoraba lo de Dennis. Ese total es lo
//      único que se compara contra los tickets: si cada quien ve el suyo, no sirve.
//
// Uso: node --env-file=.env.local scripts/prueba-captura-en-varias-compus.mjs

const BASE = process.env.BASE_URL || "http://127.0.0.1:3000";
const ETIQUETA = "PRUEBA DOS COMPUS";
const P = "PRUEBA DOS COMPUS PRODUCTO";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const limpiarBase = async () => {
  await db.query(`delete from compras where nombre = $1`, [ETIQUETA]);
  await db.query(`delete from products where name like $1`, [P + "%"]);
};
await limpiarBase();

// La pantalla se refresca sola cada 10 segundos.
const esperarRefresco = (page) => page.waitForTimeout(13000);

let browser = null;

try {
  // Stock 2: la base de las pruebas es la de verdad.
  await db.query(`insert into products (name, category, stock, cost, price) values ($1,'Pruebas',2,100,300)`, [P + " A"]);
  await db.query(`insert into products (name, category, stock, cost, price) values ($1,'Pruebas',2,100,300)`, [P + " B"]);

  browser = await chromium.launch();
  const sesion = async (nombre) => {
    const ctx = await browser.newContext();
    await ctx.addInitScript(({ t, n }) => {
      localStorage.setItem("panelToken", t);
      localStorage.setItem("panelAuth", "true");
      localStorage.setItem("panelRole", "admin");
      localStorage.setItem("staffName", n);
    }, { t: tokenDePrueba("admin", nombre), n: nombre });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/panel/registro-compras`, { waitUntil: "domcontentloaded" });
    return page;
  };

  // Gaby abre la pantalla ANTES de que exista la vuelta: le sale el botón.
  const gaby = await sesion("Gaby");
  await gaby.getByRole("button", { name: /Iniciar registro/ }).waitFor({ timeout: 30000 });
  ok("Gaby abre la pantalla sin vuelta: le sale «Iniciar registro»");

  // Antonio, en otra computadora, inicia la vuelta.
  const antonio = await sesion("Antonio");
  await antonio.getByPlaceholder("Diciembre 2026").fill(ETIQUETA);
  await antonio.getByPlaceholder("19.50").fill("20");
  await antonio.getByRole("button", { name: /Iniciar registro/ }).click();
  await antonio.getByText("Vuelta abierta").waitFor({ timeout: 20000 });
  ok("Antonio inicia la vuelta en su computadora");

  // 1. A Gaby se le tiene que convertir sola, sin tocar nada.
  await esperarRefresco(gaby);
  const leSale = await gaby.getByText("Vuelta abierta").isVisible().catch(() => false);
  if (leSale) ok("a Gaby el botón se le convirtió SOLO en la captura, sin recargar");
  else fail("Gaby sigue viendo «Iniciar registro»: tendría que recargar para enterarse");

  const sigueElBoton = await gaby.getByRole("button", { name: /Iniciar registro/ })
    .isVisible().catch(() => false);
  if (!sigueElBoton) ok("y ya no le ofrece iniciar otra");
  else fail("a Gaby todavía le aparece el botón de iniciar");

  // 2. Antonio captura; el total de Gaby tiene que contarlo.
  await antonio.getByPlaceholder(/Escanea el código/).fill(P + " A");
  await antonio.getByText(P + " A", { exact: false }).first().click({ timeout: 20000 });
  await antonio.getByPlaceholder("20.00", { exact: true }).fill("10");
  await antonio.getByPlaceholder("1", { exact: true }).fill("5");
  await antonio.getByRole("button", { name: /Guardar y seguir/ }).click();
  await antonio.getByText("Capturado en esta vuelta").waitFor({ timeout: 20000 });
  // 5 piezas × $10 × 1.08 × 20 = $1,080.00
  ok("Antonio captura 5 piezas de $10 USD ($1,080.00)");

  await esperarRefresco(gaby);
  const verGaby = await gaby.locator("body").innerText();
  if (verGaby.includes("1,080.00")) ok("y la pantalla de Gaby ya cuenta esas piezas, sin que ella hiciera nada");
  else fail("el total de Gaby no se enteró de lo que capturó Antonio");
  if (verGaby.includes("Antonio")) ok("y ve que fue Antonio quien lo capturó");
  else fail("no se ve quién capturó cada renglón");

  // 3. Ahora Gaby captura: el total de Antonio tiene que contar LOS DOS.
  await gaby.getByPlaceholder(/Escanea el código/).fill(P + " B");
  await gaby.getByText(P + " B", { exact: false }).first().click({ timeout: 20000 });
  await gaby.getByPlaceholder("20.00", { exact: true }).fill("10");
  await gaby.getByPlaceholder("1", { exact: true }).fill("5");
  await gaby.getByRole("button", { name: /Guardar y seguir/ }).click();
  await gaby.waitForTimeout(2500);

  await esperarRefresco(antonio);
  const verAntonio = await antonio.locator("body").innerText();
  // 1,080 + 1,080 = 2,160.00  ·  en dólares 5×10.80 + 5×10.80 = 108.00
  if (verAntonio.includes("2,160.00")) ok("el total de Antonio ya suma lo de los dos: $2,160.00");
  else fail("el total de Antonio no contó lo que capturó Gaby");
  if (verAntonio.includes("108.00")) ok("y $108.00 USD, que es el número que se cuadra con los tickets");
  else fail("el total en dólares no sumó lo de los dos");

  // 4. Y que de verdad no se haya abierto más de una vuelta.
  const cuantas = Number((await db.query(`select count(*) c from compras where estado='abierta'`)).rows[0].c);
  if (cuantas === 1) ok("hay UNA sola vuelta abierta, no una por computadora");
  else fail(`hay ${cuantas} vueltas abiertas`);

  const piezas = Number((await db.query(
    `select sum(cantidad) s from compra_items where compra_id = (select id from compras where nombre=$1)`,
    [ETIQUETA])).rows[0].s);
  if (piezas === 10) ok("las 10 piezas de las dos computadoras aterrizaron en la misma vuelta");
  else fail(`en la vuelta hay ${piezas} piezas, se esperaban 10`);
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (browser) await browser.close();
  await limpiarBase();
  const quedan = (await db.query(`select count(*) c from compras where estado='abierta'`)).rows[0].c;
  out.push(`  --    datos de prueba eliminados (vueltas abiertas que quedan: ${quedan})`);
  await db.end();
}

console.log("\nCapturar la vuelta desde dos computadoras\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
