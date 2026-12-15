import { supabaseAdmin as supabase } from "@/lib/supabaseAdmin";
import { getPanelSession } from "@/lib/panelAuth";


async function uploadImage(base64Data, productName) {
  if (!base64Data || !base64Data.startsWith("data:image")) return base64Data;

  try {
    const [metadata, base64String] = base64Data.split(",");
    const extension = metadata.split(";")[0].split("/")[1] || "jpg";
    const buffer = Buffer.from(base64String, "base64");
    
    // Limpiar nombre del producto para el archivo
    const safeName = (productName || 'product').toLowerCase().replace(/[^a-z0-9]/g, '-');
    const path = `${Date.now()}-${safeName}.${extension}`;
    
    const { error } = await supabase.storage
      .from("products")
      .upload(path, buffer, {
        contentType: `image/${extension}`,
        upsert: true
      });

    if (error) {
      console.error("Error uploading to storage:", error);
      return base64Data; // Fallback
    }

    const { data: { publicUrl } } = supabase.storage
      .from("products")
      .getPublicUrl(path);

    return publicUrl;
  } catch (err) {
    console.error("Upload process error:", err);
    return base64Data;
  }
}

// GET: Obtener los productos.
//
// Por omisión siguen saliendo TODOS, porque Inventario y Categorías los necesitan: ahí se
// recaptura lo agotado en cada vuelta a Estados Unidos y ahí se ve la historia completa.
//
// Pero son 2,398 productos —1.17 MB— de los cuales solo 432 tienen existencias, y el
// Punto de venta ni siquiera enseña la lista hasta que alguien teclea dos letras: se
// bajaba el catálogo entero para una pantalla que arranca vacía. Para eso están:
//
//   ?conStock=1  → solo lo que se puede vender hoy (el producto, o alguna de sus variantes)
//   ?q=<texto>   → busca en TODO el catálogo, agotados incluidos, y devuelve pocos
//
// Los dos juntos son el Punto de venta: arranca con lo vendible para que buscar sea
// instantáneo, y cuando lo que se teclea no está en esa lista le pregunta a la base.
// Así lo agotado se sigue pudiendo encontrar sin bajarlo de a gratis 2,398 veces.
export async function GET(req) {
  const session = getPanelSession(req);
  if (!session) {
    return Response.json({ message: "No autorizado" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const soloConStock = searchParams.get("conStock") === "1";
  const busca = (searchParams.get("q") || "").trim();

  const variantFields = "product_variants(id, name, stock, price, cost, barcode, option_type, image_url, images)";
  const baseFields = "id, name, category, stock, barcode, cost, price, description, image_url, images, created_at, created_by_staff_id";
  const selectFields = `${baseFields}, ${variantFields}`;

  // Los 267 productos con variante guardan el stock EN LA VARIANTE y dejan el del padre
  // en cero. Preguntar nada más por `products.stock > 0` los dejaría a todos fuera, que es
  // justo el error que ya costó caro con el costo. Así que primero se pregunta qué
  // productos tienen alguna variante con piezas.
  let idsConVariante = [];
  if (soloConStock) {
    const { data: vivas, error: errVar } = await supabase
      .from("product_variants")
      .select("product_id")
      .gt("stock", 0);
    if (errVar) {
      console.error("Error al leer variantes con stock:", errVar);
      return Response.json({ message: "Error al leer inventario" }, { status: 500 });
    }
    idsConVariante = [...new Set((vivas || []).map((v) => v.product_id).filter(Boolean))];
  }

  // Las comas y los paréntesis parten el filtro `or` de PostgREST a la mitad.
  const limpio = busca.replace(/[,()*]/g, " ").trim();

  // Buscar también por el nombre y el código de la VARIANTE. En el Punto de venta se
  // teclea "negra" o se escanea el código de un color, no el del producto padre: una
  // búsqueda que solo mire `products` contesta "sin coincidencias" sobre algo que existe.
  let idsPorVariante = [];
  if (limpio) {
    const { data: vs } = await supabase
      .from("product_variants")
      .select("product_id")
      .or(`name.ilike.%${limpio}%,barcode.eq.${limpio}`)
      .limit(200);
    idsPorVariante = [...new Set((vs || []).map((v) => v.product_id).filter(Boolean))];
  }

  const allProducts = [];
  let from = 0;
  const pageSize = 500;
  let fetchError = null;

  while (true) {
    let query = supabase.from("products").select(selectFields);

    if (soloConStock) {
      query = idsConVariante.length
        ? query.or(`stock.gt.0,id.in.(${idsConVariante.join(",")})`)
        : query.gt("stock", 0);
    }

    if (busca) {
      if (!limpio) break;
      const partes = [`name.ilike.%${limpio}%`, `barcode.eq.${limpio}`];
      if (idsPorVariante.length) partes.push(`id.in.(${idsPorVariante.join(",")})`);
      query = query.or(partes.join(","));
    }

    const { data, error } = await query
      .order("name", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) { fetchError = error; break; }
    if (!data || data.length === 0) break;
    allProducts.push(...data);
    if (data.length < pageSize) break;
    if (busca) break; // buscando no se pagina: lo que no salió en 500 no lo va a teclear nadie
    from += pageSize;
  }

  if (fetchError) {
    console.error("Error al obtener productos:", fetchError);
    return Response.json({ message: "Error al leer inventario" }, { status: 500 });
  }

  // Un producto con variantes vale por sus variantes, NO por el stock del padre: ese
  // número se quedó viejo en 206 productos —dicen tener piezas mientras todos sus colores
  // están en cero—. El mostrador ya lo sabe (suma las variantes y los pinta "Agotado");
  // si la base no usa la misma regla, se bajan 206 renglones que nadie puede vender.
  const sePuedeVender = (p) => {
    const vs = p.product_variants || [];
    return vs.length ? vs.some((v) => Number(v.stock) > 0) : Number(p.stock) > 0;
  };
  const productosFiltrados = soloConStock ? allProducts.filter(sePuedeVender) : allProducts;

  // OPTIMIZACIÓN CRÍTICA: Si la imagen es Base64 (pesada), la removemos de la lista
  // para evitar colapsar la conexión. El usuario deberá re-subirla para que sea una URL.
  const optimizedProducts = productosFiltrados.map(p => {
    if (p.image_url && p.image_url.startsWith("data:image")) {
      return { ...p, image_url: null, _hasLegacyImage: true };
    }
    return p;
  });

  return Response.json({ products: optimizedProducts });
}

// POST: Crear un nuevo producto
export async function POST(req) {
  const session = getPanelSession(req);
  if (!session) {
    return Response.json({ message: "No autorizado" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { name, category, stock, barcode, cost, price, image_url, description, images } = body;

    if (!name || cost === undefined || price === undefined) {
      return Response.json({ message: "Faltan campos obligatorios (nombre, costo, precio)." }, { status: 400 });
    }

    // Validar código de barras único
    if (barcode) {
      const { data: existing } = await supabase
        .from("products")
        .select("id, name")
        .eq("barcode", barcode)
        .single();

      if (existing) {
        return Response.json({
          message: `El código de barras ${barcode} ya está en uso por el producto: ${existing.name}`
        }, { status: 400 });
      }
    }

    // Procesar imagen principal y fotos extra
    const finalImageUrl = await uploadImage(image_url, name);
    const finalImages = await Promise.all((images || []).map(img => uploadImage(img, name)));

    const { data, error } = await supabase
      .from("products")
      .insert([
        {
          name,
          category: category || "General",
          stock: Number(stock) || 0,
          barcode: barcode || null,
          cost: Number(cost),
          price: Number(price),
          image_url: finalImageUrl || null,
          images: finalImages.length > 0 ? finalImages : [],
          description: description || null,
          created_at: new Date().toISOString(),
          created_by_staff_id: session.staffId || null
        },
      ])
      .select()
      .single();

    if (error) {
      console.error(error);
      return Response.json({ message: "No se pudo registrar el producto: " + error.message, errorDetails: error }, { status: 500 });
    }

    return Response.json({ message: "Producto registrado.", product: data });
  } catch (err) {
    console.error(err);
    return Response.json({ message: "Error en el servidor." }, { status: 500 });
  }
}

// PATCH: Actualizar producto
export async function PATCH(req) {
  const session = getPanelSession(req);
  if (!session) {
    return Response.json({ message: "No autorizado" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { id, name, category, stock, barcode, cost, price, image_url, description, images, skipStockAudit } = body;

    if (!id) return Response.json({ message: "Falta id" }, { status: 400 });

    const updateData = {};
    if (name !== undefined) updateData.name = name;
    if (category !== undefined) updateData.category = category;
    if (stock !== undefined) updateData.stock = Number(stock);
    if (barcode !== undefined) updateData.barcode = barcode;
    if (cost !== undefined) updateData.cost = Number(cost);
    if (price !== undefined) updateData.price = Number(price);
    if (description !== undefined) updateData.description = description;

    if (image_url !== undefined && image_url && image_url.startsWith("data:image")) {
      updateData.image_url = await uploadImage(image_url, name || id);
    } else if (image_url !== undefined) {
      updateData.image_url = image_url;
    }

    if (images !== undefined) {
      updateData.images = await Promise.all((images || []).map(img => uploadImage(img, name || id)));
    }

    // Validar código de barras único (si cambió)
    if (barcode) {
      const { data: existing } = await supabase
        .from("products")
        .select("id, name")
        .eq("barcode", barcode)
        .neq("id", id)
        .single();
      
      if (existing) {
        return Response.json({ 
          message: `El código de barras ${barcode} ya está siendo usado por: ${existing.name}` 
        }, { status: 400 });
      }
    }

    // 1. Obtener el producto actual para ver si el stock cambió
    const { data: currentProduct } = await supabase
      .from("products")
      .select("stock")
      .eq("id", id)
      .single();

    // 2. Realizar la actualización del producto
    const { data, error } = await supabase
      .from("products")
      .update(updateData)
      .eq("id", id)
      .select()
      .single();

    if (error) {
      return Response.json({ message: "Error al actualizar." }, { status: 500 });
    }

    // 3. Registrar el log de stock si la cantidad cambió
    if (stock !== undefined && currentProduct && Number(currentProduct.stock) !== Number(stock)) {
      const oldStock = Number(currentProduct.stock);
      const newStock = Number(stock);
      const diff = newStock - oldStock;
      const action = diff > 0 ? "stock_add" : "stock_remove";
      try {
        await supabase.from("stock_logs").insert([{
          product_id: id,
          old_stock: oldStock,
          new_stock: newStock,
          reason: "manual_update",
          staff_id: session.staffId || null,
          staff_name: session.displayName || session.username || null,
          created_at: new Date().toISOString(),
        }]);
      } catch (logErr) {
        console.error("No se pudo registrar log de stock:", logErr);
      }
      if (!skipStockAudit) {
        try {
          await supabase.from("audit_logs").insert([{
            action,
            entity_type: "product",
            entity_id: String(id),
            entity_snapshot: {
              product_name: data.name,
              old_stock: oldStock,
              new_stock: newStock,
              diff: Math.abs(diff),
            },
            staff_id: session.staffId ? String(session.staffId) : null,
            staff_name: session.displayName || session.username || null,
            staff_role: session.role || null,
          }]);
        } catch (auditErr) {
          console.error("No se pudo registrar audit log de stock:", auditErr);
        }
      }
    }

    return Response.json({ message: "Actualizado.", product: data });
  } catch (err) {
    return Response.json({ message: "Error en servidor." }, { status: 500 });
  }
}

// DELETE: Borrar producto
export async function DELETE(req) {
  const session = getPanelSession(req);
  if (!session) {
    return Response.json({ message: "No autorizado" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");

  if (!id) return Response.json({ message: "Falta id" }, { status: 400 });

  // Snapshot antes de borrar
  const { data: productSnapshot } = await supabase
    .from("products")
    .select("*, product_variants(*)")
    .eq("id", id)
    .single();

  const { error } = await supabase.from("products").delete().eq("id", id);

  if (error) {
    return Response.json({ message: "No se pudo eliminar el producto." }, { status: 500 });
  }

  // Registrar en audit_logs
  await supabase.from("audit_logs").insert([{
    action: "delete_product",
    entity_type: "product",
    entity_id: String(id),
    entity_snapshot: productSnapshot || null,
    staff_id: session.staffId ? String(session.staffId) : null,
    staff_name: session.displayName || session.username || null,
    staff_role: session.role || null,
  }]);

  return Response.json({ message: "Producto eliminado correctamente." });
}
