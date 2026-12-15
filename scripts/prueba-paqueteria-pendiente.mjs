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
  for (const b of abiertas) {
    if (texto.includes(b.fullName.trim())) ok(`sale ${b.fullName.trim()} (agendado ${b.date})`);
    else fail(`NO sale ${b.fullName.trim()}, agendado el ${b.date} y sin cerrar`);
  }

  // 2. De la más vieja a la más nueva, que es como él las trabaja.
  //
  // Se mira la FECHA de cada tarjeta en el orden en que están dibujadas, no dónde cae el
  // nombre en el texto de la página. Buscar el nombre con `indexOf` no sirve aquí: el 14
  // de diciembre había DOS paquetes de "Cynthia Enciso", el mismo nombre contestaba la
  // misma posición las dos veces y la prueba gritaba desorden sobre una lista que estaba
  // perfectamente ordenada. Dos paquetes del mismo día tampoco traen un orden entre
  // ellos, y exigírselo es inventarse una regla que nadie pidió.
  //
  // La liga de preparar de cada tarjeta lleva SU fecha, así que leerlas en el orden del
  // DOM da la lista real, sin ambigüedad y sin depender de cómo se ve el texto.
  const fechasEnPantalla = (
    await p
      .locator('a[href*="/panel/entregas/preparacion?tipo=paqueteria&fecha="]')
      .evaluateAll((as) => as.map((a) => a.getAttribute("href")))
  )
    .map((h) => (h.match(/fecha=(\d{4}-\d{2}-\d{2})/) || [])[1])
    .filter(Boolean);

  const desordenada = fechasEnPantalla.findIndex((f, k) => k > 0 && f < fechasEnPantalla[k - 1]);
  if (fechasEnPantalla.length < 2)
    out.push("  --    hay menos de dos paquetes pendientes, no se pudo revisar el orden");
  else if (desordenada === -1)
    ok(`y salen de la más vieja a la más nueva (${fechasEnPantalla[0]} → ${fechasEnPantalla[fechasEnPantalla.length - 1]})`);
  else
    fail(
      `el orden no va de la más vieja a la más nueva: después del ${fechasEnPantalla[desordenada - 1]} viene el ${fechasEnPantalla[desordenada]}`
    );

  // 3. Lo ya cerrado se va con el día, como en las demás pestañas.
  for (const b of cerradas) {
    if (texto.includes(b.fullName.trim())) fail(`apareció ${b.fullName.trim()}, que ya está cerrada desde el ${b.date}`);
    else ok(`${b.fullName.trim()} (cerrada el ${b.date}) se queda fuera`);
  }

  // 4. La tarjeta dice de qué día es: la lista ya no es de un solo día.
  if (/agendado/i.test(texto)) ok("la tarjeta dice de qué día es el paquete");
  else fail("la tarjeta no enseña la fecha agendada");

  // 5. Y la liga de preparar lleva SU fecha, para no tener que adivinarla.
  // Son las mismas ligas que se leyeron arriba para revisar el orden.
  if (fechasEnPantalla.length >= abiertas.length) ok(`cada tarjeta trae su liga de preparar (${fechasEnPantalla.length})`);
  else fail(`solo ${fechasEnPantalla.length} tarjetas traen liga de preparar y hay ${abiertas.length} pendientes`);
  const vieja = abiertas[0];
  if (vieja && fechasEnPantalla.includes(vieja.date))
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
