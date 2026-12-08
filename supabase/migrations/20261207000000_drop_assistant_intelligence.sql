-- O assistente de IA foi removido do painel; estas tabelas guardavam só a memória dele.
BEGIN;

DROP TABLE IF EXISTS public.assistant_recommendations;
DROP TABLE IF EXISTS public.assistant_client_context;

COMMIT;
