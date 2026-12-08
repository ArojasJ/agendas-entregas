// Lo que costó un renglón de venta.
//
// Vive aquí y no dentro del Dashboard por lo mismo que `lib/faltaGuardar.js`: lo usa una
// pantalla del navegador, así que no puede importar `supabaseAdmin` —arrastraría la llave
// de servicio al paquete que descarga el cliente— y tampoco puede quedarse copiado en la
// pantalla, porque la próxima que calcule margen lo va a calcular distinto.
//
// El costo de una venta es el que tenía el producto EL DÍA QUE SE VENDIÓ, y ese número lo
// congela `trg_congelar_el_costo` en `sale_items.costo_unitario` al nacer el renglón.
// Preguntarle el costo al producto al abrir el reporte es lo que hacía el Dashboard, y
// hacía dos cosas mal a la vez:
//
//   · cambiar un costo le movía la ganancia a las ventas viejas, y
//   · los 267 productos con variante tienen su costo en la VARIANTE y el del producto en
//     cero, así que 1,182 ventas contaban como ganancia completa —$144,105 de costo
//     invisible en cinco meses—.
//
// Ver `migrations/2026-12-07-el-costo-se-congela.sql`.

// El costo de UNA pieza del renglón. Nunca inventa cero en silencio: un cero aquí dice
// "esto fue ganancia completa", que es exactamente como se escondieron esos $144,105.
export function costoDelRenglon(item) {
  if (!item) return 0;

  if (item.costo_unitario === undefined) {
    console.warn(
      "costoDelRenglon: el renglón llegó sin `costo_unitario`. La consulta tiene que " +
      "pedirlo o el margen se calcula con el costo de HOY, que es justo el error que " +
      "esto arregla. Mientras tanto se usa el del producto, que para las variantes es cero."
    );
    return Number(item.products?.cost) || 0;
  }

  const congelado = Number(item.costo_unitario);
  if (Number.isFinite(congelado)) return congelado;

  // Null con la columna pedida: el disparador no corrió. No debería pasar —la migración
  // dejó los 4,201 renglones con costo—, pero si pasa se avisa en vez de contar cero.
  console.warn(
    "costoDelRenglon: renglón sin costo congelado. ¿Se cayó trg_congelar_el_costo?"
  );
  return Number(item.products?.cost) || 0;
}

// Lo que costó el renglón completo: el costo de una pieza por las piezas que lleva.
export function costoDeLaVenta(items) {
  return (items || []).reduce(
    (suma, item) => suma + costoDelRenglon(item) * (Number(item.quantity) || 0),
    0
  );
}
