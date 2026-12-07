process.env.MERCADOPAGO_ACCESS_TOKEN = "TOKEN-DE-MENTIRAS";
process.env.NEXT_PUBLIC_SITE_URL = "https://www.norestecm.com";

const { crearOrden, DESCRIPCION_EN_LA_TARJETA, partirNombre, partirTelefono, industriaDe, describirProducto } =
  await import("../lib/mercadopago.js");

// Lo que se le cuenta a MercadoPago al cobrar, y por qué importa cada dato:
//
//   · El NOMBRE DEL NEGOCIO (`config.statement_descriptor`) es lo que la clienta lee en su
//     estado de cuenta. Sin él ve un cargo que no reconoce, y lo que hace entonces no es
//     hablarle al negocio: le reclama al banco. Un contracargo cuesta muchísimo más que
//     la comisión de la venta.
//   · QUIÉN COMPRA y QUÉ COMPRA alimentan el antifraude de MercadoPago. Entre menos sepa,
//     más pagos buenos rechaza — y un pago rechazado es una venta perdida de una clienta
//     que SÍ tenía dinero, de la que nadie se entera.
//
// Esta prueba no le habla a MercadoPago: le pone un `fetch` de mentiras a `crearOrden()` y
// revisa el paquete que iba a mandar. Corre sin tocar producción ni crear órdenes.
//
// Las rutas de los campos SÍ se verificaron contra la API real, porque la documentación no
// las cubre. Lo que contestó: acepta `payer.first_name`, `payer.last_name`, `payer.phone`,
// `items[].description`, `items[].category_id` y `items[].picture_url`. **`additional_info`
// existe pero no admite NADA adentro** —se probaron siete llaves, las siete devolvieron
// `additionalProperties not allowed`—, así que la fecha de registro de la clienta no se
// puede mandar por aquí y esa recomendación queda fuera de nuestro alcance.
//
// Uso: node scripts/prueba-orden-completa.mjs

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

let enviado = null;
globalThis.fetch = async (url, opciones) => {
  enviado = JSON.parse(opciones.body);
  return { ok: true, status: 201, json: async () => ({ id: "ORD-MENTIRAS", checkout_url: "https://x" }) };
};

await crearOrden({
  ventaId: "venta-123",
  items: [{
    title: "Vestido rojo",
    unit_price: 413,
    quantity: 1,
    description: "Vestido rojo de gasa",
    category_id: "fashion",
    picture_url: "https://www.norestecm.com/vestido.jpg",
  }],
  emailComprador: "clienta@ejemplo.com",
  totalEsperado: 413,
  comprador: { nombre: "Ana García López", telefono: "871 123 4567" },
});

const { config = {}, payer = {}, items: [item = {}] = [] } = enviado;

out.push("\n  El cargo le dice a la clienta quién se lo hizo");

// 1. El nombre va, y va donde MercadoPago lo pide.
if (config.statement_descriptor) ok(`el cargo se identifica como "${config.statement_descriptor}"`);
else fail("la orden sale sin nombre: a la clienta le aparece un cargo que no reconoce");

// 2. Trece caracteres. Más largo no se rechaza: se CORTA, y un nombre cortado a la mitad
//    se reconoce igual de mal que ninguno.
if (DESCRIPCION_EN_LA_TARJETA.length <= 13)
  ok(`cabe en el estado de cuenta (${DESCRIPCION_EN_LA_TARJETA.length} de 13 caracteres)`);
else fail(`"${DESCRIPCION_EN_LA_TARJETA}" son ${DESCRIPCION_EN_LA_TARJETA.length} caracteres: MercadoPago lo corta`);

if (/noreste/i.test(DESCRIPCION_EN_LA_TARJETA)) ok("y dice el nombre del negocio, no una abreviatura inventada");
else fail(`"${DESCRIPCION_EN_LA_TARJETA}" no se parece al nombre del negocio`);

out.push("\n  Quién compra");

if (payer.first_name === "Ana" && payer.last_name === "García López")
  ok('"Ana García López" se parte en nombre y apellido');
else fail(`se partió como ${JSON.stringify({ first_name: payer.first_name, last_name: payer.last_name })}`);

const tel = payer.phone || {};
if (tel.area_code === "871" && tel.number === "1234567")
  ok("el teléfono va con la lada aparte, aunque venga escrito con espacios");
else fail(`el teléfono salió como ${JSON.stringify(payer.phone)}`);

if (payer.email === "clienta@ejemplo.com") ok("y su correo sigue en su lugar");
else fail("se perdió el correo de la compradora");

