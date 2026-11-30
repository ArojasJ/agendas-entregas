import { chromium } from "playwright";
import { tokenDePrueba } from "./tokenDePrueba.mjs";
import { mensajeDeCobranza, linkDeInstagram } from "../lib/mensajeCobranza.js";

// El botón de recordatorio de pago en Cobranza.
//
// Instagram NO abre el chat con el mensaje ya escrito —Meta solo documenta ?ref=, que ni
// se ve—, así que el botón copia el mensaje y abre el chat. Esta prueba cuida las dos
// mitades, porque si falla cualquiera de las dos el recado se manda vacío:
//
//   1. que el mensaje diga el plazo que la tarjeta enseña. Decirle "el día de hoy vence"
//      a quien vence mañana es mentirle a la clienta, con el dinero de por medio, así que
//      se prueba un recordatorio de cada plazo usando los filtros de la pantalla,
//   2. que la cantidad sea la de ESA tarjeta y no la de otra,
//   3. que al tocar el botón el mensaje QUEDE en el portapapeles, y
//   4. que la ventana que se abre sea el perfil de ESA clienta —y NO ig.me, que se cae
//      en la computadora, que es donde se cobra.
//
// No escribe nada: solo lee la pantalla de Cobranza.

const BASE = process.env.BASE_URL || "http://localhost:3000";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

// Windows guarda el portapapeles con CRLF: Chromium convierte los saltos de línea al
// copiar, así que al comparar se vuelven a dejar parejos. Al pegar en Instagram da igual.
const parejo = (s) => String(s).replace(/\r\n/g, "\n");

const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP localhost 127.0.0.1"] });
const ctx = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });

