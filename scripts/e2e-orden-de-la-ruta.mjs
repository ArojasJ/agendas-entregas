import { Client } from "pg";
import { tokenDePrueba } from "./tokenDePrueba.mjs";
import { isoDePrueba } from "./fechaDePrueba.mjs";

// El orden de la ruta tiene que verse igual en el celular del repartidor y en el panel.
//
// Vivía en el localStorage del celular, o sea en ningún lado al que el panel pudiera
// asomarse: el dueño veía la parada 1 en Gómez Palacio mientras el repartidor llevaba
// esa misma como la 7. Ver migrations/2026-12-01-el-orden-de-la-ruta-se-guarda.sql.
//
// Esta prueba cuida el camino completo del dato: que el PATCH lo guarde, que respete el
// día, que una parada que se sale de la ruta pierda su número, y que la pantalla lo
// devuelva YA ORDENADO para que el panel no tenga que adivinar nada.
//
// Las entregas de prueba se agendan a 400 días: una prueba anterior usó la fecha de hoy
// y le movió la ruta a la repartidora que estaba trabajando.

const BASE = process.env.BASE_URL || "http://localhost:3000";
const FECHA = isoDePrueba();
const ETIQUETA = "PRUEBA_ORDEN";
const TOKEN = tokenDePrueba();

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const creadas = [];

const pedirRuta = async () => {
  const r = await fetch(`${BASE}/api/panel/ruta?fecha=${FECHA}`, { headers: { "x-panel-token": TOKEN } });
  if (!r.ok) throw new Error("GET /api/panel/ruta devolvió " + r.status);
  return (await r.json()).paradas || [];
};

const guardarOrden = (ids, fecha = FECHA) =>
  fetch(`${BASE}/api/panel/ruta`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "x-panel-token": TOKEN },
    body: JSON.stringify({ fecha, ids }),
  });

try {
  // Tres paradas en La Laguna, con su lugar ya guardado.
  const puntos = [
    { quien: "orden_una", lat: 25.5389, lng: -103.4498 },
    { quien: "orden_dos", lat: 25.6055, lng: -103.4926 },
    { quien: "orden_tres", lat: 25.5464, lng: -103.4098 },
  ];
  for (const p of puntos) {
    const { rows } = await db.query(
      `insert into bookings (type, date, instagram, "fullName", phone, address, city, state,
                             delivery_status, products, lat, lng)
       values ('domicilio', $1, $2, $3, '8711234567', $4, 'Torreón', 'Coahuila',
               'pendiente', $5, $6, $7)
       returning id`,
      [FECHA, p.quien, ETIQUETA + " " + p.quien, "Calle de prueba 1", ETIQUETA, p.lat, p.lng]
    );
    creadas.push(rows[0].id);
  }
  ok(`se agendaron 3 paradas de prueba el ${FECHA} (400 días adelante, no la de hoy)`);

  // 1. Sin optimizar, nadie tiene número: la pantalla NO debe inventarlos.
  const crudas = await pedirRuta();
  const mias = crudas.filter((b) => creadas.includes(b.id));
  if (mias.length === 3) ok("la pantalla devuelve las 3 paradas del día");
  else fail(`la pantalla devolvió ${mias.length} de 3 paradas`);
  if (mias.every((b) => b.orden_ruta == null)) ok("sin optimizar, ninguna trae número inventado");
  else fail("alguna trae número sin que nadie haya optimizado");

  // 2. El repartidor optimiza: el orden se guarda al revés de como se agendaron.
  const alReves = [...creadas].reverse();
  const r1 = await guardarOrden(alReves);
  if (r1.ok) ok("el celular pudo guardar el orden");
  else fail("el PATCH devolvió " + r1.status);

  const conOrden = (await pedirRuta()).filter((b) => creadas.includes(b.id));
  const comoLlegan = conOrden.map((b) => b.id);
  if (JSON.stringify(comoLlegan) === JSON.stringify(alReves)) ok("la pantalla las devuelve YA en el orden del repartidor");
  else fail("llegan en otro orden que el que guardó el repartidor");
  if (JSON.stringify(conOrden.map((b) => b.orden_ruta)) === "[1,2,3]") ok("quedan numeradas 1, 2, 3");
  else fail("los números quedaron " + JSON.stringify(conOrden.map((b) => b.orden_ruta)));

  // 3. Mueve una parada con las flechas: el panel tiene que seguirlo.
  const movido = [alReves[1], alReves[0], alReves[2]];
  await guardarOrden(movido);
  const trasMover = (await pedirRuta()).filter((b) => creadas.includes(b.id)).map((b) => b.id);
  if (JSON.stringify(trasMover) === JSON.stringify(movido)) ok("si mueve una parada a mano, el panel la sigue");
  else fail("mover una parada a mano no se reflejó");

  // 4. Una parada que se sale de la ruta pierde su número; si no, el panel la sigue
  //    dibujando en medio del recorrido.
  await guardarOrden([movido[0], movido[1]]);
  const { rows: huerfana } = await db.query("select orden_ruta from bookings where id=$1", [movido[2]]);
  if (huerfana[0].orden_ruta === null) ok("la parada que sale de la ruta pierde su número");
  else fail("la parada que salió se quedó con el número " + huerfana[0].orden_ruta);

  // 5. Un id de OTRO día no puede renumerar una ruta que no es suya.
  const otroDia = "2099-01-01";
  await guardarOrden([movido[0]], otroDia);
  const { rows: intacta } = await db.query("select orden_ruta from bookings where id=$1", [movido[0]]);
  if (intacta[0].orden_ruta === 1) ok("un id de otro día no renumera esta ruta");
  else fail("se renumeró una parada desde otra fecha: quedó en " + intacta[0].orden_ruta);

  // 6. Sin sesión no se toca nada.
  const sinToken = await fetch(`${BASE}/api/panel/ruta`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fecha: FECHA, ids: creadas }),
  });
  if (sinToken.status === 401) ok("sin sesión, el orden no se puede escribir");
  else fail("sin token el PATCH devolvió " + sinToken.status);
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (creadas.length) {
    await db.query("delete from bookings where id = any($1::uuid[])", [creadas]);
    out.push("  --    se borraron las " + creadas.length + " paradas de prueba");
  }
  await db.end();
}

console.log("\nEl orden de la ruta se guarda\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
