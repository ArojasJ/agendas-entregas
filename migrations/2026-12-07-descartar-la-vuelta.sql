-- Descartar una vuelta entera, deshaciendo todo lo que tocó.
--
-- Capturar NO es inocuo: cada renglón le suma stock de verdad a un producto de verdad y
-- le reescribe el costo. Borrar el registro a secas dejaría las piezas inventadas dentro
-- del inventario y el costo viejo perdido — mercancía fantasma que nadie podría explicar.
--
-- Hace falta para dos cosas, y la segunda es la grave:
--
--   1. ensayar el módulo sin ensuciar el inventario, y
--   2. **el dólar mal tecleado**. Se pregunta UNA vez y ya no se mueve, así que un 1.95
--      en vez de 19.50 deja los 50 renglones con el costo diez veces abajo, y hasta hoy
--      la única salida era darle "deshacer" cincuenta veces, de uno en uno.
--
-- Para que deshacer devuelva el costo —y no solo el stock— el renglón tiene que
-- acordarse de cómo estaba el producto ANTES de tocarlo.

alter table compra_items add column if not exists costo_anterior  numeric;
alter table compra_items add column if not exists precio_anterior numeric;

comment on column compra_items.costo_anterior is
  'Lo que costaba el producto (o su variante) justo antes de este renglón. Es lo único que permite deshacer de verdad: sin esto, descartar una vuelta devolvería las piezas pero dejaría el costo equivocado para siempre.';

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
  v_costo  numeric;
  v_precio numeric;
begin
  -- Nada entra a una vuelta ya cerrada: ese número ya se cotejó contra los tickets.
  select estado into v_estado from compras where id = p_compra_id for update;
  if v_estado is null then
    raise exception 'La vuelta no existe';
  end if;
  if v_estado <> 'abierta' then
    raise exception 'La vuelta ya se cerró: no se le pueden agregar productos';
  end if;

  -- Cómo estaba ANTES. Se lee con FOR UPDATE: capturan tres personas a la vez y entre
  -- leer y escribir no puede colarse nadie, o el "anterior" que se guarda sería el de
  -- otro renglón y deshacer dejaría un costo inventado.
  if p_variant_id is not null then
    select cost, price into v_costo, v_precio from product_variants where id = p_variant_id for update;
  elsif p_product_id is not null then
    select cost, price into v_costo, v_precio from products where id = p_product_id for update;
  end if;

  insert into compra_items (
    compra_id, product_id, variant_id, nombre, es_nuevo, cantidad,
    costo_usd, costo_usd_con_tax, costo_mxn, precio, capturado_por,
    costo_anterior, precio_anterior
  ) values (
    p_compra_id, p_product_id, p_variant_id, p_nombre, p_es_nuevo, p_cantidad,
    p_costo_usd, p_costo_usd_con_tax, p_costo_mxn, p_precio, p_quien,
    v_costo, v_precio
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

-- Deshacer un renglón: le devuelve las piezas al inventario Y le regresa el costo que
-- tenía. Antes solo devolvía el stock, y el costo se quedaba con el de la vuelta.
create or replace function deshacer_compra_item(p_item_id uuid)
returns void
language plpgsql
as $$
declare
  v_item   compra_items;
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
    update product_variants
       set stock = greatest(coalesce(stock, 0) - v_item.cantidad, 0),
           cost  = coalesce(v_item.costo_anterior, cost),
           price = coalesce(v_item.precio_anterior, price)
     where id = v_item.variant_id;
  elsif v_item.product_id is not null then
    update products
       set stock = greatest(coalesce(stock, 0) - v_item.cantidad, 0),
           cost  = coalesce(v_item.costo_anterior, cost),
           price = coalesce(v_item.precio_anterior, price)
     where id = v_item.product_id;
  end if;

  delete from compra_items where id = p_item_id;
end;
$$;

-- Descartar la vuelta entera.
--
-- Deshace renglón por renglón, **del más nuevo al más viejo**. El orden importa: si el
-- mismo producto se capturó dos veces, su costo anterior solo es el bueno si se deshacen
-- al revés de como entraron. Al derecho, el segundo renglón dejaría el costo del primero.
create or replace function descartar_compra(p_compra_id uuid)
returns table (renglones integer, piezas integer, productos_borrados integer)
language plpgsql
as $$
declare
  v_item    compra_items;
  v_items   integer := 0;
  v_piezas  integer := 0;
  v_nuevos  integer := 0;
  v_nuevo   uuid;
  v_ids     uuid[];
begin
  if not exists (select 1 from compras where id = p_compra_id) then
    raise exception 'La vuelta no existe';
  end if;

  -- Los productos que NACIERON en esta vuelta: si se descarta, no deberían quedarse
  -- rondando en el inventario. Se apuntan antes de borrar los renglones.
  select array_agg(distinct product_id) into v_ids
    from compra_items where compra_id = p_compra_id and es_nuevo and product_id is not null;

  for v_item in
    select * from compra_items where compra_id = p_compra_id order by created_at desc, id desc
  loop
    if v_item.variant_id is not null then
      update product_variants
         set stock = greatest(coalesce(stock, 0) - v_item.cantidad, 0),
             cost  = coalesce(v_item.costo_anterior, cost),
             price = coalesce(v_item.precio_anterior, price)
       where id = v_item.variant_id;
    elsif v_item.product_id is not null then
      update products
         set stock = greatest(coalesce(stock, 0) - v_item.cantidad, 0),
             cost  = coalesce(v_item.costo_anterior, cost),
             price = coalesce(v_item.precio_anterior, price)
       where id = v_item.product_id;
    end if;
    v_items  := v_items + 1;
    v_piezas := v_piezas + v_item.cantidad;
  end loop;

  delete from compra_items  where compra_id = p_compra_id;
  delete from compra_tickets where compra_id = p_compra_id;
  delete from compras        where id = p_compra_id;

  -- Un producto nacido aquí se va con la vuelta, PERO solo si nadie lo vendió ni le
  -- colgó variantes: borrar algo que ya tiene historia sería mucho peor que dejarlo.
  foreach v_nuevo in array coalesce(v_ids, array[]::uuid[]) loop
    if not exists (select 1 from sale_items   where product_id = v_nuevo)
   and not exists (select 1 from compra_items where product_id = v_nuevo)
   and not exists (select 1 from product_variants where product_id = v_nuevo) then
      delete from products where id = v_nuevo;
      v_nuevos := v_nuevos + 1;
    end if;
  end loop;

  return query select v_items, v_piezas, v_nuevos;
end;
$$;
