-- Registro de compras: la vuelta a Estados Unidos, de abrirla a cuadrarla.
--
-- Cómo se hacía antes: regresaban con las cajas y capturaban producto por producto
-- directo en Inventario, sacando el costo con una calculadora aparte —precio de etiqueta
-- en dólares, más 8% de tax, por lo que costó el dólar esa vuelta—. Al terminar no
-- quedaba nada: ni cuánto se compró en total, ni contra qué comparar los tickets. Si en
-- el camino se perdía o se robaba mercancía, nadie se enteraba nunca.
--
-- Dos tablas y una función. La función es el corazón: captura y suma de stock en UN solo
-- paso, porque capturan tres personas en tres computadoras al mismo tiempo.

create table if not exists compras (
  id            uuid primary key default gen_random_uuid(),
  nombre        text not null,
  -- Lo que costó el dólar ESA vuelta. Se pregunta al abrir y ya no se mueve: cambiarlo
  -- a media captura dejaría la mitad de los renglones calculados con otro número.
  tipo_cambio   numeric not null check (tipo_cambio > 0),
  tax           numeric not null default 0.08 check (tax >= 0),
  estado        text not null default 'abierta' check (estado in ('abierta', 'cerrada')),
  abierta_por   text,
  cerrada_por   text,
  cerrada_at    timestamptz,
  -- Lo que el dueño dice que pasó con la diferencia al cerrar. Una diferencia no es un
  -- robo: puede ser mercancía sin registrar, cosas que no son inventario o un dedazo.
  motivo        text,
  notas         text,
  created_at    timestamptz not null default now()
);

-- Una sola vuelta abierta a la vez. Si cada quien abre la suya, los totales se parten
-- en tres y el coteje contra los tickets deja de servir para nada.
create unique index if not exists compras_una_sola_abierta
  on compras ((estado)) where estado = 'abierta';

create table if not exists compra_items (
  id            uuid primary key default gen_random_uuid(),
  compra_id     uuid not null references compras(id) on delete cascade,
  product_id    uuid references products(id) on delete set null,
  variant_id    uuid references product_variants(id) on delete set null,
  -- El nombre se congela: si el producto se renombra o se borra, la vuelta tiene que
  -- seguir diciendo qué se compró.
  nombre        text not null,
  es_nuevo      boolean not null default false,
  cantidad      integer not null check (cantidad > 0),
  -- Precio de la etiqueta, SIN tax. Es lo que el dueño lee de la prenda.
  costo_usd     numeric not null check (costo_usd >= 0),
  -- Con el tax ya adentro. Es el número que se compara contra los tickets, porque un
  -- ticket americano YA trae el tax sumado y la etiqueta no.
  costo_usd_con_tax numeric not null check (costo_usd_con_tax >= 0),
  -- El costo en pesos, CONGELADO. El mes que entra el dólar va a estar en otro precio y
  -- esta vuelta tiene que seguir diciendo lo que dijo. Misma lección que bookings.envio.
  costo_mxn     numeric not null check (costo_mxn >= 0),
  precio        numeric,
  capturado_por text,
  created_at    timestamptz not null default now()
);

create index if not exists compra_items_por_compra on compra_items (compra_id, created_at desc);

-- Los tickets. Solo el total de cada uno: identificar qué producto salió de qué ticket
-- sería imposible, vienen revueltos en las cajas. En DÓLARES y con el tax ya adentro,
-- que es como los imprime la tienda.
create table if not exists compra_tickets (
  id         uuid primary key default gen_random_uuid(),
  compra_id  uuid not null references compras(id) on delete cascade,
  tienda     text,
  monto_usd  numeric not null check (monto_usd >= 0),
  created_at timestamptz not null default now()
);

create index if not exists compra_tickets_por_compra on compra_tickets (compra_id);

-- Capturar un renglón: guardar el renglón, actualizar costo y precio, y SUMAR el stock.
--
-- Todo en una sola función a propósito. Capturan tres personas a la vez, y leer el stock
-- en un paso y escribirlo en otro pierde capturas sin avisar: los dos leen 5, uno guarda
-- 8 y el otro guarda 7, y las piezas del primero se borran. Aquí se le dice a la base
-- "súmale", que es atómico, y las dos capturas aterrizan.
create or replace function registrar_compra_item(
  p_compra_id  uuid,
  p_product_id uuid,
  p_variant_id uuid,
  p_nombre     text,
  p_es_nuevo   boolean,
  p_cantidad   integer,
  p_costo_usd  numeric,
  p_costo_usd_con_tax numeric,
  p_costo_mxn  numeric,
  p_precio     numeric,
  p_quien      text
) returns compra_items
language plpgsql
as $$
declare
  v_estado text;
  v_fila   compra_items;
begin
  -- Nada entra a una vuelta ya cerrada: ese número ya se cotejó contra los tickets.
  select estado into v_estado from compras where id = p_compra_id for update;
  if v_estado is null then
    raise exception 'La vuelta no existe';
  end if;
  if v_estado <> 'abierta' then
    raise exception 'La vuelta ya se cerró: no se le pueden agregar productos';
  end if;

  insert into compra_items (
    compra_id, product_id, variant_id, nombre, es_nuevo, cantidad,
    costo_usd, costo_usd_con_tax, costo_mxn, precio, capturado_por
  ) values (
    p_compra_id, p_product_id, p_variant_id, p_nombre, p_es_nuevo, p_cantidad,
    p_costo_usd, p_costo_usd_con_tax, p_costo_mxn, p_precio, p_quien
  ) returning * into v_fila;

  if p_variant_id is not null then
    update product_variants
       set stock = coalesce(stock, 0) + p_cantidad,
           cost  = p_costo_mxn,
           price = coalesce(p_precio, price)
     where id = p_variant_id;
  elsif p_product_id is not null then
    update products
       set stock = coalesce(stock, 0) + p_cantidad,
           cost  = p_costo_mxn,
           price = coalesce(p_precio, price)
     where id = p_product_id;
  end if;

  return v_fila;
end;
$$;

-- Deshacer un renglón recién capturado: devuelve el stock que había sumado. El costo NO
-- se revierte —no hay a qué regresarlo, y de todos modos el de esta vuelta es el bueno—.
create or replace function deshacer_compra_item(p_item_id uuid)
returns void
language plpgsql
as $$
declare
  v_item compra_items;
  v_estado text;
begin
  select * into v_item from compra_items where id = p_item_id;
  if v_item.id is null then
    raise exception 'Ese renglón ya no existe';
  end if;

  select estado into v_estado from compras where id = v_item.compra_id;
  if v_estado <> 'abierta' then
    raise exception 'La vuelta ya se cerró: su captura no se puede deshacer';
  end if;

  if v_item.variant_id is not null then
    update product_variants set stock = greatest(coalesce(stock, 0) - v_item.cantidad, 0)
     where id = v_item.variant_id;
  elsif v_item.product_id is not null then
    update products set stock = greatest(coalesce(stock, 0) - v_item.cantidad, 0)
     where id = v_item.product_id;
  end if;

  delete from compra_items where id = p_item_id;
end;
$$;
