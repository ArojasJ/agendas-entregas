import { supabaseAdmin as supabase } from "./supabaseAdmin";
import { cajasDeTexto, cajasATexto } from "./constants";

// AVISO para quien venga a tocar el lugar de la mercancía:
//
// TODO el lugar vive en el PRODUCTO: sale_items.ubicacion, sale_items.caja y
// sale_items.paquete_booking_id. sales.ubicacion sigue existiendo y sigue siendo lo que
// se escribe al cobrar, pero ya no es de donde se lee: es solo el lugar POR DEFAULT de
// la compra, el que heredan sus productos mientras nadie mueva ninguno.
//
// Un producto puede tener lugar propio (sale_items.lugar_propio): el espejo grande que
// no cabe en la caja donde sí caben las blusas. Mientras lo tenga, el disparador no se
// lo pisa aunque la compra entera se mude de caja.
//
// Por eso NO preguntes "¿dónde está esto?" mirando sales.ubicacion a secas: lo empacado
// tiene lugar y ese campo no lo sabe, y lo guardado aparte está en otro lado del que ese
// campo dice. Ya se equivocaron así la pantalla de Clientes, el punto de venta y Chequeo,
// cada una por su cuenta.
//
// Para leer, usa loQueTieneGuardado(), que reparte bien lo empacado y lo guardado.
// El detalle está en CLAUDE.md.

// No hay tope de cajas por clienta: si ocupa tres, se le recuerdan las tres. El que
// había no limitaba nada, solo recortaba la ficha y hacía perder la última.

export async function estanEnBodega() {
  const { data } = await supabase
    .from("app_settings").select("value").eq("key", "en_bodega").maybeSingle();
  // Si el ajuste no existe, se asume que sí: no inventar trabajo pendiente
  return data?.value !== "false";
}

// Fuera de la bodega no se puede tomar el producto ni meterlo a la caja, así que
// la venta deja anotado el movimiento físico para hacerlo al llegar.
export async function anotarEnBitacora({ saleId, clientId }) {
  // Una venta de mostrador se la lleva puesta quien la compró: no hay nada que guardar
  // ni nombre con el cual etiquetar una caja, así que no se anota.
  if (!clientId) return;

  // El resumen se arma desde la base: lo que manda el POS trae ids, no nombres
  const { data: items } = await supabase
    .from("sale_items")
    .select("quantity, products ( name )")
    .eq("sale_id", saleId);

  const resumen = (items || [])
    .map((i) => `${i.quantity}x ${i.products?.name || "producto"}`)
    .join(", ");

  const { error } = await supabase
    .from("bitacora_tareas")
    .insert([{ sale_id: saleId, client_id: clientId, productos: resumen || null }]);

  // El índice único evita duplicar si el alta se reintenta; ese choque no es un error
  if (error && error.code !== "23505") throw error;
}

async function totalCajas() {
  const { data } = await supabase
    .from("app_settings").select("value").eq("key", "cajas_total").maybeSingle();
  return Number(data?.value) || 120;
}

