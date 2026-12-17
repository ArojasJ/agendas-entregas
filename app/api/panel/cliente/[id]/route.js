import { supabaseAdmin as supabase } from "@/lib/supabaseAdmin";
import { getPanelSession } from "@/lib/panelAuth";
import { loQueTieneGuardado } from "@/lib/ubicaciones";

export const dynamic = "force-dynamic";

// Todo lo de una clienta en una sola respuesta: sus datos, sus compras, qué tiene
// guardado en la bodega y qué entregas trae agendadas.
//
// Antes el expediente solo pedía las ventas (`/api/clients?id=`) y para lo demás había
// que irse a otra pantalla y buscarla otra vez. Va junto porque son cuatro consultas
// que siempre se hacen a la vez: separarlas son cuatro viajes desde el celular, en la
// calle, para pintar una sola pantalla.
export async function GET(req, { params }) {
  const session = getPanelSession(req);
  if (!session || !["admin", "worker"].includes(session.role)) {
    return Response.json({ message: "No autorizado" }, { status: 403 });
  }

  const { id } = await params;
  if (!id) return Response.json({ message: "Falta el cliente" }, { status: 400 });

  const { data: cliente, error: errCliente } = await supabase
    .from("clients")
    .select("*, staff ( display_name )")
    .eq("id", id)
    .single();

  if (errCliente || !cliente) {
    return Response.json({ message: "No se encontró la clienta" }, { status: 404 });
  }

  // Las columnas se nombran: con `*` viajaban las 18 de `sales` para usar seis, y esta
  // pantalla se abre desde el celular con datos.
  //
  // `delivery_status` NO es opcional: el expediente sube arriba lo que falta entregar, y
  // un filtro sobre un campo que la consulta no pidió es `undefined !== "delivered"`,
  // o sea verdadero para todo. Así se colaron 63 pedidos web de más en su día.
  const ventas = [];
  const PAGINA = 500;
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await supabase
      .from("sales")
      .select(`
        id, created_at, total, down_payment, status, due_date, ubicacion, caja, pos_cut_id,
        payments ( id, amount, created_at ),
        sale_items ( id, quantity, unit_price, delivery_status, paquete_booking_id,
                     products ( name ), product_variants ( name, option_type ) )
      `)
      .eq("client_id", id)
      .order("created_at", { ascending: false })
      .range(desde, desde + PAGINA - 1);

    if (error) {
      console.error("Error al leer las compras de la clienta:", error);
      return Response.json({ message: "Error al leer las compras" }, { status: 500 });
    }
    if (!data || data.length === 0) break;
    ventas.push(...data);
    if (data.length < PAGINA) break;
  }

  // Dónde está su mercancía. Se le pregunta a loQueTieneGuardado(), que reparte bien lo
  // empacado y lo guardado aparte; mirar clients.box_1 a pelo enseñaría cajas que ya
  // están vacías y escondería la caja de un producto movido a mano.
  let guardado = [];
  try {
    guardado = await loQueTieneGuardado(id);
  } catch (e) {
    console.error("No se pudo leer lo que tiene guardado:", e);
  }

  // Sus entregas. Se buscan por Instagram porque es lo que guarda `bookings`, igual que
  // hace liberarSiYaNoQuedaNada(); con y sin arroba, porque las dos formas existen.
  let entregas = [];
  if (cliente.instagram) {
    const ig = String(cliente.instagram).replace(/^@/, "");
    const { data, error } = await supabase
      .from("bookings")
      // OJO: cada nombre de aquí viaja a la base. Una columna que no existe —aquí venía
      // `time`, que nunca existió— no deja un hueco: PostgREST rechaza la consulta
      // ENTERA y la lista llega vacía, que se ve igual que una clienta sin entregas.
      .select("id, date, type, delivery_status, address, city, products, envio, amount_due")
      .or(`instagram.ilike.${ig},instagram.ilike.@${ig}`)
      .order("date", { ascending: true });
    // Y si falla, que se sepa. Tragarse el error es lo que dejó esto en una lista
    // vacía durante toda una prueba sin que nada lo dijera.
    if (error) console.error("Error al leer las entregas de la clienta:", error.message);
    entregas = data || [];
  }

  return Response.json({ cliente, ventas, guardado, entregas });
}
