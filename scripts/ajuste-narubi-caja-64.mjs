import { Client } from "pg";

// La caja 64 estaba FÍSICAMENTE vacía, pero el sistema creía que seguía dentro la
// GORRA POLO AZUL de @cr_narubi, comprada el 11 de noviembre.
//
// El 24 de noviembre le armaron un paquete de paquetería con 23 piezas: prácticamente
// todo lo que tenía guardado. La gorra se quedó fuera, y con razón, porque ese día
// todavía debía $80 de ella. Los pagó al día siguiente, el 25, y entonces la metieron
// al paquete con lo demás —pero nadie lo registró.
//
// Por eso NO se marca como entregada: el paquete sigue pendiente, no ha salido de la
// bodega. Decir "entregada" sería decir que la clienta ya la tiene en su casa. Lo que
// corresponde es meterla al paquete, que es donde está.
//
// Se escribe también en la tarjeta del paquete (bookings.products): el repartidor lee
// de ahí lo que lleva, y una tarjeta que no coincide con el bulto es un reclamo.
//
// El adeudo del paquete no se toca: la gorra está pagada, así que no cambia nada. Y de
// todos modos bookings.amount_due es una foto vieja que solo se refresca volviendo a
// armar el paquete.

const ITEM = "d74f074f";            // la venta de la gorra, por prefijo
const PAQUETE = "3d0aa13a-9bd3-4683-9c32-df7cb72a5118";
const NOMBRE = "GORRA POLO AZUL";
const APLICAR = process.argv.includes("--aplicar");

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

try {
  const { rows } = await db.query(
    `select si.id, si.quantity, si.delivery_status, si.paquete_booking_id,
            p.name producto, s.caja, s.ubicacion, s.id sale_id,
            s.total::numeric total, s.down_payment::numeric dp,
            coalesce((select sum(pa.amount) from payments pa where pa.sale_id=s.id),0)::numeric pagos,
            c.instagram, c.id client_id
       from sale_items si
       left join products p on p.id = si.product_id
       join sales s on s.id = si.sale_id
       left join clients c on c.id = s.client_id
      where s.id::text like $1 || '%'
        and si.delivery_status is distinct from 'delivered'
        and si.paquete_booking_id is null`, [ITEM]);

  if (rows.length !== 1) throw new Error("se esperaba un renglón y llegaron " + rows.length);
  const r = rows[0];
  const debe = Number(r.total) - Number(r.dp) - Number(r.pagos);

  console.log("renglón  : " + r.producto + "  x" + r.quantity);
  console.log("clienta  : " + r.instagram);
  console.log("lugar    : " + r.ubicacion + " " + r.caja + "   debe de esa compra: " + debe);

  if (String(r.producto).trim().toUpperCase() !== NOMBRE) throw new Error("el producto no es el esperado: " + r.producto);
  if (Number(r.caja) !== 64) throw new Error("la venta no está en la caja 64, está en la " + r.caja);

  // El paquete tiene que existir, ser de ella y NO haber salido todavía.
  const { rows: pq } = await db.query(
    `select b.id, b.date, b.type, b.delivery_status, b.delivered_at, b.products
       from bookings b where b.id = $1`, [PAQUETE]);
  if (pq.length !== 1) throw new Error("no se encontró el paquete");
  const k = pq[0];
  console.log("paquete  : " + k.type + " del " + k.date.toISOString().slice(0, 10) + "   estado " + k.delivery_status);
  if (k.delivery_status === "entregado" || k.delivered_at)
    throw new Error("ese paquete YA se entregó: meterle algo diría que salió lo que no salió");

  const yaDentro = await db.query(
    `select count(*)::int n from sale_items si join sales s on s.id=si.sale_id
      where si.paquete_booking_id=$1 and s.client_id=$2`, [PAQUETE, r.client_id]);
  if (yaDentro.rows[0].n === 0) throw new Error("ese paquete no trae nada de esta clienta");
  console.log("           ya trae " + yaDentro.rows[0].n + " piezas suyas");

  if (!APLICAR) {
    console.log("\nSe metería la gorra al paquete y se agregaría a la tarjeta.");
    console.log("Nada escrito. Agrega --aplicar para guardarlo.");
    process.exit(0);
  }

  const renglonTarjeta = r.quantity + "x " + r.producto;
  await db.query("begin");
  await db.query("update sale_items set paquete_booking_id=$2 where id=$1", [r.id, PAQUETE]);
  if (!String(k.products || "").includes(String(r.producto).trim())) {
    const nuevo = String(k.products || "").trimEnd() + "\n" + renglonTarjeta;
    await db.query("update bookings set products=$2 where id=$1", [PAQUETE, nuevo.trim()]);
  }
  await db.query("commit");
  console.log("\nmetida al paquete y escrita en la tarjeta: " + renglonTarjeta);

  // ¿Se liberó la 64? Y si ya no le queda nada en caja, su ficha tampoco debe apartarla.
  const dentro = await db.query(
    `select count(*)::int n from sales s join sale_items si on si.sale_id=s.id
      where s.ubicacion='caja' and s.caja::int=64
        and s.status not in ('cancelled','pending_payment')
        and si.delivery_status is distinct from 'delivered'
        and si.paquete_booking_id is null`);
  console.log("caja 64  : " + (dentro.rows[0].n === 0 ? "sin mercancía dentro" : "todavía con " + dentro.rows[0].n));

  const suyo = await db.query(
    `select count(*)::int n from sales s join sale_items si on si.sale_id=s.id
      where s.client_id=$1 and s.status not in ('cancelled','pending_payment')
        and si.delivery_status is distinct from 'delivered'
        and si.paquete_booking_id is null`, [r.client_id]);
  if (dentro.rows[0].n === 0 && suyo.rows[0].n === 0) {
    const { rows: fi } = await db.query("select box_1, box_2 from clients where id=$1", [r.client_id]);
    if (String(fi[0].box_1).trim() === "64" && !fi[0].box_2) {
      await db.query("update clients set box_1=null where id=$1", [r.client_id]);
      console.log("ficha    : se le quitó la caja 64 (ya no tiene nada suelto en bodega)");
    } else {
      console.log("ficha    : dice box_1=" + fi[0].box_1 + " box_2=" + fi[0].box_2 + " — no se toca, revísala a mano");
    }
  }
} catch (e) {
  await db.query("rollback").catch(() => {});
  console.error("\nNo se escribió nada: " + e.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