// Qué tiene guardado una clienta ahora mismo, agrupado por lugar.
export async function loQueTieneGuardado(clientId) {
  const { data: ventas } = await supabase
    .from("sales")
    .select("id, created_at, ubicacion, caja, sale_items ( id, quantity, delivery_status, paquete_booking_id, ubicacion, caja, products ( name ) )")
    .eq("client_id", clientId)
    .not("status", "in", '("cancelled","pending_payment")')
    .order("created_at", { ascending: false });

  const lugares = [];
  for (const v of ventas || []) {
    const pendientes = (v.sale_items || []).filter((i) => i.delivery_status !== "delivered");
    if (pendientes.length === 0) continue;

    // Lo que ya se metió en un paquete salió de la caja: se enseña aparte, como
    // PAQUETE ARMADO, porque buscarlo en su caja sería mandar a alguien en balde.
    const enPaquete = pendientes.filter((i) => i.paquete_booking_id);
    const guardados = pendientes.filter((i) => !i.paquete_booking_id);

    const comoProducto = (i) => ({
      nombre: i.products?.name || "producto",
      cantidad: i.quantity,
    });

    if (enPaquete.length > 0) {
      lugares.push({
        saleId: v.id,
        ubicacion: "paquete",
        caja: null,
        paqueteId: enPaquete[0].paquete_booking_id,
        compradoEl: v.created_at,
        productos: enPaquete.map(comoProducto),
      });
    }

    // El lugar se lee del PRODUCTO, no de la compra. Hoy dan lo mismo —la base los
    // mantiene iguales— pero preguntárselo a la compra es el descuido que ya hizo
    // equivocarse a tres pantallas, y es lo que impedía que una compra pudiera estar
    // repartida en dos cajas. Así, el día que lo esté, aquí sale bien sin tocar nada.
    const porLugar = new Map();
    for (const i of guardados) {
      const ubicacion = i.ubicacion ?? v.ubicacion;
      const caja = i.ubicacion ? i.caja : v.caja;
      if (!ubicacion) continue;
      const clave = `${ubicacion}|${caja ?? ""}`;
      if (!porLugar.has(clave)) porLugar.set(clave, { ubicacion, caja, productos: [] });
      porLugar.get(clave).productos.push(comoProducto(i));
    }
    for (const g of porLugar.values()) {
      lugares.push({
        saleId: v.id,
        ubicacion: g.ubicacion,
        caja: g.caja,
        compradoEl: v.created_at,
        productos: g.productos,
      });
    }
  }

  // Cajas de antes de que existiera la ubicación por compra: se sabe la caja pero no
  // qué hay dentro. Sin esto la ficha se vería vacía para casi todas las clientas.
  const { data: cliente } = await supabase
    .from("clients").select("box_1, box_2").eq("id", clientId).single();

  const yaListadas = new Set(lugares.filter((l) => l.ubicacion === "caja").map((l) => Number(l.caja)));
  for (const n of cajasDeTexto(cliente?.box_1, cliente?.box_2)) {
    if (yaListadas.has(n)) continue;
    lugares.push({ saleId: null, ubicacion: "caja", caja: n, sinDetalle: true, productos: [] });
  }

  return lugares;
}

// Las cajas libres, de la más baja a la más alta. Se consulta lo que hay guardado,
// no clients.box_1/box_2, para que la ocupación salga de un solo lugar.
export async function cajasLibres(limite = 10) {
  const total = await totalCajas();
  const ocupadas = new Set();

  // Hay que paginar: Supabase corta en 1000 filas y hay más clientas que eso.
  // Sin esto, las cajas de las últimas clientas parecían libres y se asignaban
  // dos veces, metiendo productos de dos personas en la misma caja.
  const PAGINA = 1000;

  for (let desde = 0; ; desde += PAGINA) {
    const { data } = await supabase
      .from("clients").select("box_1, box_2").range(desde, desde + PAGINA - 1);
    if (!data || data.length === 0) break;
    for (const c of data) {
      for (const n of cajasDeTexto(c.box_1, c.box_2)) ocupadas.add(n);
    }
    if (data.length < PAGINA) break;
  }

  // Una caja está ocupada mientras le quede mercancía DENTRO. Un producto ya metido
  // en un paquete armado salió de la caja aunque todavía no se entregue: esa es toda
  // la diferencia entre lo que el sistema creía y lo que hay en la bodega.
  //
  // Se le pregunta al PRODUCTO, no a la venta. Mientras el lugar era uno solo por
  // compra daba lo mismo; desde que un producto puede guardarse aparte, no: un espejo
  // mandado a mano a la caja 54 con su venta en estante no sale por sales.caja, y esta
  // función lo habría dado por libre y se la habría entregado a otra clienta. Es el
  // mismo error de la caja 29 de Michelle Ac, que ya acabó con cosas de dos personas
  // revueltas. Preguntándole al producto salen los dos casos: el normal también,
  // porque el disparador le baja a cada producto el lugar de su compra.
  for (let desde = 0; ; desde += PAGINA) {
    const { data } = await supabase
      .from("sale_items")
      .select("caja, sales!inner ( status )")
      .eq("ubicacion", "caja").not("caja", "is", null)
      .or("delivery_status.neq.delivered,delivery_status.is.null")
      .is("paquete_booking_id", null)
      .not("sales.status", "in", '("cancelled","pending_payment")')
      .range(desde, desde + PAGINA - 1);
    if (!data || data.length === 0) break;
    for (const i of data) ocupadas.add(Number(i.caja));
    if (data.length < PAGINA) break;
  }

  const libres = [];
  for (let n = 1; n <= total && libres.length < limite; n++) {
    if (!ocupadas.has(n)) libres.push(n);
  }
  return { libres, ocupadas: ocupadas.size, total };
}