try {
  // Instagram es un sitio de verdad: la prueba no tiene por qué salir a internet ni
  // avisarle a Meta que alguien abrió el perfil de una clienta. Se corta en la puerta.
  await ctx.route("**://*.instagram.com/**", (r) => r.fulfill({ status: 200, body: "ok" }));
  await ctx.route("**://ig.me/**", (r) => r.fulfill({ status: 200, body: "ok" }));

  await ctx.addInitScript((t) => {
    localStorage.setItem("panelToken", t);
    localStorage.setItem("panelAuth", "true");
    localStorage.setItem("panelRole", "admin");
    localStorage.setItem("staffName", "Prueba Admin");
  }, tokenDePrueba());

  const page = await ctx.newPage();
  await page.goto(`${BASE}/panel/cobranza`, { waitUntil: "domcontentloaded" });
  const botonRecordatorio = page.getByRole("button", { name: /Recordatorio de pago/ });
  await botonRecordatorio.first().waitFor({ timeout: 60000 });
  ok(`la pantalla trae ${await botonRecordatorio.count()} tarjetas con botón de recordatorio`);

  const tarjetas = page.locator("div.rounded-2xl.border.bg-white").filter({ has: botonRecordatorio });

  // Un recordatorio de cada plazo. El filtro de la pantalla es el que separa los grupos,
  // así que la prueba pasa por los mismos botones que usa quien cobra.
  const PLAZOS = [
    { filtro: "Vencidos", etiqueta: "Vencido", estado: "overdue", dice: "venció" },
    { filtro: "Hoy", etiqueta: "Vence Hoy", estado: "today", dice: "el día de hoy vence" },
    { filtro: "Mañana", etiqueta: "Vence Mañana", estado: "tomorrow", dice: "mañana vence" },
  ];

  let yaProbeLosBotones = false;

  for (const plazo of PLAZOS) {
    await page.getByRole("button", { name: plazo.filtro, exact: true }).click();
    if (await tarjetas.count() === 0) { ok(`${plazo.filtro}: hoy no hay ninguna (nada que probar)`); continue; }

    const tarjeta = tarjetas.first();
    const quien = (await tarjeta.locator("h3").innerText()).trim();
    const etiqueta = (await tarjeta.locator("span.rounded-md.uppercase").first().innerText()).trim();
    const restante = Number((await tarjeta.locator("p.text-2xl").innerText()).replace(/[^0-9.]/g, ""));
    const [, d, m, y] = (await tarjeta.getByText(/Límite:/).innerText()).match(/(\d+)\/(\d+)\/(\d+)/);
    const limite = new Date(Number(y), Number(m) - 1, Number(d));

    if (etiqueta.toLowerCase() !== plazo.etiqueta.toLowerCase()) {
      fail(`${plazo.filtro}: la tarjeta dice "${etiqueta}" y no "${plazo.etiqueta}"`);
      continue;
    }

    await tarjeta.getByRole("button", { name: /Recordatorio de pago/ }).click();
    const caja = page.locator("textarea");
    await caja.waitFor({ timeout: 5000 });
    const texto = await caja.inputValue();

    const esperado = mensajeDeCobranza({ estado: plazo.estado, limite, restante });
    if (texto === esperado) ok(`${plazo.etiqueta} — ${quien}: el mensaje dice "${plazo.dice}"`);
    else fail(`${plazo.etiqueta} — ${quien}: el mensaje no es el de ese plazo\n    esperado: ${JSON.stringify(esperado.split("\n")[0])}\n    salió   : ${JSON.stringify(texto.split("\n")[0])}`);

    const comoSale = restante.toLocaleString("en-US", {
      minimumFractionDigits: Math.round(restante * 100) % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    });
    if (texto.includes(`aún restan $${comoSale}`)) ok(`${plazo.etiqueta} — ${quien}: trae su cantidad, $${comoSale}`);
    else fail(`${plazo.etiqueta} — ${quien}: no trae "aún restan $${comoSale}"`);

    if (texto.includes("4152 3144 4996 4900") && texto.includes("4189 1431 3101 3958")) ok(`${plazo.etiqueta} — ${quien}: trae las dos cuentas`);
    else fail(`${plazo.etiqueta} — ${quien}: le faltan las cuentas`);

    if (!yaProbeLosBotones) {
      yaProbeLosBotones = true;

      // Copiar de verdad: es la mitad que sostiene todo lo demás.
      await page.getByRole("button", { name: "Solo copiar" }).click();
      const pegado = parejo(await page.evaluate(() => navigator.clipboard.readText()));
      if (pegado === texto) ok("«Solo copiar» deja el mensaje completo en el portapapeles");
      else fail("«Solo copiar» no dejó el mensaje completo en el portapapeles");

      // Lo que escriba quien atiende es lo que se copia, no el texto original.
      await caja.fill(texto + "\n\nPD: te lo recojo el lunes.");
      await page.getByRole("button", { name: "Solo copiar" }).click();
      const conNota = parejo(await page.evaluate(() => navigator.clipboard.readText()));
      if (conNota.endsWith("PD: te lo recojo el lunes.")) ok("si le agregan un renglón, se copia con el renglón");
      else fail("lo que se edita en la caja no es lo que se copia");
      await caja.fill(texto);

      // Y el botón grande: copia Y abre la conversación de ESA clienta.
      const esperaPopup = page.waitForEvent("popup", { timeout: 10000 });
      await page.getByRole("button", { name: "Copiar y abrir Instagram" }).click();
      const popup = await esperaPopup;
      // Al PERFIL, no a ig.me: ese atajo no funciona en Instagram Web y en Cobranza se
      // trabaja desde la compu. Una página rota se ve igual que un recado mandado.
      const usuario = quien.replace(/^@/, "").toLowerCase();
      const esperadoUrl = linkDeInstagram(usuario);
      if (popup.url().toLowerCase().replace(/\/$/, "") === esperadoUrl.replace(/\/$/, "")) ok(`abre el perfil de ${quien}`);
      else fail(`abrió ${popup.url()} en vez del perfil de ${quien}`);
      if (!popup.url().includes("ig.me")) ok("no usa ig.me, que se cae en la computadora");
      else fail("sigue usando ig.me: en la compu tumba a «Esta página no está disponible»");
      await popup.close();

      const trasAbrir = parejo(await page.evaluate(() => navigator.clipboard.readText()));
      if (trasAbrir === texto) ok("al abrir Instagram el mensaje ya quedó copiado");
      else fail("se abrió Instagram pero el mensaje NO se copió — se mandaría vacío");
    }

    await page.getByRole("button", { name: "✕" }).first().click();
    await page.locator("textarea").waitFor({ state: "detached", timeout: 5000 });
  }

  if (!yaProbeLosBotones) fail("no había ninguna tarjeta: no se pudo probar copiar ni abrir");
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  await browser.close();
}

console.log("\nRecordatorio de pago en Cobranza\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
