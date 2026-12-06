process.env.MERCADOPAGO_ACCESS_TOKEN = "TOKEN-DE-MENTIRAS";
process.env.NEXT_PUBLIC_SITE_URL = "https://www.norestecm.com";

const { crearOrden, DESCRIPCION_EN_LA_TARJETA } = await import("../lib/mercadopago.js");

// Lo que la clienta lee en su estado de cuenta cuando le llega el cargo. Sin esto ve un
// cobro que no reconoce, y lo que hace entonces no es hablarle al negocio: le reclama al
// banco. Un contracargo cuesta muchísimo más que la comisión de la venta, y MercadoPago
// lo cobra como requisito OBLIGATORIO de calidad (+12 puntos de 100).
//
// Esta prueba no le habla a MercadoPago: le pone un `fetch` de mentiras a `crearOrden()`
// y revisa el paquete que iba a mandar. Así corre sin tocar producción ni crear órdenes.
//
// Ya se verificó contra la API real que MercadoPago acepta `config.statement_descriptor`
// JUNTO con `config.online` —el ejemplo de la documentación enseña `config` con un solo
// campo— y que lo devuelve guardado tal cual, con el espacio incluido.
//
// Uso: node scripts/prueba-descriptor-tarjeta.mjs

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

let enviado = null;
globalThis.fetch = async (url, opciones) => {
  enviado = { url, body: JSON.parse(opciones.body) };
  return { ok: true, status: 201, json: async () => ({ id: "ORD-MENTIRAS", checkout_url: "https://x" }) };
};

await crearOrden({
  ventaId: "venta-123",
  items: [{ title: "Vestido", unit_price: 413, quantity: 1 }],
  emailComprador: "clienta@ejemplo.com",
  totalEsperado: 413,
});

const config = enviado.body.config || {};

// 1. Va, y va donde MercadoPago lo pide: config.statement_descriptor.
if (config.statement_descriptor) ok(`el cargo se identifica como "${config.statement_descriptor}"`);
else fail("la orden sale sin nombre: a la clienta le aparece un cargo que no reconoce");

// 2. Trece caracteres. Más largo MercadoPago no lo rechaza: lo CORTA, y un nombre cortado
//    a la mitad se reconoce igual de mal que ninguno.
if (DESCRIPCION_EN_LA_TARJETA.length <= 13)
  ok(`cabe en el estado de cuenta (${DESCRIPCION_EN_LA_TARJETA.length} de 13 caracteres)`);
else fail(`"${DESCRIPCION_EN_LA_TARJETA}" son ${DESCRIPCION_EN_LA_TARJETA.length} caracteres: MercadoPago lo va a cortar`);

// 3. Y no es un nombre cualquiera: tiene que decir quién le cobró.
if (/noreste/i.test(DESCRIPCION_EN_LA_TARJETA)) ok("y dice el nombre del negocio, no una abreviatura inventada");
else fail(`"${DESCRIPCION_EN_LA_TARJETA}" no se parece al nombre del negocio`);

// 4. Lo que ya funcionaba sigue ahí. El campo nuevo vive en el MISMO `config` que las URLs
//    de retorno, así que lo fácil era pisarlas y dejar a la clienta sin regreso a la tienda.
const urls = config.online || {};
if (urls.success_url && urls.pending_url && urls.failure_url)
  ok("y las tres URLs de retorno siguen en su lugar");
else fail("se perdió alguna URL de retorno: la clienta paga y no regresa a la tienda");

// 5. Lo demás que MercadoPago exige y ya cumplíamos, para que nadie lo borre sin darse cuenta.
if (enviado.body.external_reference === "venta-123") ok("la orden sigue amarrada a su venta");
else fail("se perdió external_reference: el webhook no va a saber qué venta se pagó");
if (enviado.body.payer?.email) ok("y sigue llevando el correo de la compradora");
else fail("se perdió el correo de la compradora");

console.log("\nEl cargo le dice a la clienta quién se lo hizo\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