// A quien escribió solo su nombre de pila no se le inventa un apellido, y un campo vacío
// no es "sin dato": MercadoPago lo valida igual y puede tumbar la orden entera.
const soloNombre = partirNombre("Ana");
if (soloNombre.first_name === "Ana" && !("last_name" in soloNombre))
  ok("a quien escribió solo su nombre no se le inventa un apellido");
else fail(`con "Ana" salió ${JSON.stringify(soloNombre)}`);

if (partirTelefono("871123") === null && partirTelefono("+52 871 123 4567")?.area_code === "871")
  ok("un teléfono incompleto no se manda partido mal; uno con lada de país sí se entiende");
else fail("el teléfono se está partiendo mal");

out.push("\n  Qué compra");

if (item.description === "Vestido rojo de gasa") ok("el item dice qué es lo que se está vendiendo");
else fail(`la descripción del item salió como ${JSON.stringify(item.description)}`);

if (item.category_id === "fashion") ok("y a qué industria pertenece");
else fail(`la categoría salió como ${JSON.stringify(item.category_id)}`);

if (item.picture_url) ok("y lleva la foto del producto");
else fail("el item va sin foto");

// Solo 44 de 429 productos traen descripción capturada. Para los demás se arma con lo que
// sí hay, en vez de mandar el campo vacío: para el antifraude vale lo mismo que no mandarlo.
const armada = describirProducto({ descripcion: "", nombre: "Blusa", variante: "NEGRA", categoria: "ROPA MUJER" });
if (armada === "Blusa · NEGRA · ROPA MUJER") ok(`sin descripción capturada se arma una: "${armada}"`);
else fail(`sin descripción capturada salió "${armada}"`);

// MercadoPago NO valida la categoría —se le mandó "ropa" y la aceptó—, así que mandar las
// nuestras tal cual sería ruido: su antifraude solo reconoce las suyas.
const traducciones = [["ROPA MUJER", "fashion"], ["MAKEUP", "beauty"], ["HOGAR", "home"], ["Lo que sea", "fashion"]];
const malas = traducciones.filter(([nuestra, suya]) => industriaDe(nuestra) !== suya);
if (malas.length === 0) ok("nuestras categorías se traducen a las de MercadoPago, y lo desconocido es boutique");
else fail("se tradujeron mal: " + JSON.stringify(malas));

out.push("\n  Lo que ya funcionaba");

const urls = config.online || {};
if (urls.success_url && urls.pending_url && urls.failure_url)
  ok("las tres URLs de retorno siguen en su lugar");
else fail("se perdió alguna URL de retorno: la clienta paga y no regresa a la tienda");

// Sin esto, MercadoPago deja a la clienta en su pantalla verde con un "Volver a Noreste"
// en letra chica que casi nadie ve: cierra la pestaña creyendo que terminó y nunca llega
// a su recibo, que es donde le decimos qué sigue.
if (urls.auto_return === "approved") ok("y al aprobarse el pago regresa sola a la tienda");
else fail(`auto_return salió como ${JSON.stringify(urls.auto_return)}`);

// "approved" y NO "all", a propósito: pagando en OXXO el resultado es *pendiente*, y esa
// pantalla es la que trae el código de barras para ir a pagar. Arrancársela la dejaría
// sin la ficha.
if (urls.auto_return !== "all") ok("pero no en los pendientes: quien paga en OXXO necesita su ficha");
else fail("con 'all' se le arranca a la clienta la pantalla del código de barras de OXXO");

if (enviado.external_reference === "venta-123") ok("y la orden sigue amarrada a su venta");
else fail("se perdió external_reference: el webhook no va a saber qué venta se pagó");

// Un campo vacío no es "sin dato". MercadoPago lo valida igual y puede rechazar la orden
// entera por un `picture_url: ""`, y entonces nadie puede pagar.
const vacios = [];
const buscarVacios = (o, ruta) => {
  for (const [k, v] of Object.entries(o || {})) {
    if (v === "" || v === null || v === undefined) vacios.push(`${ruta}.${k}`);
    else if (typeof v === "object" && !Array.isArray(v)) buscarVacios(v, `${ruta}.${k}`);
  }
};
buscarVacios(enviado, "orden");
(enviado.items || []).forEach((i, n) => buscarVacios(i, `orden.items[${n}]`));
if (vacios.length === 0) ok("y no va ni un campo vacío, que MercadoPago valida igual que uno lleno");
else fail("van campos vacíos: " + vacios.join(", "));

console.log("\nLo que se le cuenta a MercadoPago al cobrar" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
