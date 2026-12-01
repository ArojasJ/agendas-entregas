import { supabaseAdmin as supabase } from "@/lib/supabaseAdmin";
import { getPanelSession } from "@/lib/panelAuth";
import { TIPO_PARADA_PAQUETERIA } from "@/lib/constants";
import { geoAddress } from "@/lib/address";
import { ubicarParadas } from "@/lib/ruta/coordenadas";

export const dynamic = "force-dynamic";

// Las paradas de la ruta de un día, y nada más.
//
// La pantalla de ruta usaba /api/bookings, que baja TODAS las entregas de la historia
// —3,431 renglones, 2.6 MB— más blocked_days, bodega_extra_days, special_days y el
// cálculo de cupos, para que el celular se quedara con siete. En la calle, con datos
// móviles, eso son segundos de espera cada vez que el repartidor vuelve de Google
// Maps. Que es muchas veces al día.
//
// Aquí se piden solo las columnas que la pantalla pinta. Mandar `select("*")` traía
// campos que no se usan y encarecía cada regreso del mapa.

const CAMPOS = [
  "id", "type", "date", "delivery_status",
  "instagram", "fullName", "phone",
  "address", "city", "state", "postal_code", "notes",
  "products", "amount_due",
  "location_url", "lat", "lng",
  // El orden que trae el repartidor. Lo lee Ruta en vivo para numerar igual que él.
  "orden_ruta",
].join(", ");

export async function GET(req) {
  const session = getPanelSession(req);
  if (!session) return Response.json({ message: "No autorizado" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  // La fecha la manda el celular: es SU día, no el del servidor, que corre en UTC y a
  // partir de las 6 de la tarde ya está en el día siguiente.
  const fecha = searchParams.get("fecha");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || "")) {
    return Response.json({ message: "Falta la fecha" }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("bookings")
    .select(CAMPOS)
    .eq("date", fecha)
    .in("type", ["domicilio", TIPO_PARADA_PAQUETERIA])
    // Primero en el orden de la ruta; las que todavía no entran a una ruta ordenada
    // (orden_ruta NULL) caen al final, por hora de agendado. Así quien abra Ruta en
    // vivo ve la misma numeración que el repartidor sin tener que reordenar nada.
    .order("orden_ruta", { ascending: true, nullsFirst: false })
    .order("createdAt", { ascending: true });

  if (error) {
    console.error("Error al leer la ruta:", error);
    return Response.json({ message: "No se pudo cargar la ruta" }, { status: 500 });
  }

  return Response.json({ paradas: data || [] });
}

// POST: dónde queda cada parada, para poder pintarlas en el mapa.
//
// Se resuelve UNA vez y se guarda en bookings.lat/lng. Las columnas existían desde
// siempre y estaban vacías en las 318 entregas desde octubre, así que el mapa le
// mandaba a Google el texto de la dirección y Google adivinaba: de ahí el mapa a
// escala de todo el país que vio el repartidor, con los pines encimados.
//
// Guardarlo importa por dos razones: seguir el link corto de cada pin cuesta un viaje
// a Google por parada —con el repartidor mirando la pantalla— y cada búsqueda por
// texto se cobra. Una vez resuelto, abrir la ruta ya no pregunta nada.
export async function POST(req) {
  const session = getPanelSession(req);
  if (!session) return Response.json({ message: "No autorizado" }, { status: 401 });

  let ids;
  try {
    ({ ids } = await req.json());
  } catch {
    return Response.json({ message: "Cuerpo inválido" }, { status: 400 });
  }
  if (!Array.isArray(ids) || ids.length === 0) {
    return Response.json({ message: "Faltan las paradas" }, { status: 400 });
  }
  // Un día de ruta son unas pocas paradas; el tope es para que nadie use esto como
  // una manguera para geocodificar la base entera.
  if (ids.length > 60) {
    return Response.json({ message: "Demasiadas paradas de una vez" }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("bookings")
    .select("id, address, city, state, location_url, lat, lng")
    .in("id", ids);

  if (error) {
    console.error("Error al leer las paradas por ubicar:", error);
    return Response.json({ message: "No se pudieron leer las paradas" }, { status: 500 });
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
  const ubicadas = await ubicarParadas(
    (data || []).map((bk) => ({ ...bk, addressText: geoAddress(bk) })),
    apiKey
  );

  // Guardar lo recién resuelto. Que falle el guardado no arruina la ruta de hoy —el
  // mapa ya tiene sus coordenadas en la respuesta—, pero sí hay que gritarlo, porque
  // significa que mañana se vuelve a preguntar y a pagar.
  for (const u of ubicadas) {
    if (!u.nueva || u.lat == null) continue;
    const { error: errGuardar } = await supabase
      .from("bookings")
      .update({ lat: u.lat, lng: u.lng })
      .eq("id", u.id);
    if (errGuardar) console.error("No se pudo guardar la ubicación de " + u.id + ":", errGuardar);
  }

  return Response.json({
    ubicaciones: ubicadas.map(({ id, lat, lng, fuente }) => ({ id, lat, lng, fuente })),
  });
}

// PATCH: en qué orden va la ruta de hoy.
//
// El orden vivía en el localStorage del celular del repartidor, o sea en ningún lado
// al que el panel pudiera asomarse: el dueño veía la parada 1 en Gómez mientras él
// llevaba esa misma como la 7. Ver migrations/2026-12-01-el-orden-de-la-ruta-se-guarda.sql.
//
// Manda el celular, siempre. Esta pantalla la abre quien va manejando, y si él movió
// una parada con las flechas es porque sabe algo que el optimizador no —una calle
// cerrada, una clienta que no llega hasta las 6—. El panel solo mira.
export async function PATCH(req) {
  const session = getPanelSession(req);
  if (!session) return Response.json({ message: "No autorizado" }, { status: 401 });

  let fecha, ids;
  try {
    ({ fecha, ids } = await req.json());
  } catch {
    return Response.json({ message: "Cuerpo inválido" }, { status: 400 });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || "")) {
    return Response.json({ message: "Falta la fecha" }, { status: 400 });
  }
  if (!Array.isArray(ids) || ids.length === 0) {
    return Response.json({ message: "Faltan las paradas" }, { status: 400 });
  }
  if (ids.length > 60) {
    return Response.json({ message: "Demasiadas paradas de una vez" }, { status: 400 });
  }

  // El número solo significa algo dentro de su día: se escribe acotado a `date` para
  // que un id de otro día —o pegado a mano— no pueda renumerar una ruta que no es suya.
  const escrituras = ids.map((id, i) =>
    supabase.from("bookings").update({ orden_ruta: i + 1 }).eq("id", id).eq("date", fecha)
  );
  const resultados = await Promise.all(escrituras);
  const fallo = resultados.find((r) => r.error);
  if (fallo) {
    console.error("No se pudo guardar el orden de la ruta:", fallo.error);
    return Response.json({ message: "No se pudo guardar el orden" }, { status: 500 });
  }

  // Lo que ya no va en la ruta pierde su número. Si no, una parada que se quitó se
  // queda con el 3 pegado y el panel la sigue dibujando en medio del recorrido.
  const { error: errLimpiar } = await supabase
    .from("bookings")
    .update({ orden_ruta: null })
    .eq("date", fecha)
    .not("orden_ruta", "is", null)
    .not("id", "in", `(${ids.join(",")})`);
  if (errLimpiar) console.error("No se pudo limpiar el orden viejo:", errLimpiar);

  return Response.json({ ok: true, guardadas: ids.length });
}