// Qué se le propone al cobrar. Las reglas, en orden.
export async function proponerUbicacion(clientId, cantidadProductos) {
  const { libres, ocupadas, total } = await cajasLibres();

  if (!clientId) {
    return { tipo: "ninguna", motivo: "Venta sin cliente asignado", libres, ocupadas, total, guardado: [] };
  }

  const guardado = await loQueTieneGuardado(clientId);

  // Lo que ya está en un PAQUETE ARMADO no cuenta para decidir dónde guardar lo nuevo:
  // salió de su caja y está esperando a que lo entreguen, así que no es mercancía que
  // haya que juntar con nada.
  //
  // Contarlo hacía dos destrozos. A una clienta con un solo producto nuevo y nada
  // suelto le sugería quemarse una caja entera, con el letrero diciendo "tiene cosas
  // en estante" cuando no tenía ninguna. Y peor: aMover arrastraba la venta de lo
  // empacado a la caja nueva, moviéndole el lugar a mercancía que ya ni estaba ahí.
  //
  // Se sigue devolviendo entero en `guardado` porque la pantalla lo enseña, y saber
  // que tiene un paquete armado sí le sirve a quien está cobrando.
  const sueltos = guardado.filter((g) => g.ubicacion !== "paquete");
  const cajasDeLaClienta = [...new Set(sueltos.filter((g) => g.ubicacion === "caja").map((g) => g.caja))];

  // 1. Ya tiene caja: se reutiliza y se junta ahí lo que esté en estante
  if (cajasDeLaClienta.length > 0) {
    const caja = Math.min(...cajasDeLaClienta);
    return {
      tipo: "juntar",
      caja,
      aMover: sueltos.filter((g) => g.ubicacion === "estante").map((g) => g.saleId),
      motivo: `Ya tiene la caja ${caja}`,
      libres, ocupadas, total, guardado,
    };
  }

  // 4. No quedan cajas libres.
  // Aquí había además un tope de cajas por clienta, pero era letra muerta: la regla 1
  // ya regresó si tiene aunque sea una, así que nunca se alcanzaba. Lo único que de
  // verdad aplicaba el tope era el recorte al sincronizar, y ese no impedía la tercera
  // caja: la borraba de la ficha después, perdiendo dónde quedó la mercancía.
  if (libres.length === 0) {
    return {
      tipo: "estante",
      motivo: "No quedan cajas libres",
      libres, ocupadas, total, guardado,
    };
  }

  // 1b. Tiene cosas sueltas en estante: se juntan en una caja nueva
  if (sueltos.length > 0) {
    return {
      tipo: "caja",
      caja: libres[0],
      aMover: sueltos.map((g) => g.saleId),
      motivo: "Tiene cosas en estante: conviene juntarlas en una caja",
      libres, ocupadas, total, guardado,
    };
  }

  // 2. Nada suelto y un solo producto: no vale la pena quemar una caja
  if (cantidadProductos <= 1) {
    return { tipo: "estante", motivo: "Un solo producto", libres, ocupadas, total, guardado };
  }

  // 3. Nada suelto y varios productos
  return { tipo: "caja", caja: libres[0], motivo: "Varios productos", libres, ocupadas, total, guardado };
}

// Aplica la ubicación elegida a la venta nueva, y arrastra lo anterior si se juntó.
export async function guardarUbicacion({ saleId, tipo, caja, aMover = [] }) {
  if (tipo !== "caja" && tipo !== "estante") return;

  const destino = tipo === "caja"
    ? { ubicacion: "caja", caja: Number(caja) }
    : { ubicacion: "estante", caja: null };

  const ids = [saleId, ...aMover.filter(Boolean)];
  await supabase.from("sales").update(destino).in("id", ids);

  // clients.box_1/box_2 sigue siendo lo que leen las pantallas de clientes y el POS
  const { data: venta } = await supabase.from("sales").select("client_id").eq("id", saleId).single();
  if (venta?.client_id) await sincronizarCajasDelCliente(venta.client_id);
}

