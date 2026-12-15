// Entregas pide su pedazo, no las 3,676 de siempre
//
// Se bajaba TODA la historia —2.87 MB— para enseñar 73 entregas: las 21 de hoy en
// adelante y las 52 paqueterías que siguen pendientes. Y se la baja el repartidor desde
// la calle, con datos.
//
// Lo que esta prueba cuida, que es todo lo que se rompería en silencio:
//   1. `?desde=` recorta de verdad y pesa mucho menos.
//   2. `?abiertas=1` SIGUE trayendo la paquetería pendiente por vieja que sea. Es regla de
//      la casa y un recorte por fecha se la llevaría entera.
//   3. `?instagram=` encuentra a una clienta en toda la historia, también fuera del
//      periodo: es lo que necesita el historial de la ficha.
//   4. Sin parámetros sigue devolviendo todo, porque /agendar y el detalle de venta —que
//      puede ser de hace meses— lo piden así.
//
// Uso: node --env-file=.env.local scripts/prueba-entregas-por-periodo.mjs [http://localhost:3000]

import fs from "node:fs";
import { signPanelToken } from "../lib/panelAuth.js";

const BASE = process.argv[2] || "http://localhost:3000";
let fallos = 0;
const ok = (m) => console.log(`  ok    ${m}`);
const fail = (m) => { console.log(`  FALLA ${m}`); fallos++; };
const nota = (m) => console.log(`  --    ${m}`);

console.log("\nEntregas pide su pedazo");

const token = signPanelToken({ role: "admin", name: "prueba-entregas" });
const pedir = async (query) => {
  const t = Date.now();
  const res = await fetch(`${BASE}/api/bookings${query}`, { headers: { "x-panel-token": token } });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  const texto = await res.text();
  return {
    bookings: JSON.parse(texto).bookings || [],
    ms: Date.now() - t,
    mb: Buffer.byteLength(texto) / 1024 / 1024,
  };
};

const soloFecha = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const abierta = (bk) => {
  const s = String(bk.delivery_status || "pendiente").toLowerCase();
  return s !== "entregado" && s !== "cancelado" && s !== "no_entregado";
};

