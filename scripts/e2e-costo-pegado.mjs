import { chromium } from "playwright";
import { Client } from "pg";
import { tokenDePrueba } from "./tokenDePrueba.mjs";

// El 3 de diciembre el dueño copiaba el costo de su calculadora y lo PEGABA en la
// variante. Llega con signo de pesos —"$615.61"—, `Number()` contesta NaN y el código
// hacía `Number(x) || 0`: guardaba CERO y la pantalla decía "Producto actualizado".
//
// Se vio con el vigía puesto: su guardado de las 16:23 tocó las 8 variantes de las
// muñequeras Coach y reescribió el mismo cero en todas. Ocho piezas contadas como
// ganancia completa, y el inventario inflado.
//
// Esta prueba PEGA de verdad, con el portapapeles, igual que él.
// El producto de prueba se crea y se borra aquí mismo, con stock 2 como manda la casa.

const BASE = process.env.BASE_URL || "http://localhost:3000";
const NOMBRE = "ZZPRUEBA COSTO PEGADO";
const PEGADO = "$615.61";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
let prodId = null;
let navegador = null;

try {
  const { rows } = await db.query(
    "insert into products (name, category, stock, cost, price) values ($1,'PRUEBAS',2,0,0) returning id", [NOMBRE]);
  prodId = rows[0].id;
  await db.query(
    `insert into product_variants (product_id, option_type, name, stock, cost, price)
     values ($1,'Color','PRUEBA PEGAR',2,0,1290)`, [prodId]);

  navegador = await chromium.launch();
  const ctx = await navegador.newContext({
    viewport: { width: 1280, height: 1000 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await ctx.addInitScript((t) => {
    localStorage.setItem("panelToken", t);
    localStorage.setItem("panelAuth", "true");
    localStorage.setItem("panelRole", "admin");
    localStorage.setItem("staffName", "Prueba Admin");
  }, tokenDePrueba());
  const p = await ctx.newPage();
  const rotas = [];
  p.on("pageerror", (e) => rotas.push(e.message));

  await p.goto(BASE + "/panel/inventario", { waitUntil: "domcontentloaded", timeout: 90000 });
  await p.waitForTimeout(9000);
  await p.getByPlaceholder(/Buscar producto/i).fill(NOMBRE);
  await p.waitForTimeout(1500);
  for (const bt of await p.locator("button").all()) {
    const txt = (await bt.innerText().catch(() => "")) || "";
    if (txt.includes("✏")) { await bt.click(); break; }
  }
  await p.waitForTimeout(2500);

  // Buscar la tarjeta de la variante de prueba.
  const tarjetas = p.locator("div.bg-slate-50.rounded-xl.border");
  let idx = -1;
  for (let i = 0; i < (await tarjetas.count()); i++) {
    const n = await tarjetas.nth(i).locator("input[type=text]").first().inputValue().catch(() => "");
    if (n.trim() === "PRUEBA PEGAR") { idx = i; break; }
  }
  if (idx < 0) throw new Error("no apareció la variante de prueba en el modal");

  // PEGAR, no teclear: con el portapapeles, como lo hace él.
  await p.evaluate((t) => navigator.clipboard.writeText(t), PEGADO);
  const campo = tarjetas.nth(idx).locator("input[inputmode=decimal]").nth(1);
  await campo.scrollIntoViewIfNeeded();
  await campo.click();
  await p.keyboard.press("Control+A");
  await p.keyboard.press("Control+V");
  await p.waitForTimeout(600);

  const enPantalla = await campo.inputValue();
  if (enPantalla === "615.61") ok(`se pegó "${PEGADO}" y el campo lo deja en "${enPantalla}": el signo de pesos se limpia solo`);
  else fail(`tras pegar "${PEGADO}" el campo dice ${JSON.stringify(enPantalla)}`);

  // El margen tiene que aparecer: con NaN adentro no se dibujaba.
  const textoTarjeta = await tarjetas.nth(idx).innerText();
  if (/Margen|Pérdida/i.test(textoTarjeta)) ok("la tarjeta ya enseña el margen, que con la cifra ilegible no salía");
  else fail("no apareció el margen de la variante");

  await p.locator("button[type=submit]").first().click();
  await p.waitForTimeout(9000);

  const { rows: fin } = await db.query(
    "select name, cost, price, stock from product_variants where product_id=$1", [prodId]);
  const v = fin[0];
  out.push(`  --    quedó en la base: costo=${v.cost} precio=${v.price} stock=${v.stock}`);
  if (Number(v.cost) === 615.61) ok("EL COSTO PEGADO SE GUARDÓ: 615.61, no cero");
  else fail("el costo quedó en " + v.cost + " en vez de 615.61");
  if (Number(v.price) === 1290) ok("y el precio no se movió");
  else fail("el precio cambió a " + v.price);

  if (rotas.length) fail("se rompió algo en la pantalla: " + rotas.join(" | "));
  else ok("ningún error de JavaScript tumbó la pantalla");
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (navegador) await navegador.close();
  if (prodId) {
    await db.query("delete from product_variants where product_id=$1", [prodId]);
    await db.query("delete from products where id=$1", [prodId]);
    out.push("  --    producto de prueba borrado");
  }
  await db.end();
}

console.log("\nUn costo pegado con signo de pesos\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