// El lugar de UN producto, cuando no cabe donde está lo demás: un espejo grande con
// tres blusas, las blusas en la caja 54 y el espejo no entra.
//
// `tipo` es "caja", "estante", o "venta" para volver a juntarlo con su compra. Las dos
// primeras marcan lugar_propio y el disparador deja de pisarle el lugar; la tercera le
// quita la marca y le vuelve a bajar el de la venta en ese mismo momento, porque el
// disparador solo corre cuando la VENTA cambia y aquí la venta no se toca.
//
// No se puede mover lo que ya no está en la bodega: lo entregado salió por la puerta y
// lo que está en un paquete armado ya salió de su caja esperando la entrega. Decir que
// uno de esos está en la caja 7 manda a alguien a buscar algo que no va a encontrar.
export async function guardarLugarDelProducto({ itemId, tipo, caja }) {
  if (!itemId) throw new Error("Falta el producto");
  if (!["caja", "estante", "venta"].includes(tipo)) throw new Error("Lugar desconocido");
  if (tipo === "caja" && !Number(caja)) throw new Error("Falta el número de caja");

  const { data: item } = await supabase
    .from("sale_items")
    .select("id, delivery_status, paquete_booking_id, sales!inner ( id, client_id, ubicacion, caja )")
    .eq("id", itemId)
    .single();

  if (!item) throw new Error("No se encontró el producto");
  if (item.delivery_status === "delivered") throw new Error("Ese producto ya se entregó: no está en la bodega");
  if (item.paquete_booking_id) throw new Error("Ese producto ya está en un paquete armado, fuera de su caja");

  const destino =
    tipo === "caja"    ? { ubicacion: "caja", caja: Number(caja), lugar_propio: true }
  : tipo === "estante" ? { ubicacion: "estante", caja: null, lugar_propio: true }
  :                      { ubicacion: item.sales.ubicacion, caja: item.sales.caja, lugar_propio: false };

  const { error } = await supabase.from("sale_items").update(destino).eq("id", itemId);
  if (error) throw new Error(error.message);

  // La ficha de la clienta tiene que reflejar la caja nueva: es lo que leen el punto de
  // venta, Chequeo y el aviso de cajas ocupadas.
  if (item.sales.client_id) await sincronizarCajasDelCliente(item.sales.client_id);

  return { ubicacion: destino.ubicacion, caja: destino.caja, propio: destino.lugar_propio };
}

// ¿Le queda mercancía pendiente de la que no se sabe dónde está? Mientras la haya, una
// caja anotada en la ficha puede ser justo donde está guardada, y no se puede soltar.
async function quedaAlgoSinUbicar(clientId) {
  // El lugar se le pregunta al producto: desde que uno puede guardarse aparte, una
  // venta sin lugar propio puede tener dentro un producto que sí lo tiene, y al revés.
  const { count } = await supabase
    .from("sale_items")
    .select("id, sales!inner ( client_id, status )", { count: "exact", head: true })
    .eq("sales.client_id", clientId)
    .not("sales.status", "in", '("cancelled","pending_payment")')
    .is("ubicacion", null)
    .or("delivery_status.neq.delivered,delivery_status.is.null");

  return (count || 0) > 0;
}

