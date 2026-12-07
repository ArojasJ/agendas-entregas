import { supabaseAdmin as supabase } from "@/lib/supabaseAdmin";

export async function GET(req, { params }) {
  const { id } = await params;
  if (!id) return Response.json({ message: "ID requerido" }, { status: 400 });

  // Ojo: lo de adentro de este texto NO es código, es la consulta que viaja a la base.
  // Un comentario aquí dentro se manda tal cual y la consulta deja de parsear: el recibo
  // contesta 404 y la clienta ve "no encontramos tu compra" después de haber pagado.
  //
  // `phone` va para que el botón de "Agendar mi entrega" llegue con sus datos ya llenos:
  // quien paga en línea no habló con nadie, y volver a pedirle los tres datos que acaba
  // de teclear es justo donde se abandona. Lo ve quien tenga el link de SU recibo, que ya
  // enseña su nombre, su Instagram y todo lo que compró.
  const { data: sale, error } = await supabase
    .from("sales")
    .select(`
      id,
      created_at,
      total,
      down_payment,
      status,
      payment_method,
      due_date,
      discount,
      expires_at,
      clients ( name, instagram, phone ),
      sale_items (
        id,
        quantity,
        unit_price,
        delivery_status,
        products ( name, image_url )
      ),
      payments ( id, amount, created_at )
    `)
    .eq("id", id)
    .single();

  if (error || !sale) {
    console.error("[public/sale] error:", error);
    return Response.json({ message: "Venta no encontrada", detail: error?.message }, { status: 404 });
  }

  return Response.json({ sale });
}