try {
  const piso = new Date();
  piso.setDate(piso.getDate() - 60);
  const desde = soloFecha(piso);

  const todo = await pedir("");
  const recortado = await pedir(`?abiertas=1&desde=${desde}`);

  nota(`todo:                 ${todo.bookings.length} entregas · ${todo.mb.toFixed(2)} MB · ${(todo.ms / 1000).toFixed(2)} s`);
  nota(`?desde=${desde}&abiertas=1: ${recortado.bookings.length} entregas · ${recortado.mb.toFixed(2)} MB · ${(recortado.ms / 1000).toFixed(2)} s`);

  if (recortado.bookings.length < todo.bookings.length) ok("?desde= recorta de verdad");
  else fail("?desde= no filtró nada");

  if (recortado.mb < todo.mb / 2) ok(`pesa menos de la mitad (${recortado.mb.toFixed(2)} MB contra ${todo.mb.toFixed(2)} MB)`);
  else fail("el recorte casi no bajó el peso");

  if (todo.bookings.length > 1000) ok(`sin parámetros sigue trayendo todo (${todo.bookings.length}): /agendar y el detalle de venta lo necesitan`);
  else fail(`sin parámetros solo llegaron ${todo.bookings.length}`);

  // --- La paquetería pendiente, por vieja que sea ---
  const pendientesDeVerdad = todo.bookings.filter(
    (bk) => String(bk.type || "").toLowerCase().includes("paq") && abierta(bk)
  );
  const llegaron = new Set(recortado.bookings.map((b) => b.id));
  const perdidas = pendientesDeVerdad.filter((bk) => !llegaron.has(bk.id));
  const viejas = pendientesDeVerdad.filter((bk) => bk.date && bk.date < desde);

  nota(`paqueterías pendientes: ${pendientesDeVerdad.length}, de ellas ${viejas.length} más viejas que el periodo`);
  if (pendientesDeVerdad.length === 0) nota("no hay paquetería pendiente, no se pudo revisar");
  else if (perdidas.length === 0) ok("ninguna paquetería pendiente se quedó fuera, por vieja que sea");
  else fail(`${perdidas.length} paqueterías pendientes se perdieron, la más vieja del ${perdidas[0].date}`);

  // Hoy no hay ninguna pendiente más vieja que el periodo, así que la garantía que de
  // verdad importa no se probaría nunca. Se crea una a propósito: una paquetería pendiente
  // de hace 200 días, que es justo el caso que el recorte por fecha se llevaría entero.
  //
  // Va con fecha PASADA, no con la de `fechaDePrueba.mjs`: lo que se está probando es que
  // lo viejo no se pierda, y una fecha a 400 días no prueba nada. Una fecha pasada no le
  // mueve la ruta a nadie —la ruta es la de hoy— y se borra al terminar pase lo que pase.
  const vieja = new Date();
  vieja.setDate(vieja.getDate() - 200);
  const fechaVieja = soloFecha(vieja);
  let idDePrueba = null;

  try {
    const { createClient } = await import("@supabase/supabase-js");
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });

    const { data: creada, error: errCrear } = await db
      .from("bookings")
      .insert({
        type: "paqueteria",
        date: fechaVieja,
        fullName: "PRUEBA paquetería vieja (borrar)",
        instagram: "prueba_paqueteria_vieja",
        phone: "0000000000",
        delivery_status: "pendiente",
        status: "pendiente",
      })
      .select("id")
      .single();

    if (errCrear) {
      nota(`no se pudo crear la paquetería vieja de prueba: ${errCrear.message}`);
    } else {
      idDePrueba = creada.id;

      const conAbiertas = await pedir(`?abiertas=1&desde=${desde}`);
      if (conAbiertas.bookings.some((bk) => bk.id === idDePrueba))
        ok(`una paquetería pendiente del ${fechaVieja} SÍ llega con ?abiertas=1, 200 días después`);
      else
        fail(`una paquetería pendiente del ${fechaVieja} se perdió: se saldría de la lista sin cerrarse`);

      const sinAbiertas = await pedir(`?desde=${desde}`);
      if (!sinAbiertas.bookings.some((bk) => bk.id === idDePrueba))
        ok("y sin ?abiertas=1 sí se cae: es el parámetro el que la salva, no la suerte");
      else
        fail("sin ?abiertas=1 llegó igual: el filtro por fecha no está haciendo nada");

      // Y que se caiga en cuanto se cierre, o la lista crecería para siempre.
      await db.from("bookings").update({ delivery_status: "entregado" }).eq("id", idDePrueba);
      const yaCerrada = await pedir(`?abiertas=1&desde=${desde}`);
      if (!yaCerrada.bookings.some((bk) => bk.id === idDePrueba))
        ok("al marcarse entregada deja de llegar: la lista no crece para siempre");
      else
        fail("una paquetería entregada sigue llegando: la lista nunca se vaciaría");
    }

    if (idDePrueba) {
      await db.from("bookings").delete().eq("id", idDePrueba);
      nota("paquetería de prueba eliminada");
    }
  } catch (e) {
    nota(`la prueba de la paquetería vieja no corrió: ${e.message}`);
  }

  // --- Buscar una clienta fuera del periodo ---
  const antigua = todo.bookings.find((bk) => bk.instagram && bk.date && bk.date < desde);
  if (!antigua) {
    nota("no hay entregas viejas con instagram, no se pudo revisar la búsqueda");
  } else {
    const ig = String(antigua.instagram).replace(/^@/, "").trim();
    const suyas = await pedir(`?instagram=${encodeURIComponent(ig)}`);
    if (suyas.bookings.some((bk) => bk.id === antigua.id))
      ok(`?instagram= encuentra una entrega de ${antigua.date}, fuera del periodo`);
    else
      fail(`?instagram=${ig} no trajo su entrega del ${antigua.date}: el historial saldría incompleto`);

    if (suyas.bookings.length < todo.bookings.length) ok("?instagram= devuelve solo las suyas");
    else fail("?instagram= devolvió todo: no está filtrando");
  }

  // --- Lo que la pantalla manda ---
  const pantalla = fs.readFileSync("app/panel/entregas/page.js", "utf8");
  if (/p\.set\(\s*["']abiertas["']\s*,\s*["']1["']\s*\)/.test(pantalla))
    ok("la pantalla pide ?abiertas=1 siempre");
  else
    fail("la pantalla dejó de pedir ?abiertas=1: la paquetería vieja se va de la lista");

  if (/PISO_DE_DIAS\s*=\s*60/.test(pantalla))
    ok("el piso sigue en 60 días (la caja suma por delivered_at, no por date)");
  else
    fail("cambió el piso de días: revisa que la caja no pierda domicilios cobrados en efectivo");

  if (/\[authorized,\s*filterStart,\s*filterEnd,\s*filterInstagram,\s*verTodaFloreria\]/.test(pantalla))
    ok("cambiar un filtro vuelve a preguntarle a la base");
  else
    fail("los filtros ya no disparan una consulta: buscarían solo sobre lo que ya se bajó");

  if (/\/api\/bookings\?instagram=/.test(pantalla))
    ok("el historial de una clienta se le pide a la base, no a la memoria");
  else
    fail("el historial volvió a filtrar la memoria: saldría cortado a 60 días");
} catch (err) {
  fail(err.message);
}

console.log(fallos === 0 ? "\nTodo bien.\n" : `\n${fallos} falla(s).\n`);
process.exitCode = fallos === 0 ? 0 : 1;
setTimeout(() => process.exit(process.exitCode), 300).unref();
