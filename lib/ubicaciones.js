import { supabaseAdmin as supabase } from "./supabaseAdmin";
import { cajasDeTexto, cajasATexto } from "./constants";

// AVISO para quien venga a tocar el lugar de la mercancía:
//
// El lugar vive en DOS sitios con dos reglas distintas. Caja y estante van por compra
// (sales.ubicacion, sales.caja); el paquete armado va por producto
// (sale_items.paquete_booking_id), porque al armar un paquete salen unos productos y
// otros se quedan guardados.
//
// Por eso NO preguntes "¿esto tiene lugar?" mirando sales.ubicacion a secas: lo que ya
// está empacado tiene lugar y ese campo no lo sabe. Ya se equivocaron así la pantalla
// de Clientes, el punto de venta y Chequeo, cada una por su cuenta.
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
  // la diferencia entre lo que el sistema creía y lo que hay en la bodega. Por eso se
  // miran los productos y no solo la venta.
  for (let desde = 0; ; desde += PAGINA) {
    const { data } = await supabase
      .from("sales")
      .select("caja, sale_items ( delivery_status, paquete_booking_id )")
      .eq("ubicacion", "caja").not("caja", "is", null)
      .not("status", "in", '("cancelled","pending_payment")')
      .range(desde, desde + PAGINA - 1);
    if (!data || data.length === 0) break;
    for (const v of data) {
      const quedaDentro = (v.sale_items || []).some(
        (i) => i.delivery_status !== "delivered" && !i.paquete_booking_id
      );
      if (quedaDentro) ocupadas.add(Number(v.caja));
    }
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

// ¿Le queda mercancía pendiente de la que no se sabe dónde está? Mientras la haya, una
// caja anotada en la ficha puede ser justo donde está guardada, y no se puede soltar.
async function quedaAlgoSinUbicar(clientId) {
  const { data: ventas } = await supabase
    .from("sales")
    .select("id, sale_items ( delivery_status )")
    .eq("client_id", clientId)
    .is("ubicacion", null)
    .not("status", "in", '("cancelled","pending_payment")');

  return (ventas || []).some((v) =>
    (v.sale_items || []).some((i) => i.delivery_status !== "delivered")
  );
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

  // Y también las ventas. Mirando solo las fichas, este aviso estaba ciego: la caja 29
  // tenía mercancía de Michelle Ac metida por una venta, su ficha no lo decía, nadie
  // avisó al escribir 29 a mano y acabaron las cosas de dos clientas en la misma caja.
  for (let desde = 0; ; desde += PAGINA) {
    const { data } = await supabase
      .from("sales")
      .select("caja, client_id, clients ( id, name, instagram ), sale_items ( delivery_status, paquete_booking_id )")
      .eq("ubicacion", "caja").not("caja", "is", null)
      .not("status", "in", '("cancelled","pending_payment")')
      .range(desde, desde + PAGINA - 1);
    if (!data || data.length === 0) break;
    for (const v of data) {
      const n = Number(v.caja);
      if (!buscadas.has(n) || encontrados.has(n)) continue;
      if (exceptoClientId && v.client_id === exceptoClientId) continue;
      const quedaDentro = (v.sale_items || []).some(
        (i) => i.delivery_status !== "delivered" && !i.paquete_booking_id
      );
      if (quedaDentro && v.clients) encontrados.set(n, v.clients);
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