// Deja box_1 y box_2 reflejando las cajas que la clienta ocupa de verdad.
export async function sincronizarCajasDelCliente(clientId) {
  const guardado = await loQueTieneGuardado(clientId);

  // Las cajas donde hay una venta metida: de esas consta qué tienen dentro.
  const deVentas = guardado
    .filter((g) => g.ubicacion === "caja" && g.saleId)
    .map((g) => Number(g.caja));

  // Las que solo salen de la ficha no prueban nada: loQueTieneGuardado las arma a
  // partir de box_1/box_2, así que contarlas aquí hacía que la ficha se confirmara a
  // sí misma y la caja no se liberara nunca, ni vaciándola. Se conservan solo mientras
  // quede mercancía sin ubicar que pudiera ser la que está ahí.
  const deLaFicha = (await quedaAlgoSinUbicar(clientId))
    ? guardado.filter((g) => g.ubicacion === "caja" && !g.saleId).map((g) => Number(g.caja))
    : [];

  // Sin recortar: aquí se recortaba al tope de cajas, y una clienta con tres acababa
  // perdiendo una de la ficha sin que nadie se enterara de dónde quedó su mercancía.
  // El tope decide cuándo dejar de llenarle cajas, no cuántas se le pueden recordar.
  const cajas = [...new Set([...deVentas, ...deLaFicha])].sort((a, b) => a - b);

  await supabase
    .from("clients")
    // Todas van al primer campo. El segundo se sigue leyendo por las fichas viejas,
    // pero tener la lista en un solo lugar evita que una caja se pierda al repartirla.
    .update({ box_1: cajasATexto(cajas), box_2: null })
    .eq("id", clientId);
}

// Un pedido web pagado en línea se acomoda solo.
//
// Antes el pedido web era un recado: la clienta pedía, alguien le hablaba, cobraba y al
// cobrar le elegía caja o estante con la pantalla enfrente. Pagando en línea no hay nadie
// enfrente —la venta puede caer el viernes a las once de la noche— así que las dos cosas
// que hacía esa persona tienen que pasar solas: darle lugar y dejar el recado de ir a
// guardarlo. Sin esto, el producto se vende, sale del inventario y se queda tirado en el
// mostrador sin que nadie sepa que hay que guardarlo.
//
// Se corre al CONFIRMARSE EL PAGO, no al apartar: una reserva de 30 minutos que nadie
// paga se quedaría con una caja apartada a nombre de nadie.
//
// Las reglas de dónde va son las mismas del mostrador, las de proponerUbicacion(): si ya
// tiene caja se junta ahí, un solo producto va al estante, varios estrenan caja, y si no
// quedan cajas libres va al estante.
export async function acomodarPedidoWebPagado(saleId) {
  const { data: venta } = await supabase
    .from("sales")
    .select("id, client_id, ubicacion, sale_items ( quantity )")
    .eq("id", saleId)
    .single();

  if (!venta) return null;
  // Sin clienta no hay a nombre de quién apartar nada, ni etiqueta que ponerle.
  if (!venta.client_id) return null;
  // Si alguien ya le dio lugar a mano, no se lo movemos.
  if (venta.ubicacion) return null;

  const piezas = (venta.sale_items || []).reduce((n, i) => n + Number(i.quantity || 0), 0);
  const propuesta = await proponerUbicacion(venta.client_id, piezas);

  // "juntar" es una caja: la que ya tiene. guardarUbicacion solo entiende caja o estante.
  let tipo = propuesta.tipo === "juntar" ? "caja" : propuesta.tipo;
  let caja = tipo === "caja" ? Number(propuesta.caja) : null;
  const aMover = propuesta.aMover || [];

  if (tipo === "caja" || tipo === "estante") {
    try {
      await guardarUbicacion({ saleId, tipo, caja, aMover });

      // Dos pedidos web pagados en el mismo instante le preguntan por las cajas libres
      // antes de que el otro escriba, así que los dos se quedan con la misma. En el
      // mostrador eso no pasaba —ahí cobra una persona a la vez— y para eso está el
      // aviso de duenosDeCajas, pero lo lee un humano y aquí no hay nadie leyendo.
      // Revolver la mercancía de dos clientas en una caja es de los daños que más
      // cuesta deshacer, así que si al volver a mirar la caja ya tiene otra dueña,
      // esta venta se va al estante, que no es de nadie: quedan dos recados de
      // "Estante" y los acomoda una persona por la mañana.
      //
      // Con "juntar" no se revisa: esa caja ya era suya antes de este pedido.
      if (tipo === "caja" && propuesta.tipo !== "juntar") {
        const ajenas = await duenosDeCajas([caja], venta.client_id);
        if (ajenas.size > 0) {
          const otra = ajenas.get(caja);
          console.warn(
            `La caja ${caja} ya tiene dueña (${otra?.instagram || otra?.name || "otra clienta"}): ` +
              `el pedido web ${saleId} se va al estante.`
          );
          await guardarUbicacion({ saleId, tipo: "estante", aMover });
          tipo = "estante";
          caja = null;
        }
      }
    } catch (e) {
      // Quedarse sin lugar anotado es malo; quedarse además sin recado es peor, porque
      // entonces nadie se entera de que hay un producto suelto. El recado va igual.
      console.error("No se pudo guardar el lugar del pedido web " + saleId + ":", e);
    }
  }

  // El recado va SIEMPRE, a diferencia del mostrador. Ahí la trabajadora tiene el
  // producto en la mano al cobrar y guardarlo es parte del mismo acto; aquí no hay nadie.
  await anotarEnBitacora({ saleId, clientId: venta.client_id });

  return { tipo, caja, motivo: propuesta.motivo, piezas };
}

