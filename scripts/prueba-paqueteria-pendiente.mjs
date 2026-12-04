import { chromium } from "playwright";
import { Client } from "pg";
import { tokenDePrueba } from "./tokenDePrueba.mjs";

// Paquetería no se puede cortar por el día de hoy como las demás pestañas.
//
// El paquete se agenda un día y se cotiza, se arma y se manda otro. La tarjeta
// desaparecía de la pantalla el día siguiente sin estar cerrada, y el dueño tenía que
// acordarse de la fecha en que se agendó para ir a buscarla con el filtro y poder
// prepararla o darla por entregada: "me tengo que ir a buscar a qué día se hizo la
// preparación para ahí darle preparar paquete".
//
// Lo que sigue pendiente se queda en pantalla por viejo que sea. Lo ya resuelto
// —entregado o intento fallido— se va con el día, igual que en las demás pestañas.
//
// La prueba le pregunta a la base cuáles deberían salir, así que no se vence cuando
// él marque entregados los de hoy.

const BASE = process.env.BASE_URL || "http://localhost:3000";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const { rows: abiertas } = await db.query(`
  select id, date::text as date, "fullName"
  from bookings
  where type = 'paqueteria' and date < current_date
    and coalesce(nullif(delivery_status,''),'pendiente') not in ('entregado','no_entregado')
  order by date`);

const { rows: cerradas } = await db.query(`
  select id, date::text as date, "fullName"
  from bookings
  where type = 'paqueteria' and date < current_date
    and coalesce(nullif(delivery_status,''),'pendiente') in ('entregado','no_entregado')
  order by date desc limit 3`);

await db.end();

let nav = null;
try {
  nav = await chromium.launch();
  const ctx = await nav.newContext({ viewport: { width: 1280, height: 1400 } });
  await ctx.addInitScript((t) => {
    localStorage.setItem("panelToken", t);
    localStorage.setItem("panelAuth", "true");
    localStorage.setItem("panelRole", "admin");
    localStorage.setItem("staffName", "Prueba Admin");
  }, tokenDePrueba());
  const p = await ctx.newPage();
  const rotas = [];
  p.on("pageerror", (e) => rotas.push(e.message));

  await p.goto(BASE + "/panel/entregas", { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForTimeout(20000);
  await p.getByRole("button", { name: /paqueter/i }).first().click();
  await p.waitForTimeout(3000);

  const texto = await p.locator("body").innerText();

  // 1. Todo lo pendiente de días pasados tiene que estar en pantalla.
  if (!abiertas.length) out.push("  --    hoy no hay paquetes pendientes de días pasados");
  const dondeSale = [];
  for (const b of abiertas) {
    const i = texto.indexOf(b.fullName.trim());
    dondeSale.push(i);
    if (i >= 0) ok(`sale ${b.fullName.trim()} (agendado ${b.date})`);
    else fail(`NO sale ${b.fullName.trim()}, agendado el ${b.date} y sin cerrar`);
  }

  // 2. De la más vieja a la más nueva, que es como él las trabaja.
  if (dondeSale.length > 1 && dondeSale.every((v, k) => k === 0 || (v > dondeSale[k - 1] && v >= 0)))
    ok("y salen de la más vieja a la más nueva");
  else if (dondeSale.length > 1) fail("el orden no va de la más vieja a la más nueva");

  // 3. Lo ya cerrado se va con el día, como en las demás pestañas.
  for (const b of cerradas) {
    if (texto.includes(b.fullName.trim())) fail(`apareció ${b.fullName.trim()}, que ya está cerrada desde el ${b.date}`);
    else ok(`${b.fullName.trim()} (cerrada el ${b.date}) se queda fuera`);
  }

  // 4. La tarjeta dice de qué día es: la lista ya no es de un solo día.
  if (/agendado/i.test(texto)) ok("la tarjeta dice de qué día es el paquete");
  else fail("la tarjeta no enseña la fecha agendada");

  // 5. Y la liga de preparar lleva SU fecha, para no tener que adivinarla.
  const ligas = await p.locator('a[href*="/panel/entregas/preparacion?tipo=paqueteria&fecha="]')
    .evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  if (ligas.length >= abiertas.length) ok(`cada tarjeta trae su liga de preparar (${ligas.length})`);
  else fail(`solo ${ligas.length} tarjetas traen liga de preparar y hay ${abiertas.length} pendientes`);
  const vieja = abiertas[0];
  if (vieja && ligas.some((h) => h.endsWith("fecha=" + vieja.date)))
    ok(`la liga del paquete del ${vieja.date} lleva su propia fecha, no la de hoy`);
  else if (vieja) fail("ninguna liga lleva la fecha del paquete más viejo");

  // 6. La pantalla de preparación abre en ese día sin que nadie lo busque.
  if (vieja) {
    await p.goto(`${BASE}/panel/entregas/preparacion?tipo=paqueteria&fecha=${vieja.date}`,
      { waitUntil: "domcontentloaded", timeout: 120000 });
    await p.waitForTimeout(12000);
    const puesta = await p.locator("input[type=date]").first().inputValue();
    if (puesta === vieja.date) ok("preparación abre ya puesta en ese día");
    else fail("preparación abrió en " + puesta + " y debía abrir en " + vieja.date);
  }

  // 7. Las demás pestañas no se movieron: siguen cortando por hoy.
  await p.goto(BASE + "/panel/entregas", { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForTimeout(18000);
  const enDomicilio = await p.locator("body").innerText();
  const coladas = abiertas.filter((b) => enDomicilio.includes(b.fullName.trim()));
  if (!coladas.length) ok("domicilio sigue cortando por hoy, sin tocar");
  else fail("se colaron paqueterías viejas a la pestaña de domicilio");

  if (rotas.length) fail("se rompió la pantalla: " + rotas.join(" | "));
  else ok("ningún error de JavaScript");

  await ctx.close();
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (nav) await nav.close();
}

console.log("\nUn paquete pendiente no se esconde con el día\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
