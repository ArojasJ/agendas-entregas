import { Client } from "pg";
import fs from "fs";
import { tokenDePrueba } from "./tokenDePrueba.mjs";
import { isoDePrueba } from "./fechaDePrueba.mjs";
import {
  resumenDelCliente, loQueDebeLaVenta, loQuePagaron, ordenarHistorial, repartirTodo,
} from "../lib/deuda.js";

// El expediente de una clienta: los números de arriba y el abono a toda su deuda.
//
// Antes el expediente enseñaba las compras sueltas sin una sola suma, así que para
// contestar "¿cuánto debo?" había que abrir una por una y sumar de cabeza. Y para
// cobrarle había que meterse a cada compra por separado: tres compras de $100 eran tres
// viajes.
//
// Lo que esta prueba cuida es lo que fallaría EN SILENCIO:
//
//   1. Que los totales no cuenten lo cancelado. Una clienta con una venta cancelada de
//      $5,000 aparecería comprando $5,000 que nunca compró.
//   2. Que una deuda NUNCA salga negativa. Una venta pagada de más restaba de la deuda
//      total y el número de arriba dejaba de cuadrar con la suma de abajo.
//   3. Que el abono global NO acepte un peso de más. No existe el saldo a favor: lo que
//      se cobre de más no se puede deshacer con un botón.
//   4. Que lo pendiente salga arriba. Con 40 compras, la que debe queda enterrada.
//
// Uso:
//   node --env-file=.env.local --import ./scripts/resolverDeLib.mjs scripts/prueba-expediente-cliente.mjs

const BASE = process.env.BASE_URL || "http://localhost:3000";
const MARCA = "PRUEBA EXPEDIENTE";

const out = [];
const ok = (m) => out.push("  ok    " + m);
const fail = (m) => { out.push("  FALLA " + m); process.exitCode = 1; };

const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
const token = tokenDePrueba("admin", "Prueba Admin");
const api = (ruta, opciones = {}) =>
  fetch(`${BASE}${ruta}`, {
    ...opciones,
    headers: { "Content-Type": "application/json", "x-panel-token": token, ...(opciones.headers || {}) },
  });

let cliente = null, producto = null, entrega = null;
const ventas = {};

const nuevaVenta = async ({ total, enganche, status, dias = 0, entregado = true }) => {
  const v = (await db.query(
    `insert into sales (client_id, total, down_payment, discount, status, payment_method, created_at)
     values ($1,$2,$3,0,$4,'efectivo', now() - ($5 || ' days')::interval) returning id`,
    [cliente, total, enganche, status, String(dias)]
  )).rows[0].id;
  await db.query(
    `insert into sale_items (sale_id, product_id, quantity, unit_price, delivery_status)
     values ($1,$2,1,$3,$4)`,
    [v, producto, total, entregado ? "delivered" : "pending"]
  );
  return v;
};

const deudaEnLaBase = async (ventaId) => {
  const r = await db.query(
    `select total - down_payment - coalesce((select sum(amount) from payments where sale_id=s.id),0) d
       from sales s where id=$1`, [ventaId]);
  return Number(r.rows[0].d);
};