// Quién tiene cada una de estas cajas, para avisar antes de asignarla dos veces.
// Se comparan números ya interpretados y no texto: preguntando por igualdad exacta, el
// campo "19, 42" no coincidía con "19" y el choque pasaba de largo, así que la misma
// caja podía quedar a nombre de dos clientas y su mercancía acabar revuelta.
export async function duenosDeCajas(numeros, exceptoClientId = null) {
  const buscadas = new Set(numeros);
  if (buscadas.size === 0) return new Map();

  const encontrados = new Map();
  const PAGINA = 1000;
  for (let desde = 0; ; desde += PAGINA) {
    const { data } = await supabase
      .from("clients")
      .select("id, name, instagram, box_1, box_2")
      .range(desde, desde + PAGINA - 1);
    if (!data || data.length === 0) break;
    for (const c of data) {
      if (exceptoClientId && c.id === exceptoClientId) continue;
      for (const n of cajasDeTexto(c.box_1, c.box_2)) {
        if (buscadas.has(n) && !encontrados.has(n)) encontrados.set(n, c);
      }
    }
    if (data.length < PAGINA) break;
  }

  // Y también la mercancía. Mirando solo las fichas, este aviso estaba ciego: la caja 29
  // tenía mercancía de Michelle Ac metida por una venta, su ficha no lo decía, nadie
  // avisó al escribir 29 a mano y acabaron las cosas de dos clientas en la misma caja.
  //
  // Se le pregunta al PRODUCTO por la misma razón que en cajasLibres(): un producto
  // guardado aparte no aparece en sales.caja, y este aviso es lo único que se interpone
  // entre teclear un número y revolver la mercancía de dos personas.
  for (let desde = 0; ; desde += PAGINA) {
    const { data } = await supabase
      .from("sale_items")
      .select("caja, sales!inner ( status, client_id, clients ( id, name, instagram ) )")
      .eq("ubicacion", "caja").not("caja", "is", null)
      .or("delivery_status.neq.delivered,delivery_status.is.null")
      .is("paquete_booking_id", null)
      .not("sales.status", "in", '("cancelled","pending_payment")')
      .range(desde, desde + PAGINA - 1);
    if (!data || data.length === 0) break;
    for (const i of data) {
      const n = Number(i.caja);
      if (!buscadas.has(n) || encontrados.has(n)) continue;
      const v = i.sales;
      if (!v) continue;
      if (exceptoClientId && v.client_id === exceptoClientId) continue;
      if (v.clients) encontrados.set(n, v.clients);
    }
    if (data.length < PAGINA) break;
  }

  return encontrados;
}

