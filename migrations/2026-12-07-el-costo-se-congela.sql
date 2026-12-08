-- El costo se congela en la venta, igual que el precio.
--
-- `sale_items` guardaba a cuánto se VENDIÓ pero no a cuánto COSTÓ, así que para sacar el
-- margen el Dashboard le preguntaba el costo al producto en el momento de abrir el
-- reporte. Dos daños, los dos invisibles:
--
--   1. Cambiar un costo le mueve la ganancia a las ventas viejas. Una bolsa comprada en
--      julio a $200 y vendida en julio en $600 dejó $400. Si en diciembre se vuelve a
--      comprar y el dólar la subió a $260, el reporte de JULIO pasa a decir $340. Nadie
--      tocó esa venta. Hasta hoy pasaba de uno en uno, al corregir un costo a mano; el
--      módulo de Registro de compras cambia 200 a 300 costos en una tarde, cada mes, así
--      que de aquí en adelante cada vuelta de compra reescribiría toda la historia.
--
--   2. Los productos con variante guardan el costo en la VARIANTE y dejan el del producto
--      en cero: los 267 que hay, sin una sola excepción. Como el reporte leía el del
--      producto, esos 1,182 renglones contaban como ganancia completa, sin costo.
--      Medido el 7 de diciembre de 2026: $144,105 de costo invisible en cinco meses, y
--      creciendo —$12,284 en julio contra $36,093 en noviembre—, porque cada vuelta trae
--      más productos con variantes.
--
-- Lo pone la BASE, no las pantallas. Hay cuatro lugares que crean renglones de venta
-- —punto de venta, apartado web, pago en línea y editar venta— y confiar en que los
-- cuatro se acuerden es exactamente como nació `trg_marcar_cuando_se_entrego`.

alter table sale_items add column if not exists costo_unitario numeric;

comment on column sale_items.costo_unitario is
  'Lo que costó UNA pieza el día que se vendió. Lo congela trg_congelar_el_costo al nacer el renglón y ya no se vuelve a tocar: cambiarle el costo al producto no debe moverle la ganancia a una venta vieja. Con variante es el costo de la variante, no el del producto padre, que está en cero.';

create or replace function congelar_el_costo()
returns trigger
language plpgsql
as $$
begin
  -- Quien ya mandó un costo manda: un ajuste o una migración puede saber más que esto.
  if new.costo_unitario is not null then
    return new;
  end if;

  -- Con variante, el costo es el de la variante. El del producto padre está en cero y
  -- tomarlo sería contar la venta como ganancia completa, que es justo lo que pasaba.
  if new.variant_id is not null then
    select v.cost into new.costo_unitario
      from product_variants v where v.id = new.variant_id;
  end if;

  if new.costo_unitario is null and new.product_id is not null then
    select p.cost into new.costo_unitario
      from products p where p.id = new.product_id;
  end if;

  return new;
end;
$$;

-- Solo al INSERTAR. `editarVenta()` nunca le cambia el producto a un renglón que ya
-- existe —actualiza cantidad y precio, y para cambiar de producto borra e inserta—, así
-- que un disparador de UPDATE no haría más que arriesgarse a pisar un costo ya congelado.
drop trigger if exists trg_congelar_el_costo on sale_items;
create trigger trg_congelar_el_costo
  before insert on sale_items
  for each row execute function congelar_el_costo();

-- Los renglones que ya existían. El costo que tuvieron de verdad ya se perdió —no hay
-- registro de lo que valía un producto en julio—, así que se congela el de HOY: el error
-- que ya traen encima se queda, pero deja de crecer con cada vuelta de compra.
--
-- Ojo: para los renglones con variante esto NO deja el número como estaba, lo CORRIGE.
-- El margen de los últimos cinco meses baja $144,105 al aplicarse, y ese es el punto.
update sale_items si
   set costo_unitario = coalesce(v.cost, p.cost)
  from sale_items s2
  left join product_variants v on v.id = s2.variant_id
  left join products p on p.id = s2.product_id
 where s2.id = si.id
   and si.costo_unitario is null;
