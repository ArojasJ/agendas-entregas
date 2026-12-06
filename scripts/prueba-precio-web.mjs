import { precioWeb, loQueLlega, precioAMostrar, COMISION_PORCENTAJE, COMISION_PORCENTAJE_MINIMA, COMISION_FIJA, IVA } from "../lib/precioWeb.js";
import { CHECKOUT_APARTADO, CHECKOUT_TIENDA } from "../lib/constants.js";

// El precio del sistema es el de Instagram: la clienta transfiere y llega completo. En
// la web no: MercadoPago se queda 3.49% + $4, más el IVA de los dos. Si el catálogo
// enseñara el precio del sistema, cada venta en línea llegaría mordida.
//
// La única regla que no se puede romper: **nunca puede llegar MENOS que el precio del
// sistema.** Un peso de menos por producto, en cientos de ventas, se come el margen sin
// que nadie se entere, y nadie va a revisar la resta venta por venta.
//
// Uso: node --import ./scripts/resolverDeLib.mjs scripts/prueba-precio-web.mjs

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

// 1. Lo prometido: un producto de $390 se cobra en $413.
if (precioWeb(390) === 413) ok("un producto de $390 sale en $413 en la web");
else fail(`$390 debía salir en $413 y salió en $${precioWeb(390)}`);

// 2. La regla de oro, sobre todos los precios que se usan en la tienda, Y con la
//    tarifa MÁS CARA del checkout: el efectivo. Calculando con la común (3.49%), una
//    clienta que pagara en OXXO dejaba 75 centavos menos que el precio de lista.
let cortos = 0, peorCorto = null, deMas = 0, peorDeMas = 0;
for (let base = 1; base <= 10000; base++) {
  const llega = loQueLlega(precioWeb(base));
  if (llega < base) { cortos++; if (!peorCorto) peorCorto = base; }
  const sobra = llega - base;
  if (sobra > peorDeMas) { peorDeMas = sobra; deMas = base; }
}
if (cortos === 0) ok("de $1 a $10,000 no hay UN solo precio al que llegue de menos, ni pagando en OXXO");
else fail(`${cortos} precios llegan cortos pagando en efectivo, el primero $${peorCorto}`);

// 2b. Y con la tarifa barata —tarjeta, SPEI, saldo— llega de más, nunca de menos.
let cortosBaratos = 0;
for (let base = 1; base <= 10000; base++) {
  if (loQueLlega(precioWeb(base), COMISION_PORCENTAJE_MINIMA) < base) cortosBaratos++;
}
if (cortosBaratos === 0) ok("y pagando con tarjeta, SPEI o saldo llega de más, nunca de menos");
else fail(`${cortosBaratos} precios llegan cortos con la tarifa barata`);
if (peorDeMas < 1) ok(`y de más nunca pasa de un peso (lo peor: $${peorDeMas.toFixed(2)} en un producto de $${deMas})`);
else fail(`en un producto de $${deMas} llegan $${peorDeMas.toFixed(2)} de más: se le cobra de más a la clienta`);

// 3. El redondeo siempre va hacia arriba, y a peso entero.
if (Number.isInteger(precioWeb(390)) && Number.isInteger(precioWeb(377.5)))
  ok("el precio de la web siempre es un peso entero, sin centavos");
else fail("salió un precio con centavos");

// 4. Lo que NO es un precio no se inventa. Un cero que se cuele al catálogo es un
//    producto regalado, y un NaN le pinta "$NaN" en la cara a la clienta.
const basura = [0, -5, null, undefined, "", "abc", NaN, "$390"];
const malos = basura.filter((x) => precioWeb(x) !== 0);
if (malos.length === 0) ok("un precio vacío, negativo o ilegible devuelve 0, no un número inventado");
else fail("devolvió precio para basura: " + JSON.stringify(malos));

// 5. En apartado no hay comisión que cubrir: la clienta transfiere y llega completo.
const prod = { price: 390, precio_web: 412 };
if (precioAMostrar(prod, CHECKOUT_APARTADO) === 390) ok("en modo apartado se enseña el precio del sistema ($390)");
else fail(`en apartado enseñó $${precioAMostrar(prod, CHECKOUT_APARTADO)}`);
if (precioAMostrar(prod, CHECKOUT_TIENDA) === 412) ok("en modo pago en línea se enseña el precio web que mandó la API ($412)");
else fail(`en tienda enseñó $${precioAMostrar(prod, CHECKOUT_TIENDA)}`);

// 6. Si la API no mandó el precio web, se calcula. Enseñar $390 y cobrar $412 en
//    MercadoPago sería justo el sobreprecio en el checkout que no se puede hacer.
if (precioAMostrar({ price: 390 }, CHECKOUT_TIENDA) === 413)
  ok("si falta el precio web, se calcula: nunca se enseña uno y se cobra otro");
else fail("sin precio_web enseñó el del sistema mientras el servidor cobraría el de la web");

// 7. La cuota fija va metida en CADA producto, y MercadoPago la cobra una sola vez por
//    operación. En una compra de varias piezas llega de más: está bien, es a favor,
//    pero hay que saber cuánto en vez de descubrirlo después.
const tres = 3 * precioWeb(390);
const lleganTres = loQueLlega(tres);
const sobra = lleganTres - 3 * 390;
out.push(`  --    comprando 3 piezas de $390: paga $${tres}, llegan $${lleganTres.toFixed(2)} (de más: $${sobra.toFixed(2)})`);
if (sobra >= 0 && sobra < 12) ok("en una compra de 3 piezas lo de más son unos pesos, y a favor del negocio");
else fail(`en 3 piezas la diferencia es $${sobra.toFixed(2)}`);

console.log(`\nEl precio de la web (${(COMISION_PORCENTAJE * 100).toFixed(2)}% + $${COMISION_FIJA} + ${IVA * 100}% IVA)\n` + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
