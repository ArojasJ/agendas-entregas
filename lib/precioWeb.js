import { CHECKOUT_TIENDA } from "./constants";

// El precio del catálogo en línea NO es el del sistema.
//
// El precio del sistema es el de Instagram, donde la clienta transfiere y el dinero
// llega completo. Vender por la web cuesta: MercadoPago se queda un porcentaje, más una
// cuota fija, más el IVA de las dos. Si el catálogo enseñara el precio de Instagram,
// cada venta en línea llegaría mordida y el margen se iría en comisiones.
//
// Por eso la web tiene SU precio, calculado para que al banco llegue exactamente el
// precio de lista. Es precio por CANAL —como DiDi o Rappi—, no recargo por forma de
// pago: en la web ese es EL precio y lo paga igual quien use crédito, débito o
// transferencia. **Cobrar de más en el checkout por pagar con tarjeta es ilegal en
// México** (PROFECO, art. 7 Bis de la LFPC, multas desde $733). El día que alguien
// ofrezca "pásame transferencia y te lo dejo más barato" DENTRO del checkout web, deja
// de ser precio de canal y se vuelve justo eso.
//
// Y por lo mismo la venta se REGISTRA al precio del sistema, no al de la web: de los
// $474 que paga la clienta solo llegan $450, y contabilizar $474 inventaría un dinero
// que nunca entró. La diferencia no es ingreso ni gasto: nunca pasó por la cuenta.

// Tarifa de MercadoPago Checkout Pro de ESTA cuenta, verificada en su panel de Costos
// el 6 de diciembre de 2026. Si se cambia el plazo de acreditación (14 días 3.19%,
// 30 días 2.95%) se cambia AQUÍ y nada más.
//
// Es la tarifa MÁS CARA de las que acepta el checkout, no la más común. Casi todo cobra
// 3.49% al instante —crédito, débito, SPEI, saldo—, pero **efectivo (OXXO y depósitos)
// cobra 3.79% y tarda 3 días**. Calculando con 3.49%, una clienta que pagara en OXXO
// dejaba 75 centavos menos que el precio de lista, y eso no se nota en una venta: se
// nota a fin de año. Un peso de más en el catálogo cubre todas las formas de pago.
export const COMISION_PORCENTAJE = 0.0379;

// La barata, la de todo lo que no es efectivo. Solo para comprobar en las pruebas que
// por ese lado llega de más y no de menos.
export const COMISION_PORCENTAJE_MINIMA = 0.0349;
export const COMISION_FIJA = 4;
export const IVA = 0.16;

// De cada peso cobrado, esto sobrevive; y la cuota fija ya con su IVA.
const SE_QUEDA = 1 - COMISION_PORCENTAJE * (1 + IVA);
const FIJA_CON_IVA = COMISION_FIJA * (1 + IVA);

// Cuánto cobrar en línea para que lleguen `base` pesos.
//
// Se redondea HACIA ARRIBA al peso entero: quedarse corto por un centavo es cobrar el
// producto a menos de su precio, y un catálogo con centavos se ve mal.
//
// Ojo con la cuota fija: MercadoPago la cobra UNA VEZ por operación, pero aquí va
// metida en CADA producto, porque el precio se enseña por producto y el catálogo no
// sabe cuántas cosas va a llevar la clienta. En una compra de varios productos llegan
// unos $5 de más por cada producto extra. Siempre de más, nunca de menos: la cuenta
// está hecha para que el peor caso sea recibir el precio exacto.
export function precioWeb(base) {
  const n = Number(base);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.ceil((n + FIJA_CON_IVA) / SE_QUEDA);
}

// Lo que de verdad llega al banco por un cobro en línea, para poder comprobarlo.
export function loQueLlega(cobrado, porcentaje = COMISION_PORCENTAJE) {
  const n = Number(cobrado);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n - (n * porcentaje + COMISION_FIJA) * (1 + IVA);
}

// Qué precio enseñarle a la clienta. En modo apartado no hay comisión que cubrir
// —paga por transferencia y llega completo—, así que ahí se enseña el del sistema.
//
// El objeto trae los dos precios desde la API para que esto nunca dependa de cuándo
// cargó el ajuste del catálogo: si el modo llega tarde, el precio se recalcula al
// dibujar y no se queda uno viejo pegado en el carrito.
export function precioAMostrar(item, modo) {
  if (!item) return 0;
  if (modo !== CHECKOUT_TIENDA) return Number(item.price) || 0;
  return Number(item.precio_web) || precioWeb(item.price);
}
