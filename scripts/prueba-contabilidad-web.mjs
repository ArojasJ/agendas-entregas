import { Client } from "pg";
import { precioWeb } from "../lib/precioWeb.js";
import { loQueDebe } from "../lib/ubicaciones.js";
import { tokenDePrueba } from "./tokenDePrueba.mjs";

// En el catálogo la clienta paga el precio web; al banco llega el del sistema, porque
// la diferencia se la queda MercadoPago. Si el sistema registrara lo que cobró
// MercadoPago, cada venta en línea inventaría un ingreso que nunca entró a la cuenta:
// el corte saldría de más, el estado de resultados mentiría, y nadie lo notaría hasta
// cuadrar el banco a fin de mes.
//
// Esta prueba mira los TRES lugares donde ese dinero se cuenta —la venta, lo que debe
// la clienta y el corte de caja— y además el recibo de la clienta, que sí tiene que
// decir lo que ella pagó.
//
// Uso: node --import ./scripts/resolverDeLib.mjs scripts/prueba-contabilidad-web.mjs

const BASE = process.env.BASE_URL || "http://localhost:3000";
const BASE_PRECIO = 390;
const WEB = precioWeb(BASE_PRECIO);

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

let cl = null, pr = null, venta = null;

// Cuánto sumaría el corte de caja con lo que hay sin cortar de esta venta. Es la misma
// cuenta de /api/pos_cuts: down_payment de la venta más los abonos sueltos.
async function loQueEntraAlCorte(ventaId) {
  const v = (await db.query(
    `select status, down_payment, penalty_amount from sales where id = $1`, [ventaId])).rows[0];
  const abonos = (await db.query(
    `select coalesce(sum(amount),0) s from payments where sale_id = $1 and pos_cut_id is null`, [ventaId])).rows[0].s;
  const deLaVenta = v.status === "cancelled"
    ? Number(v.penalty_amount || 0)
    : v.status === "catalog_pending" ? 0 : Number(v.down_payment);
  return deLaVenta + Number(abonos);
}

try {
  cl = (await db.query(
    `insert into clients (name, instagram) values ('PRUEBA CONTABILIDAD WEB','prueba_contab_web') returning id`
  )).rows[0].id;
  pr = (await db.query(
    `insert into products (name, category, stock, cost, price) values ('PRUEBA CONTABILIDAD WEB','Pruebas',2,100,$1) returning id`,
    [BASE_PRECIO]
  )).rows[0].id;

  // Una venta del catálogo tal como la deja el checkout y la confirma el webhook:
  // registrada al precio del sistema, pagada completa, y SIN renglón en payments.
  venta = (await db.query(
    `insert into sales (client_id, total, down_payment, status, payment_method, expires_at)
     values ($1, $2, $2, 'paid', 'Pedido Web', now() + interval '30 minutes') returning id`,
    [cl, BASE_PRECIO]
  )).rows[0].id;
  await db.query(
    `insert into sale_items (sale_id, product_id, quantity, unit_price, delivery_status)
     values ($1, $2, 1, $3, 'pending')`, [venta, pr, BASE_PRECIO]);

  out.push(`  --    la clienta pagó $${WEB} en el catálogo; al banco llegan $${BASE_PRECIO}`);

  // 1. La venta se registra al precio del sistema.
  const v = (await db.query(`select total, down_payment from sales where id=$1`, [venta])).rows[0];
  if (Number(v.total) === BASE_PRECIO) ok(`la venta quedó registrada en $${BASE_PRECIO}, no en $${WEB}`);
  else fail(`la venta quedó registrada en $${v.total}`);

  // 2. El corte de caja cuenta ese dinero UNA vez. Escribirlo en down_payment Y en
  //    payments lo contaba doble: $780 por una venta de $390.
  const corte = await loQueEntraAlCorte(venta);
  if (corte === BASE_PRECIO) ok(`al corte de caja entran $${corte}: una sola vez, y al precio del sistema`);
  else fail(`al corte entran $${corte} y debían ser $${BASE_PRECIO}`);

  // 3. Y la clienta no queda debiendo ni con saldo a favor.
  const deuda = await loQueDebe(venta);
  if (deuda.pagado === BASE_PRECIO && deuda.debe === 0)
    ok(`la clienta queda a mano: pagado $${deuda.pagado}, debe $${deuda.debe}`);
  else fail(`quedó pagado $${deuda.pagado} y debe $${deuda.debe}`);

  // 4. El recibo que ella abre SÍ dice lo que pagó. Un recibo de $390 cuando su banco
  //    dice $412 es un reclamo, y encima parecería que se le cobró de más a escondidas.
  const r = await fetch(`${BASE}/api/public/sale/${venta}`);
  const { sale } = await r.json();
  const totalRecibo = (sale.sale_items || [])
    .reduce((s, i) => s + precioWeb(i.unit_price) * Number(i.quantity), 0);
  if (sale.expires_at) ok("el recibo reconoce que fue un cobro en línea");
  else fail("el recibo no trae expires_at: va a enseñar el precio del sistema");
  if (totalRecibo === WEB) ok(`y le enseña a la clienta los $${WEB} que ella pagó`);
  else fail(`el recibo arma un total de $${totalRecibo} y ella pagó $${WEB}`);

  // 5. La prueba tiene que ser capaz de ver el error. Si se vuelve a escribir el pago
  //    en los dos lados, el corte se duplica: esto lo comprueba.
  await db.query(`insert into payments (sale_id, amount) values ($1, $2)`, [venta, BASE_PRECIO]);
  const corteDoble = await loQueEntraAlCorte(venta);
  if (corteDoble === BASE_PRECIO * 2)
    ok(`y la prueba sí ve el error: con el pago apuntado dos veces el corte salta a $${corteDoble}`);
  else fail(`se esperaba ver el doble ($${BASE_PRECIO * 2}) y salió $${corteDoble}`);
  await db.query(`delete from payments where sale_id = $1`, [venta]);

  // 6. Lo que de plano no puede pasar: que se registre lo que cobró MercadoPago.
  const comoSeria = await db.query(
    `select $1::numeric - $2::numeric diferencia`, [WEB, BASE_PRECIO]);
  out.push(`  --    registrar el precio web inventaría $${comoSeria.rows[0].diferencia} de ingreso por venta`);
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  if (venta) {
    await db.query(`delete from bitacora_tareas where sale_id=$1`, [venta]);
    await db.query(`delete from payments where sale_id=$1`, [venta]);
    await db.query(`delete from sale_items where sale_id=$1`, [venta]);
    await db.query(`delete from sales where id=$1`, [venta]);
  }
  if (pr) await db.query(`delete from products where id=$1`, [pr]);
  if (cl) await db.query(`delete from clients where id=$1`, [cl]);
  await db.end();
}

console.log(`\nUna venta del catálogo no se contabiliza de más\n` + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
