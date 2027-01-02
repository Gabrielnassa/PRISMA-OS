-- Busca sem acento e sem diferenciar maiúsculas: "saude" acha "Saúde".
CREATE FUNCTION app_plain(text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT translate(lower($1), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn')
$$;

-- Qual link o cliente usou para responder: mostra quem da equipe mandou.
ALTER TABLE approvals ADD COLUMN decided_link_id uuid REFERENCES approval_links (id) ON DELETE SET NULL;
