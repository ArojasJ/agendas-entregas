-- El lugar de UN producto, cuando no cabe donde está lo demás.
--
-- Se vende un espejo grande junto con tres blusas: las blusas caben en la caja 54 y el
-- espejo no. Hasta hoy había que elegir un solo lugar para TODA la venta, así que o se
-- mandaba todo al estante o se anotaba una caja donde el espejo no está. Las dos
-- respuestas mandan a alguien a buscar al lugar equivocado.
--
-- El dato ya existía: sale_items.ubicacion y sale_items.caja viven ahí desde
-- 2026-11-14-lugar-por-producto.sql, y loQueTieneGuardado() ya sabe enseñar una compra
-- repartida en dos cajas. Lo que faltaba era poder ESCRIBIRLO, porque el disparador
-- trg_bajar_lugar_a_los_productos copia el lugar de la venta a todos sus productos en
-- cada escritura: un producto movido a mano se le borraba al siguiente guardado, sin
-- avisar. Aquella migración lo dejó escrito: "el día que una pantalla guarde el lugar
-- de UN producto por su cuenta, hay que quitar este disparador". Este es ese día, pero
-- en vez de quitarlo se le enseña a respetar.
--
-- LA VENTA SIGUE MANDANDO POR DEFAULT, que es como se trabaja casi siempre: todo junto.
-- Lo único que cambia es que un producto puede declarar que tiene lugar PROPIO, y
-- entonces el disparador lo deja en paz. Así:
--
--   · Vendes normal            → todos heredan el lugar de la venta, igual que hoy
--   · Mueves el espejo         → solo el espejo cambia, y queda marcado
--   · Mueves la venta completa → los demás se van, el espejo se queda donde lo pusiste
--   · Lo vuelves a juntar      → se le quita la marca y vuelve a seguir a la venta
--
-- NO TOCA NADA DEL DINERO: ni ventas, ni totales, ni enganches, ni abonos, ni cobranza,
-- ni cortes de caja. Esta migración solo habla de en qué parte de la bodega está una
-- cosa.
--
-- Se puede correr varias veces sin hacer daño.

alter table sale_items
  add column if not exists lugar_propio boolean not null default false;

comment on column sale_items.lugar_propio is
  'Verdadero cuando alguien le dio a ESTE producto un lugar distinto al de su venta, a propósito. Mientras sea verdadero, trg_bajar_lugar_a_los_productos no le pisa ubicacion/caja. Falso —lo normal— significa que sigue a su venta.';

-- ── La venta sigue mandando, salvo sobre quien tiene lugar propio ──
--
-- El único cambio contra la versión de noviembre es el "and lugar_propio = false". Sin
-- esa línea, mover la venta de caja se llevaría al espejo de regreso y nadie se
-- enteraría hasta ir a buscarlo.
create or replace function bajar_lugar_a_los_productos()
returns trigger as $$
begin
  if new.ubicacion is distinct from old.ubicacion
     or new.caja is distinct from old.caja then
    update sale_items
       set ubicacion = new.ubicacion,
           caja      = new.caja
     where sale_id = new.id
       and lugar_propio = false;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_bajar_lugar_a_los_productos on sales;
create trigger trg_bajar_lugar_a_los_productos
  after update on sales
  for each row execute function bajar_lugar_a_los_productos();

-- trg_heredar_lugar_de_la_compra se queda igual: un producto nuevo nace sin lugar
-- propio y hereda el de su compra, que es justo "todos juntos por default".

-- Para preguntar "¿qué hay en la caja 54?" mirando los PRODUCTOS y no las ventas, que
-- es lo que tienen que hacer cajasLibres() y duenosDeCajas() a partir de ahora: una
-- caja ocupada por un solo producto movido a mano no sale por sales.caja.
create index if not exists idx_sale_items_lugar
  on sale_items (ubicacion, caja)
  where ubicacion is not null;
