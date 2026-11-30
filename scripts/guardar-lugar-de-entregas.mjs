import { Client } from "pg";
import { ubicarParada } from "../lib/ruta/coordenadas.js";
import { geoAddress } from "../lib/address.js";

// Dejar guardado el lugar de las entregas que YA están agendadas.
//
// El código nuevo las resuelve solo, la primera vez que alguien abre la ruta. Pero esa
// primera vez es el repartidor, en la calle, con el celular: seguir el link corto de
// cada pin es un viaje a Google por parada. Corriendo esto antes, el mapa abre
// instantáneo y con los pines donde van.
//
// Sin banderas solo llena lo que está VACÍO. Correrlo dos veces no hace nada la segunda.
//
// Con --revisar también vuelve a preguntarle al pin de la clienta por las que YA tienen
// lugar, y avisa de las que no coinciden. Hace falta porque un lugar mal guardado no se
// arregla solo: @Ferisra30 —el taller Alumitec, en Gómez Palacio— quedó a 5.5 km de
// donde es, en una calle del mismo nombre en Torreón, y con ese punto falso se armó la
// ruta del 30 de noviembre: mandaba al repartidor a Torreón primero y luego de regreso.

const APLICAR = process.argv.includes("--aplicar");
const REVISAR = process.argv.includes("--revisar");
// Cuánto desfase se tolera antes de dar el lugar guardado por malo.
const TOLERANCIA_M = 400;
// `::date` llega como Date de JavaScript: String() daria "Fri Nov 27 ...".
const dia = (d) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY;

const metros = (a, b) => {
  const R = 6371000, r = (d) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
};

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

const hoy = new Date().toISOString().slice(0, 10);
const filtro = REVISAR
  ? "" // todas las agendadas, tengan o no lugar
  : "and (lat is null or lng is null)";
const { rows } = await db.query(
  `select id, date, type, instagram, "fullName", address, city, state, location_url, lat, lng
     from bookings
    where date >= $1
      and type in ('domicilio','parada_paqueteria')
      ${filtro}
    order by date, "createdAt"`, [hoy]);

console.log(`Entregas agendadas de hoy (${hoy}) en adelante: ${rows.length}` +
  (REVISAR ? "  [revisando también las que ya tienen lugar]" : "  [solo las que no tienen lugar]") + "\n");
if (!rows.length) { await db.end(); process.exit(0); }

const cuenta = { pin: 0, direccion: 0, ninguna: 0, guardada: 0 };
const corregir = [];

for (const bk of rows) {
  const quien = bk.instagram ? "@" + String(bk.instagram).replace(/^@/, "") : bk.fullName;
  const textoDir = geoAddress({ ...bk, lat: null, lng: null });
  const teniaLugar = bk.lat != null && bk.lng != null;

  // En modo revisar se pregunta de cero, ignorando lo guardado, para poder compararlo.
  const u = await ubicarParada(
    REVISAR ? { id: bk.id, location_url: bk.location_url, addressText: textoDir }
            : { ...bk, addressText: textoDir },
    apiKey);

  cuenta[u.fuente] = (cuenta[u.fuente] || 0) + 1;
  const donde = u.lat != null ? `${u.lat.toFixed(5)}, ${u.lng.toFixed(5)}` : "— no se pudo ubicar";
  let nota = "";

  if (REVISAR && teniaLugar && u.lat != null) {
    const d = metros({ lat: Number(bk.lat), lng: Number(bk.lng) }, u);
    if (d > TOLERANCIA_M) {
      nota = `   <<< MAL por ${(d / 1000).toFixed(2)} km — guardado: ${Number(bk.lat).toFixed(5)}, ${Number(bk.lng).toFixed(5)}`;
      corregir.push({ bk, u, d });
    } else {
      nota = "   (coincide)";
    }
  }

  console.log(`${dia(bk.date)}  ${String(quien).padEnd(22).slice(0, 22)}  ${u.fuente.padEnd(10)}  ${donde}${nota}`);

  // Escribir: en modo normal solo lo vacío; en modo revisar, además lo que no coincide.
  const hayQueEscribir = u.lat != null && (!teniaLugar || (REVISAR && nota.includes("MAL")));
  if (APLICAR && hayQueEscribir) {
    await db.query("update bookings set lat=$1, lng=$2 where id=$3", [u.lat, u.lng, bk.id]);
  }
}

console.log(`\nDel pin de la clienta: ${cuenta.pin || 0}   Por la dirección: ${cuenta.direccion || 0}   Sin ubicar: ${cuenta.ninguna || 0}`);
if (REVISAR) {
  console.log(`Con el lugar equivocado por más de ${TOLERANCIA_M} m: ${corregir.length}`);
  for (const c of corregir) {
    const quien = c.bk.instagram ? "@" + String(c.bk.instagram).replace(/^@/, "") : c.bk.fullName;
    console.log(`   ${quien} — ${(c.d / 1000).toFixed(2)} km`);
  }
}
console.log(APLICAR ? "\nGuardado." : "\nNada escrito. Agrega --aplicar para guardarlo.");
await db.end();
