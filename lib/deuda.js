// Lo que debe una clienta, y cómo se reparte un abono entre sus compras.
//
// Vive en su propio archivo, sin tocar la base, porque lo usa una pantalla del
// navegador: meterlo en `lib/ubicaciones.js` junto a `loQueDebe()` arrastraría la llave
// de servicio de Supabase al paquete que descarga el cliente. Mismo criterio que
// `lib/costos.js` y `lib/faltaGuardar.js`.
//
// La cuenta estaba copiada en CUATRO lugares —Clientes, Cobranza, EditarVenta y
// editarVenta.js— y no todas iguales: Clientes no la acotaba a cero, así que una venta
// pagada de más enseñaba una deuda NEGATIVA que restaba del total. Dos copias de una
// fórmula de dinero acaban dando números distintos; es la misma razón por la que la
// cuenta del Registro de compras vive en `lib/registroCompras.js`.

// Las ventas que no son una compra de verdad: canceladas y reservas web sin pagar. No
// cuentan ni en cuántas compras tiene ni en cuánto ha comprado — contar las canceladas
// haría que una clienta apareciera comprando más de lo que compró.
const NO_SON_COMPRA = ["cancelled", "pending_payment"];

// Y las que todavía no son un cobro: un pedido del catálogo que nadie ha cobrado tiene
// `total` pero no debe nada, porque aún no se le ha vendido. Meterlo en la deuda sería
// inventarle un adeudo a quien solo apartó.
const NO_SON_DEUDA = ["cancelled", "pending_payment", "catalog_pending", "catalog_viewed"];

const pesos = (n) => Math.round(Number(n || 0) * 100) / 100;

export function esCompraDeVerdad(venta) {
  return !NO_SON_COMPRA.includes(venta && venta.status);
}

// Lo pagado es `down_payment` MÁS los abonos, nunca las dos cosas por el mismo dinero.
export function loQuePagaron(venta) {
  const abonos = ((venta && venta.payments) || []).reduce((s, p) => s + Number(p.amount || 0), 0);
  return pesos(Number((venta && venta.down_payment) || 0) + abonos);
}

// Lo que falta por cobrar de UNA compra. Nunca negativo: una venta pagada de más no es
// saldo a favor —ese no existe, se devuelve en efectivo— y enseñarla como -50 restaba
// de la deuda total y hacía que el número de arriba no cuadrara con la suma de abajo.
export function loQueDebeLaVenta(venta) {
  if (!venta || NO_SON_DEUDA.includes(venta.status)) return 0;
  return Math.max(0, pesos(Number(venta.total || 0) - loQuePagaron(venta)));
}

// El resumen de arriba del expediente.
export function resumenDelCliente(ventas) {
  const todas = ventas || [];
  const compras = todas.filter(esCompraDeVerdad);
  return {
    cuantas: compras.length,
    comprado: pesos(compras.reduce((s, v) => s + Number(v.total || 0), 0)),
    deuda: pesos(todas.reduce((s, v) => s + loQueDebeLaVenta(v), 0)),
    conDeuda: todas.filter((v) => loQueDebeLaVenta(v) > 0).length,
  };
}

// ── El orden del historial ──
//
// Lo que necesita atención arriba, no lo más nuevo arriba. Son tres grupos:
//
//   1. Debe dinero
//   2. Ya está pagada pero falta entregarle algo
//   3. Todo lo demás
//
// Una clienta con 40 compras —la que más tiene— deja lo pendiente enterrado si la lista
// va por fecha: habría que bajar hasta el fondo para encontrar los 100 pesos que debe.
export function faltaEntregarle(venta) {
  const items = (venta && venta.sale_items) || [];
  if (items.length === 0) return false;
  return items.some((i) => i.delivery_status !== "delivered");
}

export function ordenarHistorial(ventas) {
  const grupo = (v) => {
    if (loQueDebeLaVenta(v) > 0) return 0;
    if (esCompraDeVerdad(v) && faltaEntregarle(v)) return 1;
    return 2;
  };
  const cuando = (v) => new Date((v && v.created_at) || 0).getTime();
  return [...(ventas || [])].sort((a, b) => {
    const ga = grupo(a), gb = grupo(b);
    if (ga !== gb) return ga - gb;
    // Lo pendiente: lo más viejo primero, que es lo que lleva más tiempo esperando.
    // Lo cerrado: lo más nuevo primero, que es lo que se consulta.
    return ga === 2 ? cuando(b) - cuando(a) : cuando(a) - cuando(b);
  });
}

// ── Repartir un abono entre varias compras ──
//
// "Tiene 3 compras, en una debe 100, en otra 100 y en otra 100. Te tienes que meter a
// cada una en específico": por eso existe esto. Si el abono alcanza para TODO se reparte
// solo; si no alcanza, lo reparte una persona a mano, que es lo que decidió el dueño.
//
// Nunca por más de lo que esa compra debe: **no existe el saldo a favor**, así que un
// peso de más no se acredita en ningún lado.
export function repartirTodo(ventas) {
  return (ventas || [])
    .map((v) => ({ sale_id: v.id, amount: loQueDebeLaVenta(v) }))
    .filter((r) => r.amount > 0);
}

// ¿El reparto que armó la pantalla es válido? Se revisa aquí y OTRA VEZ en el servidor:
// esto es para que la persona vea el error mientras teclea, no para confiar en ello.
export function revisarReparto(reparto, ventas) {
  const porId = new Map((ventas || []).map((v) => [v.id, v]));
  for (const r of reparto || []) {
    const v = porId.get(r.sale_id);
    if (!v) return "Una de las compras ya no existe";
    // null —no cero— es lo que devuelve leerCifra() cuando no se pudo leer la cifra.
    if (r.amount === null || !Number.isFinite(r.amount)) return "Hay una cantidad que no se entiende";
    if (r.amount < 0) return "No se puede abonar una cantidad negativa";
    const debe = loQueDebeLaVenta(v);
    if (r.amount > debe) {
      return "Una compra que debe " + debe + " no puede recibir " + r.amount;
    }
  }
  const suma = pesos((reparto || []).reduce((s, r) => s + Number(r.amount || 0), 0));
  if (suma <= 0) return "No hay nada que abonar";
  return null;
}
