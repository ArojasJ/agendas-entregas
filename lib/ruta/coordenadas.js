// Dónde queda cada parada, de verdad.
//
// Esto ya existía a medias dentro de /api/optimize-route: seguía el link del pin que
// manda la clienta, le sacaba las coordenadas, armaba la ruta... y las tiraba. El mapa
// de la ruta, mientras tanto, le mandaba a Google el TEXTO de la dirección —"Cto bosque
// de leopardo, Parajes del bosque 1, Torreón"— y Google adivinaba. Cuando no le entendía
// aterrizaba en el centro del país, y el mapa del repartidor salía a escala continental
// con los pines encimados.
//
// Las columnas `bookings.lat` y `bookings.lng` existen desde siempre y estaban vacías en
// las 318 entregas desde octubre. `geoAddress()` en lib/address.js YA las prefiere si
// están. Nadie conectó las dos cosas. Esto las conecta: se resuelve una vez, se guarda,
// y de ahí en adelante el mapa es instantáneo y no hay nada que adivinar.

// La Comarca Lagunera, con holgura. Sirve para cachar la respuesta de relleno de Google:
// cuando no entiende una dirección contesta el centroide del país (23.63, -102.55), y ese
// solo punto basta para que el mapa se abra hasta Los Ángeles.
const CAJA = { norte: 26.4, sur: 24.6, este: -102.6, oeste: -104.4 };

export function esDeLaLaguna(lat, lng) {
  return lat <= CAJA.norte && lat >= CAJA.sur && lng <= CAJA.este && lng >= CAJA.oeste;
}

