import { leerCifra, leerPiezas, limpiarAlEscribir, cifraIlegible } from "../lib/cifras.js";

// El 3 de diciembre el dueño pegó "$615.61" en el costo de una variante. El sistema
// contestó "Producto actualizado" y guardó CERO, porque Number("$615.61") es NaN y el
// código hacía `Number(x) || 0`. Lo hizo varias veces, con las muñequeras Coach y con un
// producto nuevo, y cada vez el inventario contó esas piezas como ganancia completa.
//
// Esta prueba fija lo que una cifra escrita por una persona tiene que saber aguantar.

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };
const vale = (entrada, esperado, nota) => {
  const r = leerCifra(entrada);
  if (r === esperado) ok(`${JSON.stringify(entrada)} -> ${esperado}${nota ? "  (" + nota + ")" : ""}`);
  else fail(`${JSON.stringify(entrada)} dio ${r} y debía dar ${esperado}`);
};

// 1. El caso que costó el inventario: copiado de la calculadora, con signo de pesos.
vale("$615.61", 615.61, "lo que pegó el dueño");
vale("$640", 640);
vale("$1,290.00", 1290, "con millares y centavos");
vale("1,290", 1290, "la coma de millares no es decimal");

// 2. Lo de siempre, que no se puede romper.
vale("640", 640);
vale("640.00", 640);
vale("0", 0, "un cero escrito a propósito SÍ es cero");
vale(615.61, 615.61, "si ya venía como número, pasa igual");

// 3. Basura que llega pegada en un copiar y pegar.
vale("  $ 615.61  ", 615.61, "con espacios de sobra");
vale("615.61 MXN", 615.61, "con la moneda escrita");
vale(" $640 ", 640, "con el espacio que no se parte, el que mete Excel");

// 4. La coma como decimal, que también se usa.
vale("640,50", 640.5, "coma decimal");
vale("1.290,00", 1290, "al revés: punto de millares y coma decimal");

// 5. Lo que NO es una cifra contesta null, nunca cero. Esta es la regla de la casa.
const nulos = ["", "   ", "abc", "$", ".", "-", "s/c", "por definir"];
for (const n of nulos) {
  if (leerCifra(n) === null) ok(`${JSON.stringify(n)} -> null, no 0`);
  else fail(`${JSON.stringify(n)} dio ${leerCifra(n)} en vez de null`);
}

// 6. Y se sabe distinguir "no escribió nada" de "escribió algo ilegible".
if (cifraIlegible("") === false) ok("un campo vacío no es un error");
else fail("marcó como error un campo vacío");
if (cifraIlegible("$abc") === true) ok("'$abc' sí se marca como ilegible");
else fail("no marcó '$abc' como ilegible");
if (cifraIlegible("$615.61") === false) ok("'$615.61' ya NO es ilegible");
else fail("sigue sin poder leer '$615.61'");

// 7. Piezas: no hay medias blusas.
if (leerPiezas("3") === 3) ok("3 piezas son 3");
else fail("leerPiezas('3') dio " + leerPiezas("3"));
if (leerPiezas("2.7") === 2) ok("2.7 piezas se quedan en 2");
else fail("leerPiezas('2.7') dio " + leerPiezas("2.7"));
if (leerPiezas("abc") === null) ok("unas piezas ilegibles son null, no 0");
else fail("leerPiezas('abc') dio " + leerPiezas("abc"));

// 8. Mientras teclea no se le puede estorbar: el punto a medias se respeta.
const escribiendo = [
  ["$615.61", "615.61"],
  ["615.", "615.", "va a medias, no se le quita el punto"],
  ["6", "6"],
  ["$", ""],
  ["1,290.0", "1290.0"],
  ["abc", ""],
];
for (const [entra, sale, nota] of escribiendo) {
  const r = limpiarAlEscribir(entra);
  if (r === sale) ok(`al escribir ${JSON.stringify(entra)} queda ${JSON.stringify(sale)}${nota ? "  (" + nota + ")" : ""}`);
  else fail(`al escribir ${JSON.stringify(entra)} quedó ${JSON.stringify(r)} y debía quedar ${JSON.stringify(sale)}`);
}

console.log("\nUna cifra escrita por una persona\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
