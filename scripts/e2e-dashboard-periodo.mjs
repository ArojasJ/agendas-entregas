// El Dashboard en el navegador, con el filtro en "Ayer".
//
// El riesgo concreto: la tabla de 7 días lee `sales` (lo que bajó de la base), no
// `filteredSales` (lo que la pantalla recortó). Si el periodo que se le pide a la base se
// encoge al del filtro, con "Ayer" la base manda 2 días y la tabla de 7 sale en ceros sin
// que nadie se entere —una tabla de ceros se ve igual de bien que una vacía—.
//
// Uso: node --env-file=.env.local scripts/e2e-dashboard-periodo.mjs [http://localhost:3000]

import { chromium } from "playwright";
import { signPanelToken } from "../lib/panelAuth.js";

const BASE = process.argv[2] || "http://localhost:3000";
let fallos = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const fail = (m) => { console.log(`  FALLA ${m}`); fallos++; };
const nota = (m) => console.log(`  --    ${m}`);

console.log("\nEl Dashboard en el navegador");

const navegador = await chromium.launch();
const contexto = await navegador.newContext();
const pagina = await contexto.newPage();

const pedidos = [];
pagina.on("request", (r) => {
  if (r.url().includes("/api/analytics")) pedidos.push(r.url());
});

try {
  const token = signPanelToken({ role: "admin", name: "prueba-dashboard" });
  await pagina.goto(BASE + "/login");
  await pagina.evaluate(
    ([t]) => {
      localStorage.setItem("panelToken", t);
      localStorage.setItem("panelAuth", "true");
      localStorage.setItem("panelRole", "admin");
      localStorage.setItem("staffName", "prueba-dashboard");
    },
    [token]
  );

  await pagina.goto(BASE + "/panel");

  // Espera a que lleguen los datos. La tarjeta de VENTAS enseña el CONTEO, no dinero:
  // esperar un "$" aquí se queda colgado 30 segundos y la prueba falla sin que nada esté mal.
  await pagina.waitForFunction(
    () => {
      const t = document.body.innerText;
      const m = t.match(/VENTAS[\s\S]{0,40}?(\d[\d,]*)/);
      return !!m && m[1] !== "0";
    },
    { timeout: 30000 }
  );

  if (pedidos.length && pedidos[0].includes("desde="))
    ok(`la primera carga ya pide un periodo (${new URL(pedidos[0]).searchParams.get("desde").slice(0, 10)})`);
  else
    fail(`la primera carga no mandó ?desde=: ${pedidos[0] || "ningún pedido"}`);

  // La tabla de 7 días vive detrás de un clic en la tarjeta de Ventas.
  const leerTabla = async () => {
    const filas = await pagina.$$eval("table tbody tr", (trs) =>
      trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent.trim()))
    );
    return filas.filter((f) => f.length > 2);
  };

  await pagina.locator("div.rounded-2xl.cursor-pointer").first().click();
  await pagina.waitForTimeout(1500);
  const conTreinta = await leerTabla();
  const conDatos = (filas) => filas.filter((f) => f.some((c) => /\$[1-9]/.test(c))).length;
  nota(`con "30 días": ${conDatos(conTreinta)} de ${conTreinta.length} renglones de la tabla traen dinero`);

  // Ahora el filtro corto.
  await pagina.locator("select").first().selectOption("ayer");
  await pagina.waitForTimeout(3000);

  const pidioDeNuevo = pedidos.length > 1;
  if (pidioDeNuevo) ok("cambiar el filtro vuelve a preguntarle a la base");
  else fail("cambiar el filtro no disparó una consulta nueva");

  const conAyer = await leerTabla();
  nota(`con "Ayer": ${conDatos(conAyer)} de ${conAyer.length} renglones de la tabla traen dinero`);

  if (conAyer.length === conTreinta.length && conAyer.length > 0)
    ok(`la tabla de 7 días sigue teniendo sus ${conAyer.length} renglones con el filtro en "Ayer"`);
  else
    fail(`la tabla de 7 días cambió de tamaño: ${conTreinta.length} → ${conAyer.length}`);

  if (conDatos(conAyer) === conDatos(conTreinta))
    ok("y sigue trayendo el mismo dinero: no se quedó en ceros por el filtro corto");
  else
    fail(`la tabla perdió datos al acortar el filtro: ${conDatos(conTreinta)} → ${conDatos(conAyer)} renglones con dinero`);

  // Histórico completo: sin ?desde.
  await pagina.locator("select").first().selectOption("historico");
  await pagina.waitForTimeout(6000);
  const ultimo = pedidos[pedidos.length - 1];
  if (ultimo && !ultimo.includes("desde="))
    ok("Histórico Completo pide sin ?desde, o sea todo");
  else
    fail(`Histórico Completo mandó ${ultimo}: enseñaría solo un pedazo`);

  await pagina.screenshot({ path: "scripts/e2e-dashboard-periodo.png", fullPage: true });
  nota("captura en scripts/e2e-dashboard-periodo.png");
} catch (err) {
  fail(err.message);
} finally {
  await navegador.close();
}

console.log(fallos === 0 ? "\nTodo bien.\n" : `\n${fallos} falla(s).\n`);
process.exit(fallos === 0 ? 0 : 1);