// El campo del pin casi nunca viene limpio. La gente pega lo que Maps le dio y a veces
// le escribe algo alrededor: "Cto. https://maps.app.goo.gl/…", "Ubicación: https://…".
// `fetch()` con esa basura adelante no falla suave: truena con "Failed to parse URL", el
// catch de seguirElLink contestaba null y el pin se perdía ENTERO — el lugar terminaba
// saliendo del texto que tecleó la clienta. Así Paloma García acabó en Ejido el Águila el
// 1 de diciembre, a 7.3 km de su casa, porque Google agarró la palabra "Paloma" de
// "Col: Paloma Maribel". Su link traía el lugar bien; nada más tenía "Cto. " adelante.
export function linkDeLaUbicacion(valor) {
  const m = String(valor || "").match(/https?:\/\/[^\s"'<>]+/);
  return m ? m[0] : null;
}

// A veces no hay link: la clienta copió las coordenadas y las pegó tal cual, en decimal
// o en grados. Son el dato más exacto que existe y hasta hoy se tiraban enteras.
const DECIMALES = /(-?\d{1,3}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/;
const GRADOS = /(\d{1,3})°(\d{1,2})'([\d.]+)"([NS])[\s,]*(\d{1,3})°(\d{1,2})'([\d.]+)"([EWO])/i;

export function coordsEnElTexto(valor) {
  const t = String(valor || "");
  const d = t.match(DECIMALES);
  if (d) {
    const lat = Number(d[1]), lng = Number(d[2]);
    if (esDeLaLaguna(lat, lng)) return { lat, lng };
  }
  const g = t.match(GRADOS);
  if (g) {
    const aDecimal = (gr, mi, se, hemi) =>
      (/[SWO]/i.test(hemi) ? -1 : 1) * (Number(gr) + Number(mi) / 60 + Number(se) / 3600);
    const lat = aDecimal(g[1], g[2], g[3], g[4]);
    const lng = aDecimal(g[5], g[6], g[7], g[8]);
    if (esDeLaLaguna(lat, lng)) return { lat, lng };
  }
  return null;
}

// Y a veces lo pegado no es link ni coordenadas, sino lo que Maps ESCRIBIÓ: el código
// plus ("GJV2+9FQ Torreón") o la dirección canónica con código postal y estado
// ("C. Miriam 513, La Fuente, 27290 Torreón, Coah."). Eso le gana al texto que tecleó la
// clienta, porque lo redactó Google. Solo se acepta con una de esas dos marcas: un
// "Frente a secundaria" pegado en ese mismo campo no ubica a nadie.
const CODIGO_PLUS = /\b[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}\b/;
const CODIGO_POSTAL = /\b\d{5}\b/;
const ESTADO = /\b(Coah|Coahuila|Dgo|Durango)\b/i;

export function textoDeMaps(valor) {
  const t = String(valor || "").trim();
  if (!t || /https?:\/\//.test(t)) return null;
  if (CODIGO_PLUS.test(t)) return t;
  if (CODIGO_POSTAL.test(t) && ESTADO.test(t)) return t;
  return null;
}

// Un link de Maps trae las coordenadas de dos formas. `!3d...!4d...` es el lugar mismo;
// `@...` es nada más el centro de la vista, que puede venir corrido. Se prefiere el primero.
export function coordsDelLink(url) {
  if (!url) return null;
  const patrones = [
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
    /[?&]q=(-?\d+\.\d+),\s*(-?\d+\.\d+)/,
    /[?&]destination=(-?\d+\.\d+),\s*(-?\d+\.\d+)/,
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,
  ];
  for (const p of patrones) {
    const m = url.match(p);
    if (m) {
      const lat = Number(m[1]), lng = Number(m[2]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
    }
  }
  return null;
}

// No todo link trae coordenadas. Cuando la clienta comparte un NEGOCIO en vez de soltar
// un pin, el link largo queda así:
//
//   /maps/place/Alumitec,+Av+Mina+746,+Zona+Centro,+35000+Gómez+Palacio,+Dgo./data=!4m2!…
//
// Ni `!3d!4d` ni `@lat,lng`: solo el nombre. Pero ese nombre es la dirección CANÓNICA de
// Google, que vale muchísimo más que lo que la clienta tecleó al agendar. Sacarlo y
// preguntarle a Google por él da el lugar exacto.
export function nombreDelLink(urlLarga) {
  if (!urlLarga) return null;
  const place = String(urlLarga).match(/\/maps\/place\/([^/@?]+)/);
  if (place) {
    const t = decodeURIComponent(place[1].replace(/\+/g, " ")).trim();
    if (t && !/^-?\d+\.\d+\s*,/.test(t)) return t;
  }
  // `?q=` a veces trae texto en vez de coordenadas; las coordenadas ya las vio coordsDelLink.
  const q = String(urlLarga).match(/[?&]q=([^&]+)/);
  if (q) {
    const t = decodeURIComponent(q[1].replace(/\+/g, " ")).trim();
    if (t && !/^-?\d+\.\d+\s*,/.test(t)) return t;
  }
  return null;
}

// Los links que manda la clienta casi siempre son cortos (maps.app.goo.gl/xxxx): hay que
// seguir el brinco para ver la dirección larga, que sí trae las coordenadas. Se le pone
// tiempo límite porque esto corre con el repartidor esperando en la pantalla.
//
// Devuelve `{ coords }` cuando el link trae el lugar, o `{ nombre }` cuando solo trae la
// dirección canónica de Google. Antes, cuando no había coordenadas, esto contestaba null
// y el lugar terminaba saliendo del texto que tecleó la clienta: así @Ferisra30 —el
// taller Alumitec, en Gómez Palacio— acabó a 5.5 km de donde es, en una calle del mismo
// nombre en Torreón, y la ruta del día se armó alrededor de ese punto falso.
async function seguirElLink(url, ms = 6000) {
  const corta = AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
  try {
    const r = await fetch(url, { redirect: "follow", signal: corta });
    const cuerpo = await r.text().catch(() => "");
    const coords = coordsDelLink(r.url) || coordsDelLink(cuerpo);
    if (coords) return { coords };
    return { nombre: nombreDelLink(r.url) };
  } catch {
    return null;
  }
}

// Sin pin solo queda preguntarle a Google por el texto, pero acotado a La Laguna: sin el
// `bounds` manda a la clienta de la calle Madero a cualquiera de las doscientas Maderos
// que hay en el país.
async function preguntarPorElTexto(texto, apiKey, ms = 6000) {
  if (!texto || !apiKey) return null;
  const url =
    "https://maps.googleapis.com/maps/api/geocode/json" +
    `?address=${encodeURIComponent(texto)}` +
    `&bounds=${CAJA.sur},${CAJA.oeste}|${CAJA.norte},${CAJA.este}` +
    "&components=country:MX&language=es" +
    `&key=${apiKey}`;
  const corta = AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
  try {
    const r = await fetch(url, { signal: corta });
    const data = await r.json();
    if (data.status !== "OK" || !data.results?.length) return null;
    const p = data.results[0].geometry?.location;
    if (!p) return null;
    // Aquí es donde se cacha el centroide del país: fuera de la caja, no sirve.
    if (!esDeLaLaguna(p.lat, p.lng)) return null;
    return { lat: p.lat, lng: p.lng };
  } catch {
    return null;
  }
}

// Una parada. Devuelve de dónde salió el dato para poder decirlo en pantalla y para
// saber qué tan confiable es: el pin de la clienta le gana siempre al texto.
export async function ubicarParada(bk, apiKey) {
  if (bk.lat != null && bk.lng != null) {
    return { id: bk.id, lat: Number(bk.lat), lng: Number(bk.lng), fuente: "guardada", nueva: false };
  }

  // El link se saca del campo, no se usa el campo a pelo: va con texto pegado seguido.
  const link = linkDeLaUbicacion(bk.location_url);

  const directo = coordsDelLink(link) || coordsEnElTexto(bk.location_url);
  if (directo) return { id: bk.id, ...directo, fuente: "pin", nueva: true };

  if (link) {
    const seguido = await seguirElLink(link);
    if (seguido?.coords) return { id: bk.id, ...seguido.coords, fuente: "pin", nueva: true };
    // El link no traía el punto, pero sí el nombre con el que Google conoce el lugar.
    // Eso le gana al texto tecleado: es la dirección que Google mismo escribió.
    if (seguido?.nombre) {
      const porNombre = await preguntarPorElTexto(seguido.nombre, apiKey);
      if (porNombre) return { id: bk.id, ...porNombre, fuente: "pin", nueva: true };
    }
  }

  // Sin link, pero el campo trae lo que Maps escribió: eso sigue siendo del pin.
  const deMaps = textoDeMaps(bk.location_url);
  if (deMaps) {
    const porMaps = await preguntarPorElTexto(deMaps, apiKey);
    if (porMaps) return { id: bk.id, ...porMaps, fuente: "pin", nueva: true };
  }

  const porTexto = await preguntarPorElTexto(bk.addressText, apiKey);
  if (porTexto) return { id: bk.id, ...porTexto, fuente: "direccion", nueva: true };

  return { id: bk.id, lat: null, lng: null, fuente: "ninguna", nueva: false };
}

export async function ubicarParadas(bookings, apiKey) {
  return Promise.all(bookings.map((bk) => ubicarParada(bk, apiKey)));
}
