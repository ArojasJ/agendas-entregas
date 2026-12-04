import { chromium } from "playwright";
import { Client } from "pg";
import { tokenDePrueba } from "./tokenDePrueba.mjs";

// El 4 de diciembre el dueño marcó entregado un paquete y entró a la venta: abajo el
// renglón decía ENTREGADO y arriba, en "Dónde está", seguía diciendo "Caja 54 · También
// tiene caja 7". La mercancía ya se la había llevado la clienta.
//
// `sales.ubicacion` se escribe al vender y solo se borra cuando la clienta ya no tiene
// NADA en la bodega (liberarSiYaNoQuedaNada), así que una venta entregada de una
// clienta que sigue teniendo otras cosas conserva su caja para siempre. Preguntarle el
// lugar a la venta manda a buscar a una caja vacía: es la regla de la casa otra vez.
//
// Había 93 ventas así: 55 con caja y 38 con estante.

const BASE = process.env.BASE_URL || "http://localhost:3000";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

// Una venta con TODO entregado que aún conserva su lugar: la que enseñaba la caja vacía.
const { rows: entregadas } = await db.query(`
  select s.id, s.ubicacion, s.caja
  from sales s
  where s.ubicacion is not null
    and s.status not in ('cancelled','pending_payment')
    and s.client_id is not null
    and exists (select 1 from sale_items i where i.sale_id = s.id)
    and not exists (select 1 from sale_items i where i.sale_id = s.id
                    and i.delivery_status is distinct from 'delivered')
  order by s.created_at desc limit 1`);

// Y una que todavía tiene mercancía guardada en caja: esa SÍ tiene que decir la caja.
const { rows: guardadas } = await db.query(`
  select s.id, s.caja
  from sales s
  where s.ubicacion = 'caja' and s.caja is not null
    and s.status not in ('cancelled','pending_payment')
    and exists (select 1 from sale_items i where i.sale_id = s.id
                and i.delivery_status is distinct from 'delivered'
                and i.paquete_booking_id is null)
  order by s.created_at desc limit 1`);

await db.end();

let nav = null;
try {
  nav = await chromium.launch();
  const ctx = await nav.newContext({ viewport: { width: 1280, height: 1200 } });
  await ctx.addInitScript((t) => {
    localStorage.setItem("panelToken", t);
    localStorage.setItem("panelAuth", "true");
    localStorage.setItem("panelRole", "admin");
    localStorage.setItem("staffName", "Prueba Admin");
  }, tokenDePrueba());
  const p = await ctx.newPage();
  const rotas = [];
  p.on("pageerror", (e) => rotas.push(e.message));

  const bloque = async (id) => {
    await p.goto(`${BASE}/panel/ventas/${id}`, { waitUntil: "domcontentloaded", timeout: 120000 });
    await p.waitForTimeout(14000);
    const caja = p.locator("div", { hasText: /^Dónde está/i }).last();
    return (await caja.count()) ? (await caja.innerText()).replace(/\s+/g, " ").trim() : "(no sale el bloque)";
  };

  if (!entregadas.length) out.push("  --    no hay ninguna venta entregada que conserve su lugar");
  for (const v of entregadas) {
    const txt = await bloque(v.id);
    out.push(`  --    venta entregada ${v.id.slice(0, 8)} (la base dice ${v.ubicacion}${v.caja ? " " + v.caja : ""}): "${txt}"`);
    if (/entregado/i.test(txt)) ok("dice ENTREGADO, no un lugar de la bodega");
    else fail("no dice entregado");
    if (v.caja != null && new RegExp(`caja\\s*${v.caja}\\b`, "i").test(txt))
      fail(`sigue mandando a la caja ${v.caja}, que ya está vacía de esta compra`);
    else ok("ya no manda a ninguna caja");
    if (/también tiene|búscalo en sus cajas/i.test(txt))
      fail("sigue ofreciendo las otras cajas de la clienta, que no son de esta compra");
    else ok("ni a las otras cajas de la clienta");
  }

  if (!guardadas.length) out.push("  --    no hay ninguna venta con mercancía guardada en caja");
  for (const v of guardadas) {
    const txt = await bloque(v.id);
    out.push(`  --    venta con mercancía en caja ${v.caja}: "${txt}"`);
    if (new RegExp(`caja\\s*${v.caja}\\b`, "i").test(txt)) ok(`lo que SÍ está guardado sigue diciendo su caja (${v.caja})`);
    else fail("se perdió la caja de una venta que todavía tiene mercancía dentro");
    if (/entregado/i.test(txt)) fail("dice entregado una venta que todavía tiene mercancía guardada");
    else ok("y no se marca como entregada");
  }

  if (rotas.length) fail("se rompió la pantalla: " + rotas.join(" | "));
  else ok("ningún error de JavaScript");

  await ctx.close();
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (nav) await nav.close();
}

console.log("\nUna venta entregada no manda a ninguna caja\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
