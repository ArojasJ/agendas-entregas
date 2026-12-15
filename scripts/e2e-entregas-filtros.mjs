// Entregas en el navegador: los filtros ya viajan a la base.
//
// El peligro de haber dejado de bajar las 3,676 entregas es que un filtro busque solo
// sobre lo que quedó en la memoria y conteste "nada" sobre algo que sí existe. Un filtro
// que no encuentra se ve exactamente igual que uno que encuentra bien.
//
// Uso: BASE_URL=http://localhost:3000 node --env-file=.env.local scripts/e2e-entregas-filtros.mjs

import { chromium } from "playwright";
import { signPanelToken } from "../lib/panelAuth.js";

const BASE = process.env.BASE_URL || process.argv[2] || "http://localhost:3000";
let fallos = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const fail = (m) => { console.log(`  FALLA ${m}`); fallos++; };
const nota = (m) => console.log(`  --    ${m}`);

console.log("\nEntregas: los filtros viajan a la base");

const token = signPanelToken({ role: "admin", name: "prueba-entregas" });

const navegador = await chromium.launch();
const pagina = await (await navegador.newContext()).newPage();
const pedidos = [];
pagina.on("request", (r) => {
  if (r.url().includes("/api/bookings") && r.method() === "GET") pedidos.push(r.url());
});

try {
  // Una entrega vieja de verdad, para buscarla por @ y por fecha.
  const res = await fetch(`${BASE}/api/bookings`, { headers: { "x-panel-token": token } });
  const todas = (await res.json()).bookings || [];
  const hace90 = new Date();
  hace90.setDate(hace90.getDate() - 90);
  const corte = `${hace90.getFullYear()}-${String(hace90.getMonth() + 1).padStart(2, "0")}-${String(hace90.getDate()).padStart(2, "0")}`;
  const vieja = todas.find((b) => b.date && b.date < corte && b.instagram && b.fullName);

  await pagina.goto(BASE + "/login");
  await pagina.evaluate(([t]) => {
    localStorage.setItem("panelToken", t);
    localStorage.setItem("panelAuth", "true");
    localStorage.setItem("panelRole", "admin");
    localStorage.setItem("staffName", "prueba-entregas");
  }, [token]);

  await pagina.goto(BASE + "/panel/entregas");
  await pagina.waitForTimeout(7000);

  if (pedidos.some((u) => u.includes("abiertas=1")))
    ok("al abrir pide ?abiertas=1 (la paquetería pendiente nunca se cae)");
  else
    fail(`al abrir pidió ${pedidos[0] || "nada"}`);

  if (pedidos.some((u) => u.includes("desde=")))
    ok("y recorta por fecha: ya no se baja toda la historia");
  else
    fail("no mandó ?desde=: se sigue bajando todo");

  if (!vieja) {
    nota("no hay entregas de hace más de 90 días con @, no se pudo probar el filtro");
  } else {
    const ig = String(vieja.instagram).replace(/^@/, "").trim();
    const antes = pedidos.length;

    // Por el placeholder, no por posición: `input[type="text"]`.last() agarraba el campo
    // de "Día especial", que está más abajo, y la prueba pasaba sin probar nada.
    const caja = pagina.getByPlaceholder("@usuario").first();
    await caja.fill(ig);
    await pagina.waitForTimeout(3500);

    if (pedidos.length > antes && pedidos[pedidos.length - 1].includes("instagram="))
      ok(`teclear una @ vuelve a preguntarle a la base (${ig})`);
    else
      fail("teclear una @ no disparó una consulta: buscaría solo sobre lo que ya se bajó");

    // Se busca el nombre COMPLETO, no la primera palabra: "Ana" sale en media lista y la
    // prueba pasaría sin haber encontrado nada.
    const texto = await pagina.evaluate(() => document.body.innerText);
    const nombre = String(vieja.fullName).trim();
    if (texto.toLowerCase().includes(nombre.toLowerCase()))
      ok(`y encuentra la entrega de ${nombre} del ${vieja.date}, de hace más de 90 días`);
    else
      fail(`no encontró a "${nombre}", que tiene una entrega del ${vieja.date}: el historial se vería cortado`);
  }

  await pagina.screenshot({ path: "scripts/e2e-entregas-filtros.png", fullPage: false });
  nota("captura en scripts/e2e-entregas-filtros.png");
} catch (err) {
  fail(err.message);
} finally {
  await navegador.close();
}

console.log(fallos === 0 ? "\nTodo bien.\n" : `\n${fallos} falla(s).\n`);
process.exitCode = fallos === 0 ? 0 : 1;
setTimeout(() => process.exit(process.exitCode), 300).unref();