// Una clienta deja de ocupar su lugar solo cuando ya no le queda nada guardado:
// ni entregas agendadas, ni productos comprados que todavía no se entregan.
export async function liberarSiYaNoQuedaNada(clientId) {
  const { data: cliente } = await supabase
    .from("clients")
    .select("id, instagram")
    .eq("id", clientId)
    .single();
  if (!cliente) return false;

  const { data: ventas } = await supabase
    .from("sales")
    .select("id")
    .eq("client_id", clientId)
    .not("status", "in", '("cancelled","pending_payment")');

  const ids = (ventas || []).map((v) => v.id);
  let productosPendientes = 0;
  if (ids.length > 0) {
    const { count } = await supabase
      .from("sale_items")
      .select("id", { count: "exact", head: true })
      .in("sale_id", ids)
      .or("delivery_status.neq.delivered,delivery_status.is.null");
    productosPendientes = count || 0;
  }

  let entregasPendientes = 0;
  if (cliente.instagram) {
    const ig = cliente.instagram.replace(/^@/, "");
    const { count } = await supabase
      .from("bookings")
      .select("id", { count: "exact", head: true })
      .or(`instagram.ilike.${ig},instagram.ilike.@${ig}`)
      .or("delivery_status.eq.pendiente,delivery_status.is.null");
    entregasPendientes = count || 0;
  }

  if (productosPendientes > 0 || entregasPendientes > 0) return false;

  await supabase.from("clients").update({ box_1: null, box_2: null }).eq("id", clientId);
  if (ids.length > 0) {
    await supabase
      .from("sales")
      .update({ ubicacion: null, caja: null })
      .in("id", ids)
      .not("ubicacion", "is", null);
    // Y los productos a mano. Antes bastaba con soltar la venta porque el disparador
    // bajaba el null a todos sus productos; ahora deja en paz a los que tienen lugar
    // propio, así que un espejo guardado aparte se habría quedado ocupando su caja
    // para siempre, ya entregado y con la clienta sin nada en la bodega.
    await supabase
      .from("sale_items")
      .update({ ubicacion: null, caja: null, lugar_propio: false })
      .in("sale_id", ids)
      .not("ubicacion", "is", null);
  }
  return true;
}

// Lo que falta por cobrar de una venta: el total menos el enganche y los abonos.
export async function loQueDebe(saleId) {
  const { data: venta } = await supabase
    .from("sales")
    .select("id, total, down_payment, status, client_id, clients ( name, instagram )")
    .eq("id", saleId)
    .single();
  if (!venta) return null;

  const { data: abonos } = await supabase
    .from("payments").select("amount").eq("sale_id", saleId);

  const pagado = Number(venta.down_payment || 0)
    + (abonos || []).reduce((s, p) => s + Number(p.amount || 0), 0);

  return {
    saleId,
    total: Number(venta.total || 0),
    pagado: Math.round(pagado * 100) / 100,
    debe: Math.round((Number(venta.total || 0) - pagado) * 100) / 100,
    status: venta.status,
    cliente: venta.clients?.name || venta.clients?.instagram || "la clienta",
  };
}

// Cuando sale el último producto de una venta a crédito.
//
// Antes esto daba la venta por pagada y además subía el enganche al total, aunque la
// clienta no hubiera pagado un peso: se llevaba la mercancía y su deuda desaparecía
// sin que nadie se enterara. Entregar no es cobrar.
//
// Ahora solo se cierra sola cuando el dinero YA está registrado (enganche más abonos
// cubren el total): ahí no se inventa nada, solo se le pone la etiqueta que le toca.
// Si todavía debe, la venta se queda a crédito y se devuelve cuánto falta, para que
// la pantalla lo pregunte en vez de decidirlo por su cuenta.
export async function liquidarSiYaSalioTodo(saleId) {
  const cuenta = await loQueDebe(saleId);
  if (!cuenta || cuenta.status !== "credit") return { liquidada: false, porCobrar: null };

  const { count } = await supabase
    .from("sale_items")
    .select("id", { count: "exact", head: true })
    .eq("sale_id", saleId)
    .or("delivery_status.neq.delivered,delivery_status.is.null");

  // Todavía le queda mercancía guardada: no hay nada que cerrar.
  if ((count || 0) > 0) return { liquidada: false, porCobrar: null };

  if (cuenta.debe > 0) {
    // Se llevó todo pero sigue debiendo. No se toca el dinero: se avisa.
    return { liquidada: false, porCobrar: cuenta };
  }

  // El enganche no se infla: ya estaba cubierto, solo faltaba la etiqueta.
  await supabase.from("sales").update({ status: "paid" }).eq("id", saleId);
  return { liquidada: true, porCobrar: null };
}
