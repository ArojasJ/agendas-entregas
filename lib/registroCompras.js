// La cuenta que hoy se hace con una calculadora aparte.
//
// El dueño lee el precio de la etiqueta en dólares, le suma el tax y lo multiplica por lo
// que costó el dólar en ESA vuelta. Eso da el costo real en pesos:
//
//     $20 USD × 1.08 × 19.50 = $421.20
//
// Vive aquí y no dentro de la pantalla por dos razones. La primera es que la misma cuenta
// la hacen el navegador —para enseñarla mientras se teclea— y el servidor —para guardarla—,
// y dos copias de una fórmula de dinero terminan dando números distintos. La segunda es la
// de `lib/faltaGuardar.js`: lo usa una pantalla del navegador, así que no puede importar
// `supabaseAdmin` sin arrastrar la llave de servicio al paquete que descarga el cliente.

import { leerCifra, leerPiezas } from "./cifras.js";

// El tax de Estados Unidos. Hoy es fijo; el día que cambie por tienda o por estado, se
// guarda por renglón en vez de por vuelta.
export const TAX = 0.08;

// Lo que cuesta UNA pieza en pesos. Devuelve null —nunca cero— si algo no se pudo leer,
// porque un cero aquí entra al inventario como ganancia completa. Ver `lib/cifras.js`.
export function costoEnPesos({ usd, tipoCambio, tax = TAX }) {
  const d = leerCifra(usd);
  const tc = leerCifra(tipoCambio);
  const t = leerCifra(tax);
  if (d === null || tc === null || t === null) return null;
  if (d < 0 || tc <= 0 || t < 0) return null;
  // Al centavo: es lo que se guarda como costo del producto.
  return Math.round(d * (1 + t) * tc * 100) / 100;
}

// Lo que cuesta UNA pieza en dólares, con el tax ya adentro. Es el número que se compara
// contra los tickets: un ticket americano YA trae el tax sumado, y el precio de la
// etiqueta no. Compararlos sin esto es comparar dos cosas distintas.
export function costoEnDolares({ usd, tax = TAX }) {
  const d = leerCifra(usd);
  const t = leerCifra(tax);
  if (d === null || t === null) return null;
  if (d < 0 || t < 0) return null;
  return Math.round(d * (1 + t) * 100) / 100;
}

// La explicación que se enseña debajo del campo mientras se teclea, para que se vea que
// la cuenta salió bien antes de guardar. Un "Producto actualizado" encima de un cero es
// exactamente como se perdieron ocho muñequeras Coach.
export function comoSeCalculo({ usd, tipoCambio, tax = TAX }) {
  const pesos = costoEnPesos({ usd, tipoCambio, tax });
  if (pesos === null) return null;
  const d = leerCifra(usd);
  const t = leerCifra(tax);
  const tc = leerCifra(tipoCambio);
  return `$${d} USD × ${(1 + t).toFixed(2)} (tax ${Math.round(t * 100)}%) × ${tc} = $${pesos.toFixed(2)}`;
}

// El renglón completo: lo que se va a guardar y lo que se va a sumar a los totales.
// `cantidad` se lee con leerPiezas porque no hay medias blusas.
export function renglonDeCompra({ usd, cantidad, tipoCambio, tax = TAX }) {
  const piezas = leerPiezas(cantidad);
  const unitarioMxn = costoEnPesos({ usd, tipoCambio, tax });
  const unitarioUsd = costoEnDolares({ usd, tax });
  if (piezas === null || piezas <= 0 || unitarioMxn === null || unitarioUsd === null) return null;
  return {
    piezas,
    unitarioMxn,
    unitarioUsd,
    totalMxn: Math.round(unitarioMxn * piezas * 100) / 100,
    totalUsd: Math.round(unitarioUsd * piezas * 100) / 100,
  };
}

// Los totales de la vuelta: lo que se enseña arriba mientras se captura y lo que se cuadra
// contra los tickets al cerrar.
export function totalesDeLaVuelta(items) {
  const lista = items || [];
  let piezas = 0, mxn = 0, usd = 0;
  for (const i of lista) {
    const n = Number(i.cantidad) || 0;
    piezas += n;
    mxn += (Number(i.costo_mxn) || 0) * n;
    usd += (Number(i.costo_usd_con_tax) || 0) * n;
  }
  return {
    productos: lista.length,
    piezas,
    mxn: Math.round(mxn * 100) / 100,
    usd: Math.round(usd * 100) / 100,
  };
}

// El coteje contra los tickets. Los tickets vienen en DÓLARES y con el tax ya adentro,
// que es como los imprime la tienda.
//
// La comparación que manda es la de dólares, a propósito: en pesos, un tipo de cambio mal
// tecleado se ve EXACTAMENTE IGUAL que un robo, y el tipo de cambio es un número que se
// captura una sola vez y afecta toda la vuelta. En dólares la diferencia es mercancía.
export function cotejarContraTickets({ items, tickets, tipoCambio }) {
  const t = totalesDeLaVuelta(items);
  const enTicketsUsd = (tickets || []).reduce((s, x) => s + (Number(x.monto_usd) || 0), 0);
  const tc = leerCifra(tipoCambio) || 0;
  const faltaUsd = Math.round((enTicketsUsd - t.usd) * 100) / 100;
  return {
    registrado: t,
    tickets: {
      cuantos: (tickets || []).length,
      usd: Math.round(enTicketsUsd * 100) / 100,
      mxn: Math.round(enTicketsUsd * tc * 100) / 100,
    },
    diferencia: {
      usd: faltaUsd,
      mxn: Math.round(faltaUsd * tc * 100) / 100,
      // Sobre lo que dicen los tickets, que es lo que de verdad se pagó.
      porcentaje: enTicketsUsd > 0 ? Math.round((faltaUsd / enTicketsUsd) * 1000) / 10 : 0,
    },
  };
}
