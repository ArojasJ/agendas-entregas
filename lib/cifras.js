// Leer una cantidad que escribió —o pegó— una persona.
//
// `Number("$615.61")` no es 615.61: es NaN. Y el patrón `Number(x) || 0`, que está por
// todo el panel, convierte ese NaN en un CERO sin decir nada. El dueño copiaba el costo
// de su calculadora, que lo da con signo de pesos, lo pegaba en la variante, guardaba, y
// la pantalla le contestaba "Producto actualizado" mientras guardaba 0. Pasó ocho veces
// con las muñequeras Coach antes de que se viera la pantalla: el costo quedaba en cero y
// el inventario contaba esas piezas como ganancia completa.
//
// Un cero silencioso es lo peor que puede hacer un campo de dinero. Aquí una cifra que
// no se puede leer contesta `null`, y a quien la pida le toca decidir qué hacer —avisar,
// no guardar—, pero nunca confundirla con cero.

// Deja el texto en algo que Number() sí sabe leer, sin perder lo que la persona quiso
// decir: fuera el signo de pesos, los espacios (también el que no se parte, que llega
// pegado en los copiar y pegar) y las letras.
function normalizar(texto) {
  let t = String(texto ?? "");
  t = t.replace(/[$\s  ]/g, "");
  t = t.replace(/[^0-9.,-]/g, "");
  const menos = t.startsWith("-");
  t = t.replace(/-/g, "");

  // Con punto Y coma, manda el último: "1,290.00" son mil doscientos noventa, y
  // "1.290,00" también —así lo escribe media Europa y algún catálogo.
  const punto = t.lastIndexOf(".");
  const coma = t.lastIndexOf(",");
  if (punto >= 0 && coma >= 0) {
    t = coma > punto ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  } else {
    // Con una sola coma: si le siguen uno o dos dígitos hasta el final, es decimal
    // ("640,50"); si le siguen tres, es separador de millares ("1,290").
    t = t.replace(/,(\d{1,2})$/, ".$1").replace(/,/g, "");
  }

  // Más de un punto no es un número: se queda el primero como decimal.
  const partes = t.split(".");
  if (partes.length > 2) t = partes[0] + "." + partes.slice(1).join("");

  return (menos ? "-" : "") + t;
}

// Para usarse en cada tecla: limpia lo que se pega SIN estorbarle a quien escribe.
// Tiene que dejar pasar lo que va a medias —"615." mientras teclea los centavos—, así
// que no devuelve un número, devuelve el texto ya limpio para volverlo a pintar.
export function limpiarAlEscribir(texto) {
  return normalizar(texto);
}

// La cifra, o null si lo escrito no es una cantidad. NUNCA cero por no entender.
export function leerCifra(valor) {
  if (typeof valor === "number") return Number.isFinite(valor) ? valor : null;
  if (valor === null || valor === undefined) return null;
  const t = normalizar(valor);
  if (t === "" || t === "-" || t === "." || t === "-.") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

// Lo mismo para piezas: no hay medias blusas.
export function leerPiezas(valor) {
  const n = leerCifra(valor);
  return n === null ? null : Math.trunc(n);
}

// ¿Esto que escribió tiene algo adentro que no se pudo leer? Sirve para avisar en vez
// de guardar un cero: un campo vacío no es un error, pero "$abc" sí.
export function cifraIlegible(valor) {
  if (valor === null || valor === undefined) return false;
  if (String(valor).trim() === "") return false;
  return leerCifra(valor) === null;
}
