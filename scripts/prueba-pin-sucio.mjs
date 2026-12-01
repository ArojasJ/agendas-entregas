import {
  linkDeLaUbicacion,
  coordsEnElTexto,
  textoDeMaps,
  coordsDelLink,
} from "../lib/ruta/coordenadas.js";

// El campo del pin es texto libre y la gente pega ahí lo que Maps le dio, muchas veces
// con algo escrito alrededor. Hasta el 1 de diciembre cualquier cosa que no empezara con
// "http" se daba por inexistente y el lugar salía del texto que tecleó la clienta.
//
// A Paloma García eso la mandó a Ejido el Águila, 7.31 km de su casa: su campo decía
// "Cto. https://maps.app.goo.gl/pgAA4wS8QwR1XVEA9?g_st=ic" y `fetch()` truena con esa
// basura adelante. Google agarró la palabra "Paloma" de "Col: Paloma Maribel".
//
// Esta prueba no toca la red: cuida que el campo se sepa leer.

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 1. El caso de Paloma: el link bueno con texto pegado adelante.
const paloma = "Cto. https://maps.app.goo.gl/pgAA4wS8QwR1XVEA9?g_st=ic";
if (linkDeLaUbicacion(paloma) === "https://maps.app.goo.gl/pgAA4wS8QwR1XVEA9?g_st=ic")
  ok("un link con texto pegado adelante sigue siendo un link");
else fail("no se pudo sacar el link de " + JSON.stringify(paloma));

// 2. Texto pegado ATRÁS: el link no se puede llevar la cola o el fetch pide otra página.
if (linkDeLaUbicacion("https://maps.app.goo.gl/GUpzvCR4cVBcqgDW6 enfrente de aquí")
    === "https://maps.app.goo.gl/GUpzvCR4cVBcqgDW6")
  ok("el texto que va después del link no se lo lleva pegado");
else fail("el link se llevó la cola");

// 3. El carácter invisible que mete iOS al compartir ("‎Ubicación: https://…").
const conInvisible = "‎Ubicación: https://maps.google.com/?q=25.529173,-103.359917";
const sacado = linkDeLaUbicacion(conInvisible);
if (sacado === "https://maps.google.com/?q=25.529173,-103.359917")
  ok("un link con 'Ubicación:' y caracteres invisibles adelante se rescata");
else fail("no se rescató el link de iOS: " + sacado);
if (igual(coordsDelLink(sacado), { lat: 25.529173, lng: -103.359917 }))
  ok("y de ese link salen las coordenadas sin ir a internet");
else fail("no salieron las coordenadas del link de iOS");

// 4. Sin link y sin basura, el campo se devuelve tal cual.
if (linkDeLaUbicacion("C. del Sol 873") === null) ok("un campo sin link contesta que no hay link");
else fail("inventó un link donde no había");

// 5. Coordenadas pegadas a pelo: el dato más exacto que existe, y se tiraba.
if (igual(coordsEnElTexto("25.556585,-103.340775"), { lat: 25.556585, lng: -103.340775 }))
  ok("coordenadas pegadas sin espacio se leen");
else fail("no se leyeron las coordenadas pegadas");
if (igual(coordsEnElTexto("25.5494150, -103.4093320"), { lat: 25.549415, lng: -103.409332 }))
  ok("coordenadas pegadas con espacio se leen");
else fail("no se leyeron las coordenadas con espacio");

// 6. Coordenadas en grados, como las copia Maps del iPhone.
const dms = coordsEnElTexto("25°34'03.7\"N 103°26'47.0\"W");
if (dms && Math.abs(dms.lat - 25.5677) < 0.001 && Math.abs(dms.lng + 103.4464) < 0.001)
  ok("coordenadas en grados se convierten bien, y el oeste queda negativo");
else fail("los grados salieron mal: " + JSON.stringify(dms));

// 7. Lo que cae fuera de La Laguna no es un lugar nuestro: es ruido.
if (coordsEnElTexto("19.432608, -99.133209") === null)
  ok("unas coordenadas del Zócalo no se aceptan como entrega de La Laguna");
else fail("aceptó coordenadas de fuera de La Laguna");

// 8. La dirección canónica de Google le gana al texto tecleado.
if (textoDeMaps("C. Miriam 513, La Fuente, 27290 Torreón, Coah.")
    === "C. Miriam 513, La Fuente, 27290 Torreón, Coah.")
  ok("una dirección con código postal y estado se reconoce como de Maps");
else fail("no reconoció la dirección canónica");
if (textoDeMaps("GJV2+9FQ Torreón, Coahuila de Zaragoza"))
  ok("un código plus se reconoce como de Maps");
else fail("no reconoció el código plus");
if (textoDeMaps("75QRGFWP+MQ")) ok("un código plus global también");
else fail("no reconoció el código plus global");

// 9. Pero una referencia escrita a mano NO es una dirección: preguntarle a Google por
//    "Frente a secundaria" manda al repartidor a cualquier secundaria de Torreón.
if (textoDeMaps("Frente a secundaria") === null) ok("'Frente a secundaria' no se toma como dirección");
else fail("tomó una referencia a mano como dirección de Maps");
if (textoDeMaps("Soriana las rosas") === null) ok("'Soriana las rosas' tampoco");
else fail("tomó el nombre de una tienda como dirección de Maps");

// 10. Si hay link, el texto que lo rodea no se usa como dirección: es un pedazo suelto.
if (textoDeMaps(paloma) === null) ok("con link adentro, el campo no se usa como dirección suelta");
else fail("usó 'Cto.' como si fuera una dirección");

console.log("\nEl pin se lee aunque venga sucio\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
