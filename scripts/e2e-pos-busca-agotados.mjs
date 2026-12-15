// El Punto de venta, en el navegador, buscando algo agotado.
//
// El riesgo de haber dejado de bajar el catálogo entero es que algo deje de aparecer y
// nadie se entere: la cajera teclea, lee "Sin coincidencias" y da por hecho que el
// producto no existe. Esta prueba teclea de verdad y mira lo que sale.
//
// Uso: node --env-file=.env.local scripts/e2e-pos-busca-agotados.mjs [http://localhost:3000]

import { chromium } from "playwright";
import { signPanelToken } from "../lib/panelAuth.js";

const BASE = process.argv[2] || "http://localhost:3000";
let fallos = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const fail = (m) => { console.log(`  FALLA ${m}`); fallos++; };
const nota = (m) => console.log(`  --    ${m}`);

console.log("\nEl Punto de venta busca lo agotado");

const token = signPanelToken({ role: "admin", name: "prueba-pos" });

// Primero, con qué buscar: un producto con existencias y uno agotado, de la API misma.
const pedir = async (q) => {
  const res = await fetch(`${BASE}/api/products${q}`, { headers: { "x-panel-token": token } });
  if (!res.ok) throw new Error(`${res.status}`);
  return (await res.json()).products || [];
};

const vivo = (p) => {
  const vs = p.product_variants || [];
  return vs.length ? vs.some((v) => Number(v.stock) > 0) : Number(p.stock) > 0;
};

const navegador = await chromium.launch();
const pagina = await (await navegador.newContext()).newPage();
const pedidos = [];
pagina.on("request", (r) => {
  if (r.url().includes("/api/products")) pedidos.push(r.url());
});

try {
  const todos = await pedir("");
  const conStock = await pedir("?conStock=1");

  const unVivo = conStock.find((p) => p.name && p.name.trim().length > 6);
  const enStock = new Set(conStock.map((p) => p.id));
  const unAgotado = todos.find(
    (p) => !enStock.has(p.id) && !vivo(p) && p.name && p.name.trim().length > 6 && /^[\w\sÁÉÍÓÚÑáéíóúñ]+$/.test(p.name.trim())
  );

  if (!unVivo || !unAgotado) {
    nota("no se encontró un par de productos con qué probar");
  }

  await pagina.goto(BASE + "/login");
  await pagina.evaluate(([t]) => {
    localStorage.setItem("panelToken", t);
    localStorage.setItem("panelAuth", "true");
    localStorage.setItem("panelRole", "admin");
    localStorage.setItem("staffName", "prueba-pos");
  }, [token]);

  await pagina.goto(BASE + "/panel/pos");
  await pagina.waitForTimeout(6000);

  if (pedidos.some((u) => u.includes("conStock=1")))
    ok("al abrir pide solo lo que hay en existencia");
  else
    fail(`al abrir pidió ${pedidos[0] || "nada"}`);

  const caja = pagina.locator('input[type="text"], input[type="search"]').first();

  // --- 1. Algo que SÍ hay: tiene que salir sin pedirle nada a la base ---
  if (unVivo) {
    const pedazo = unVivo.name.trim().split(/\s+/).slice(0, 2).join(" ");
    const antes = pedidos.length;
    await caja.fill(pedazo);
    await pagina.waitForTimeout(1200);
    const texto = await pagina.evaluate(() => document.body.innerText);
    if (texto.includes(unVivo.name.trim().slice(0, 20)))
      ok(`lo que hay sale al instante ("${pedazo}")`);
    else
      fail(`"${pedazo}" no encontró "${unVivo.name}", que sí tiene existencias`);

    if (pedidos.length === antes)
      ok("y no le preguntó nada a la base: la búsqueda local alcanzó");
    else
      nota("le preguntó a la base aunque lo tenía local");
  }

  // --- 2. Algo agotado: tiene que aparecer después de preguntarle a la base ---
  if (unAgotado) {
    const pedazo = unAgotado.name.trim().split(/\s+/).slice(0, 2).join(" ");
    await caja.fill("");
    await pagina.waitForTimeout(400);
    await caja.fill(pedazo);
    await pagina.waitForTimeout(600);

    const mientras = await pagina.evaluate(() => document.body.innerText);
    if (mientras.includes("Buscando en el catálogo"))
      ok('mientras la base contesta dice "Buscando en el catálogo…", no "Sin coincidencias"');
    else if (mientras.includes("Sin coincidencias"))
      fail('dijo "Sin coincidencias" antes de que contestara la base: la cajera se rinde ahí');
    else
      nota("no se alcanzó a ver el aviso intermedio (contestó muy rápido)");

    await pagina.waitForTimeout(3500);
    const texto = await pagina.evaluate(() => document.body.innerText);

    if (texto.includes(unAgotado.name.trim().slice(0, 20)))
      ok(`lo agotado aparece al buscarlo ("${unAgotado.name.trim().slice(0, 35)}")`);
    else
      fail(`"${pedazo}" no encontró "${unAgotado.name}": se volvió invisible en el mostrador`);

    // Sin importar mayúsculas: `innerText` devuelve el texto YA transformado por el CSS,
    // y ese letrero lleva `uppercase`, así que buscar "Agotado" tal cual no lo encuentra
    // aunque esté ahí, bien grande y en rojo.
    if (/agotado|sin stock|stock:\s*0/i.test(texto))
      ok("y aparece marcado como agotado, sin poder venderse");
    else
      fail("apareció sin decir que está agotado: se podría intentar vender algo que no hay");

    if (pedidos.some((u) => u.includes("q=")))
      ok("la pantalla sí le preguntó a la base");
    else
      fail("nunca le preguntó a la base");
  }

  await pagina.screenshot({ path: "scripts/e2e-pos-busca-agotados.png", fullPage: false });
  nota("captura en scripts/e2e-pos-busca-agotados.png");
} catch (err) {
  fail(err.message);
} finally {
  await navegador.close();
}

console.log(fallos === 0 ? "\nTodo bien.\n" : `\n${fallos} falla(s).\n`);
process.exitCode = fallos === 0 ? 0 : 1;
setTimeout(() => process.exit(process.exitCode), 300).unref();
