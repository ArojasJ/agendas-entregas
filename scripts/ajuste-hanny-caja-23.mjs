import { Client } from "pg";

// La caja 23 estaba FÍSICAMENTE vacía, pero el sistema creía que seguía dentro la
// BLUSA CALVIN KLEIN FIRED BRICK M de @hanny_luna29, comprada el 24 de septiembre.
//
// El rastro dice qué pasó: pagó $300 de enganche el 24 de septiembre y los $190
// restantes el 8 de octubre EN PERSONA —ese dinero entró al corte de ese día— y no
// tiene ninguna entrega agendada ni registrada desde el 1 de septiembre. Vino al
// mostrador, pagó y se llevó la blusa; nadie marcó el renglón.
//
// La fecha que se le pone es la del pago en persona, que es el único día del que hay
// constancia de que estuvo aquí. No es un dato inventado, pero tampoco es un acuse:
// si ella recuerda otro día, se cambia.
//
// El disparador trg_marcar_cuando_se_entrego pone now() al cambiar el estado, así que
// la fecha real se corrige en una segunda escritura: el disparador solo mira cuando
// delivery_status cambia, y ahí ya no cambia.

const ITEM = "acf07dd0-4eb2-4365-90ff-8c60ad3bcbf1";
const VENTA = "6542a19f-cfba-4c17-8871-cef4dabd4985";
const NOMBRE = "BLUSA CALVIN KLEIN FIRED BRICK M";
const CUANDO = "2026-10-08T21:57:00Z"; // el pago en persona que entró al corte
const APLICAR = process.argv.includes("--aplicar");

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

try {
  // Antes de escribir, comprobar que el renglón es el que se cree: un id pegado mal
  // marcaría como entregada la mercancía de otra clienta.
  const { rows } = await db.query(
    `select si.id, si.delivery_status, si.delivered_at, si.paquete_booking_id,
            p.name producto, s.caja, s.ubicacion, c.instagram
       from sale_items si
       left join products p on p.id = si.product_id
       join sales s on s.id = si.sale_id
       left join clients c on c.id = s.client_id
      where si.id = $1 and si.sale_id = $2`, [ITEM, VENTA]);

  if (rows.length !== 1) throw new Error("no se encontró el renglón");
  const r = rows[0];
  console.log("renglón     : " + r.producto);
  console.log("clienta     : " + r.instagram);
  console.log("lugar       : " + r.ubicacion + " " + r.caja);
  console.log("estado hoy  : " + r.delivery_status + "   entregado: " + (r.delivered_at ?? "—"));

  if (String(r.producto).trim().toUpperCase() !== NOMBRE) throw new Error("el producto no es el esperado: " + r.producto);
  if (Number(r.caja) !== 23) throw new Error("la venta no está en la caja 23, está en la " + r.caja);
  if (r.paquete_booking_id) throw new Error("el renglón está en un paquete armado; no se toca");
  if (r.delivery_status === "delivered") { console.log("\nYa estaba marcado como entregado. No hay nada que hacer."); process.exit(0); }

  if (!APLICAR) {
    console.log("\nSe marcaría como entregado con fecha " + CUANDO.slice(0, 10) + ".");
    console.log("Nada escrito. Agrega --aplicar para guardarlo.");
    process.exit(0);
  }

  await db.query("begin");
  // 1) El cambio de estado. Aquí el disparador escribe delivered_at = now().
  await db.query(
    `update sale_items set delivery_status='delivered', delivered_by_name=$2 where id=$1`,
    [ITEM, "ajuste — se la llevó al pagar en mostrador"]);
  // 2) La fecha real. El disparador ya no corre porque el estado no cambia.
  await db.query("update sale_items set delivered_at=$2 where id=$1", [ITEM, CUANDO]);
  await db.query("commit");

  const { rows: despues } = await db.query(
    `select si.delivery_status, si.delivered_at, si.delivered_by_name from sale_items si where si.id=$1`, [ITEM]);
  console.log("\nquedó así    : " + despues[0].delivery_status + "   entregado " +
    despues[0].delivered_at.toISOString().slice(0, 16).replace("T", " "));

  // ¿Ya se liberó la caja 23?
  const { rows: caja } = await db.query(
    `select count(*)::int dentro from sales s join sale_items si on si.sale_id=s.id
      where s.ubicacion='caja' and s.caja::int=23
        and s.status not in ('cancelled','pending_payment')
        and si.delivery_status is distinct from 'delivered'
        and si.paquete_booking_id is null`);
  console.log("caja 23      : " + (caja[0].dentro === 0 ? "LIBRE" : "todavía con " + caja[0].dentro + " pieza(s)"));
} catch (e) {
  await db.query("rollback").catch(() => {});
  console.error("\nNo se escribió nada: " + e.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