try {
  producto = (await db.query(
    `insert into products (name, category, stock, cost, price) values ($1,'Pruebas',2,100,300) returning id`,
    [MARCA]
  )).rows[0].id;

  cliente = (await db.query(
    `insert into clients (name, instagram, phone) values ($1,$2,'8711234567') returning id`,
    [MARCA, "@prueba_expediente"]
  )).rows[0].id;

  // Tres deudas de $100, como las que describió el dueño, más ruido que NO debe contar.
  ventas.vieja = await nuevaVenta({ total: 100, enganche: 0, status: "credit", dias: 30 });
  ventas.media = await nuevaVenta({ total: 100, enganche: 0, status: "credit", dias: 20 });
  ventas.nueva = await nuevaVenta({ total: 100, enganche: 0, status: "credit", dias: 10 });
  ventas.pagada = await nuevaVenta({ total: 500, enganche: 500, status: "paid", dias: 5 });
  ventas.cancelada = await nuevaVenta({ total: 5000, enganche: 0, status: "cancelled", dias: 3 });
  // Pagada pero sin entregar: el segundo grupo del orden.
  ventas.sinEntregar = await nuevaVenta({ total: 200, enganche: 200, status: "paid", dias: 1, entregado: false });
  // Y una pagada de MÁS, que es la que sacaba deuda negativa.
  ventas.deMas = await nuevaVenta({ total: 100, enganche: 150, status: "paid", dias: 2 });

  entrega = (await db.query(
    `insert into bookings ("fullName", instagram, phone, date, type, delivery_status)
     values ($1,'@prueba_expediente','8711234567',$2,'domicilio','pendiente') returning id`,
    [MARCA, isoDePrueba()]
  )).rows[0].id;
  ok("clienta de prueba con 3 deudas de $100, una cancelada de $5,000 y una pagada de más");

  // ── 1. El expediente trae todo de un viaje ──
  const exp = await api(`/api/panel/cliente/${cliente}`).then((r) => r.json());
  if (exp.cliente?.id === cliente) ok("la API devuelve a la clienta");
  else fail("la API no devolvió a la clienta");
  if ((exp.ventas || []).length === 7) ok("y sus 7 compras");
  else fail(`devolvió ${(exp.ventas || []).length} compras y son 7`);
  if ((exp.entregas || []).some((e) => e.id === entrega)) ok("y su entrega agendada, sin ir a otra pantalla");
  else fail("no trajo la entrega agendada");
  if (Array.isArray(exp.guardado)) ok("y lo que tiene guardado en la bodega");
  else fail("no trajo lo de la bodega");

  // ── 2. Los totales no cuentan lo cancelado ──
  const r = resumenDelCliente(exp.ventas);
  if (r.cuantas === 6) ok("cuenta 6 compras: la cancelada no es una compra");
  else fail(`cuenta ${r.cuantas} compras y deberían ser 6 (sin la cancelada)`);
  // 100+100+100 de las deudas, 500 pagada, 200 sin entregar y 100 de la pagada de más.
  // Los $5,000 cancelados quedan fuera; si entraran, aquí saldría 6,100.
  if (r.comprado === 1100) ok("ha comprado $1,100: los $5,000 cancelados no entran");
  else fail(`dice que compró $${r.comprado} y son $1,100 — los cancelados se están colando`);
  if (r.deuda === 300) ok("debe $300, la suma de las tres");
  else fail(`dice que debe $${r.deuda} y son $300`);
  if (r.conDeuda === 3) ok("y avisa que son 3 compras con adeudo");
  else fail(`dice ${r.conDeuda} compras con adeudo y son 3`);

  // ── 3. Una deuda nunca es negativa ──
  const deMas = exp.ventas.find((v) => v.id === ventas.deMas);
  if (loQueDebeLaVenta(deMas) === 0) ok("una venta pagada de más debe $0, nunca una cantidad negativa");
  else fail(`la venta pagada de más dice deber ${loQueDebeLaVenta(deMas)}: eso restaría del total`);
  if (loQuePagaron(deMas) === 150) ok("aunque sí reconoce que le entraron $150");
  else fail(`lo pagado salió ${loQuePagaron(deMas)} y fueron 150`);

  // ── 4. Lo pendiente arriba ──
  const orden = ordenarHistorial(exp.ventas);
  const primeras = orden.slice(0, 3).map((v) => v.id);
  if ([ventas.vieja, ventas.media, ventas.nueva].every((id) => primeras.includes(id)))
    ok("las tres que deben salen primero, antes que las pagadas");
  else fail("las compras con adeudo no salen arriba: quedarían enterradas en el historial");
  if (orden[0].id === ventas.vieja) ok("y entre ellas, la más vieja primero: la que lleva más esperando");
  else fail("la deuda más vieja no sale primero");
  if (orden[3].id === ventas.sinEntregar) ok("después la pagada que falta entregar");
  else fail("la compra pagada sin entregar no va en segundo grupo");

  // ── 5. El abono global ──
  const paraTodo = repartirTodo(orden.filter((v) => loQueDebeLaVenta(v) > 0));
  if (paraTodo.length === 3 && paraTodo.every((x) => x.amount === 100))
    ok("repartir todo arma 3 abonos de $100");
  else fail("el reparto automático no armó los 3 abonos de $100");

  // ── 6. Y NO acepta un peso de más ──
  const deMasResp = await api("/api/panel/abono-global", {
    method: "POST",
    body: JSON.stringify({ reparto: [{ sale_id: ventas.vieja, amount: 101 }] }),
  });
  if (deMasResp.status === 409) ok("se niega a abonar $101 a una compra que debe $100");
  else fail(`dejó abonar de más (contestó ${deMasResp.status}): no existe el saldo a favor`);
  if (await deudaEnLaBase(ventas.vieja) === 100) ok("y no tocó nada al negarse");
  else fail("el abono de más alcanzó a escribirse antes de rechazarse");

  // Y tampoco la misma compra dos veces, que por separado pasarían el filtro
  const repetida = await api("/api/panel/abono-global", {
    method: "POST",
    body: JSON.stringify({ reparto: [{ sale_id: ventas.vieja, amount: 60 }, { sale_id: ventas.vieja, amount: 60 }] }),
  });
  if (repetida.status === 400) ok("se niega si la misma compra viene dos veces en el reparto");
  else fail(`aceptó la misma compra repetida (${repetida.status}): juntas se pasan de lo que debe`);

  // ── 7. Pagó todo: tres abonos de un jalón ──
  const todo = await api("/api/panel/abono-global", {
    method: "POST",
    body: JSON.stringify({ reparto: paraTodo }),
  });
  const resTodo = await todo.json();
  if (todo.ok && resTodo.total === 300) ok("abonar los $300 de un jalón sí se acepta");
  else fail(`no se pudo abonar todo: ${resTodo.message || todo.status}`);
  if (resTodo.liquidadas === 3) ok("y liquida las 3 compras solo, sin entrar a cada una");
  else fail(`liquidó ${resTodo.liquidadas} y debían ser 3`);

  const despues = await api(`/api/panel/cliente/${cliente}`).then((x) => x.json());
  if (resumenDelCliente(despues.ventas).deuda === 0) ok("el expediente ya dice que no debe nada");
  else fail(`sigue diciendo que debe $${resumenDelCliente(despues.ventas).deuda}`);
  const estados = await db.query(`select status from sales where id = any($1)`, [[ventas.vieja, ventas.media, ventas.nueva]]);
  if (estados.rows.every((x) => x.status === "paid")) ok("y en la base las tres quedaron en 'paid'");
  else fail("alguna quedó en 'credit' con la deuda en cero");

  // ── 8. Un abono parcial se reparte como diga la persona ──
  const parcial = await nuevaVenta({ total: 100, enganche: 0, status: "credit", dias: 1 });
  ventas.parcial = parcial;
  const mitad = await api("/api/panel/abono-global", {
    method: "POST",
    body: JSON.stringify({ reparto: [{ sale_id: parcial, amount: 40 }] }),
  });
  const resMitad = await mitad.json();
  if (mitad.ok && resMitad.liquidadas === 0) ok("un abono parcial se registra sin liquidar la compra");
  else fail(`el abono parcial salió mal: ${resMitad.message || mitad.status}`);
  if (await deudaEnLaBase(parcial) === 60) ok("y queda debiendo los $60 que faltan");
  else fail(`después del abono parcial debe ${await deudaEnLaBase(parcial)} y deberían ser 60`);

  // ── 9. Que las consultas sigan pidiendo lo que se filtra ──
  const fuente = fs.readFileSync("app/api/panel/cliente/[id]/route.js", "utf8");
  if (/sale_items\s*\([^)]*delivery_status/.test(fuente))
    ok("el expediente sigue pidiendo delivery_status, que es por donde filtra lo no entregado");
  else fail("dejó de pedir delivery_status: 'falta entregar' se volvería verdadero para todo");

  const pantalla = fs.readFileSync("app/panel/clientes/[id]/page.js", "utf8");
  if (/from "@\/lib\/deuda"/.test(pantalla) && !/supabaseAdmin/.test(pantalla))
    ok("la pantalla usa lib/deuda.js y no arrastra la llave de servicio al navegador");
  else fail("la pantalla dejó de usar lib/deuda.js, o metió supabaseAdmin al navegador");
} catch (e) {
  fail("se rompió la prueba: " + e.message);
} finally {
  const ids = Object.values(ventas).filter(Boolean);
  if (ids.length > 0) {
    await db.query(`delete from payments where sale_id = any($1)`, [ids]);
    await db.query(`delete from sale_items where sale_id = any($1)`, [ids]);
    await db.query(`delete from sales where id = any($1)`, [ids]);
  }
  if (entrega) await db.query(`delete from bookings where id=$1`, [entrega]);
  if (producto) await db.query(`delete from products where id=$1`, [producto]);
  if (cliente) {
    await db.query(`delete from bitacora where client_id=$1`, [cliente]).catch(() => {});
    await db.query(`delete from clients where id=$1`, [cliente]);
  }
  out.push("  --    datos de prueba eliminados");
  await db.end();
}

console.log("\nEl expediente de una clienta\n" + out.join("\n"));
console.log(process.exitCode ? "\nHay fallas." : "\nTodo bien.");
setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
