// ¿A esta venta le falta decir dónde se guarda su mercancía?
//
// Es la pregunta de la pantalla de Pedidos Web, y como todas las del lugar, se le hace al
// PRODUCTO y no a la venta. Un producto solo necesita lugar si sigue en la bodega:
//
//   · entregado      → ya se fue, no hay nada que guardar
//   · en un paquete  → YA tiene lugar, el paquete armado
//   · con su lugar   → ya se le dijo dónde va
//
// Preguntándoselo a la venta —`sales.ubicacion` a secas— la pantalla pedía guardar 64
// pedidos de los que 63 ya estaban entregados o empacados, algunos desde mayo.
//
// Va en su propio archivo, sin pegarle a la base, porque lo usa una pantalla del
// navegador: meterlo en `lib/ubicaciones.js` arrastraría la llave de servicio de Supabase
// al paquete que descarga el cliente.

// Estados en los que la venta todavía no tiene mercancía que guardar, o ya no la tiene.
const SIN_MERCANCIA = ["catalog_pending", "catalog_viewed", "pending_payment", "cancelled"];

export function faltaGuardarElProducto(item) {
  if (!item) return false;

  // Si quien pregunta no trajo el dato, no se puede contestar. Así nació el bug: la
  // consulta no pedía `delivery_status`, y `undefined !== "delivered"` es `true`, así que
  // el filtro de "ya entregado" no descartaba NADA y nadie se enteró. Se contesta que sí
  // —es peor perder un producto en la bodega que enseñar un renglón de más— pero gritando.
  if (item.delivery_status === undefined || item.paquete_booking_id === undefined) {
    console.warn(
      "faltaGuardarElProducto: el renglón llegó sin delivery_status o sin paquete_booking_id. " +
      "La consulta tiene que pedirlos o este filtro no filtra nada."
    );
    return true;
  }

  return item.delivery_status !== "delivered" && !item.paquete_booking_id && !item.ubicacion;
}

export function faltaDecirDondeSeGuarda(venta) {
  if (!venta?.client_id) return false;
  if (venta.ubicacion) return false;
  if (SIN_MERCANCIA.includes(venta.status)) return false;
  return (venta.sale_items || []).some(faltaGuardarElProducto);
}
