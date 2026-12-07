import crypto from "crypto";

const API = "https://api.mercadopago.com";

// El nombre del negocio como sale en el estado de cuenta de la clienta. MercadoPago
// acepta 13 caracteres; más largo no se rechaza, se corta, y un nombre cortado a la
// mitad se reconoce igual de mal que ninguno.
export const DESCRIPCION_EN_LA_TARJETA = "NORESTE CM";

// Los montos viajan como texto con dos decimales; un número suelto lo rechaza.
export function monto(n) {
  return Number(n).toFixed(2);
}

// Entre más sepa MercadoPago de quién compra y qué compra, menos pagos buenos rechaza su
// antifraude. No es cosmético: un rechazo es una venta perdida de una clienta que SÍ
// tenía dinero, y nadie se entera de que pasó.
//
// Aquí abajo va lo que se le manda. Todo esto se verificó contra la API real, porque la
// documentación no lo cubre: `payer.first_name`, `payer.last_name`, `payer.phone`,
// `items[].description`, `items[].category_id` y `items[].picture_url` se aceptan.
// **`additional_info` existe pero no admite nada adentro** —se probaron `payer`,
// `registration_date`, `ip_address`, `platform_id`, `marketplace`, `items` y `shipments`,
// y los siete devolvieron `additionalProperties not allowed`—, así que la fecha de
// registro de la clienta NO se puede mandar por esta API. Ver `scripts/prueba-orden-completa.mjs`.

// La clienta teclea su nombre en un solo campo. MercadoPago quiere nombre y apellido
// aparte, así que se parte por el primer espacio. Quien escribió solo "Ana" se va sin
// apellido: inventarle uno sería peor que no mandarlo.
export function partirNombre(nombre) {
  const limpio = String(nombre || "").trim().replace(/\s+/g, " ");
  if (!limpio) return {};
  const corte = limpio.indexOf(" ");
  if (corte === -1) return { first_name: limpio };
  return { first_name: limpio.slice(0, corte), last_name: limpio.slice(corte + 1) };
}

// MercadoPago pide la lada aparte. Si no son diez dígitos no se adivina dónde parte: se
// manda el teléfono completo sin lada, que es mejor que partirlo mal.
export function partirTelefono(telefono) {
  const digitos = String(telefono || "").replace(/\D/g, "").slice(-10);
  if (digitos.length !== 10) return null;
  return { area_code: digitos.slice(0, 3), number: digitos.slice(3) };
}

// La "industria" del producto. MercadoPago NO valida este campo —se le mandó "ropa" y lo
// aceptó igual—, así que mandar nuestras categorías tal cual sería ruido: su antifraude
// solo reconoce las suyas. Esta tabla las traduce; lo que no esté, es una boutique.
const INDUSTRIAS = {
  "PERFUMES Y LOCIONES": "beauty",
  "PERFUMES Y LOCIONES HOMBRE": "beauty",
  MAKEUP: "beauty",
  SKINCARE: "beauty",
  CABELLO: "beauty",
  HOGAR: "home",
  NAVIDAD: "home",
  TERMOS: "home",
  PAPELERIA: "home",
  BEBES: "baby",
  "NIÑOS": "toys",
  "ELECTRÓNICA": "electronics",
  "ALIMENTOS Y BEBIDAS": "food",
  SUPLEMENTOS: "food",
  MASCOTAS: "pets",
  DEPORTIVO: "sports",
  FLORES: "flowers",
  "FLORERIA": "flowers",
};

export function industriaDe(categoria) {
  return INDUSTRIAS[String(categoria || "").trim().toUpperCase()] || "fashion";
}

// Qué es lo que se está vendiendo, en una línea. Solo 44 de 429 productos traen
// descripción capturada, así que para los demás se arma con lo que sí hay —la variante y
// la categoría— en vez de mandar el campo vacío, que para el antifraude vale lo mismo
// que no mandarlo.
export function describirProducto({ descripcion, variante, categoria, nombre }) {
  const propia = String(descripcion || "").trim().replace(/\s+/g, " ");
  if (propia) return propia.slice(0, 250);
  const partes = [nombre, variante, categoria].map((p) => String(p || "").trim()).filter(Boolean);
  return partes.join(" · ").slice(0, 250) || undefined;
}

// Un campo vacío no es "sin dato": MercadoPago lo valida igual y puede rechazar la orden
// entera por un `picture_url: ""`. Lo que no hay, no se manda.
function sinVacios(obj) {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== "")
  );
}

export function siteUrl() {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://www.norestecm.com").replace(/\/$/, "");
}

// Crea la orden de Checkout Pro y devuelve a dónde mandar a la clienta.
//
// Ojo con dos cosas que la documentación de MercadoPago tiene mal y se verificaron
// contra la API real: los items NO aceptan `unit_measure` ni `total_amount`, y la URL
// de notificación no va aquí — se configura en el panel de la aplicación.
export async function crearOrden({ ventaId, items, emailComprador, totalEsperado, comprador }) {
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN;
  if (!token) throw new Error("Falta MERCADOPAGO_ACCESS_TOKEN");

  const base = siteUrl();

  const res = await fetch(`${API}/v1/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      // Un UUID por intento: si la red falla y se reintenta, MercadoPago no crea dos órdenes
      "X-Idempotency-Key": crypto.randomUUID(),
    },
    body: JSON.stringify({
      type: "online",
      processing_mode: "manual",
      total_amount: monto(totalEsperado),
      // Así es como el webhook sabrá a qué venta corresponde el pago
      external_reference: ventaId,
      expiration_time: "PT30M",
      payer: sinVacios({
        email: emailComprador,
        ...partirNombre(comprador?.nombre),
        phone: partirTelefono(comprador?.telefono) || undefined,
      }),
      items: items.map((i) =>
        sinVacios({
          title: i.title,
          unit_price: monto(i.unit_price),
          quantity: i.quantity,
          description: i.description,
          category_id: i.category_id,
          picture_url: i.picture_url,
        })
      ),
      config: {
        // Lo que la clienta va a leer en el estado de cuenta de su tarjeta. Sin esto le
        // aparece un cargo que no reconoce, y lo que hace entonces es reclamarle al
        // banco: un contracargo cuesta muchísimo más que la comisión de la venta.
        // Máximo 13 caracteres, los demás los corta MercadoPago.
        statement_descriptor: DESCRIPCION_EN_LA_TARJETA,
        online: {
          success_url: `${base}/compra/${ventaId}?pago=ok`,
          pending_url: `${base}/compra/${ventaId}?pago=pendiente`,
          failure_url: `${base}/compra/${ventaId}?pago=fallo`,
          // Al aprobarse el pago, MercadoPago regresa solo a la tienda. Sin esto se queda
          // en su pantalla verde con un "Volver a Noreste" en letra chica que casi nadie
          // ve: la clienta cierra la pestaña creyendo que terminó y nunca llega a su
          // recibo, que es donde le decimos qué sigue.
          //
          // "approved" y NO "all", a propósito: cuando paga en OXXO el resultado es
          // *pendiente* y esa pantalla es la que trae el código de barras para ir a pagar.
          // Arrancársela sería dejarla sin la ficha.
          auto_return: "approved",
        },
      },
    }),
  });

  const data = await res.json();

  if (!res.ok || !data.checkout_url) {
    const detalle = data?.errors?.[0]?.details?.join(" | ")
      || data?.errors?.[0]?.message
      || data?.message
      || `HTTP ${res.status}`;
    throw new Error(`MercadoPago rechazó la orden: ${detalle}`);
  }

  return { ordenId: data.id, checkoutUrl: data.checkout_url };
}
