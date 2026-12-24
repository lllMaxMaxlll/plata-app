-- Las metas se crearon después de 20260823111453_plata_realtime.sql y quedaron
-- fuera del stream: un cambio hecho en un dispositivo no llegaba a los demás.

alter publication supabase_realtime add table public.goals;
